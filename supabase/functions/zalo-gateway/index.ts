const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-zalo-gateway-token",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
}

function tokenMatches(actual: string, expected: string) {
  if (!expected || !actual || actual.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= actual.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

async function rpc(name: string, body: Record<string, unknown>) {
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new Error("Gateway is not configured");
  const response = await fetch(`${url}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) {
    const failure=await response.json().catch(()=>null);
    throw new Error(String(failure?.message || `Database operation failed: ${response.status}`).slice(0,500));
  }
  const raw = await response.text();
  return raw ? JSON.parse(raw) : null;
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response(null, { headers: cors });
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const expected = Deno.env.get("ZALO_GATEWAY_TOKEN") || "";
  if (!tokenMatches(request.headers.get("x-zalo-gateway-token") || "", expected)) {
    return json({ error: "Unauthorized" }, 401);
  }

  try {
    const payload = await request.json();
    if(payload.action==='senderState')return json({state:await rpc('get_zalo_sender_runtime',{})});
    if(payload.action==='ackWorkWakeups'){
      const ids=payload.ids;
      if(!Array.isArray(ids)||ids.length<1||ids.length>12||
        !ids.every(id=>typeof id==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id))) {
        return json({error:'Invalid wakeup identifiers'},400);
      }
      const pending=await rpc('acknowledge_zalo_wakeups',{p_ids:ids});
      return json({ok:true,pending});
    }
    if(payload.action==='finishSenderAttempt'){
      if(typeof payload.jobId!=='string'||!/^[0-9a-f-]{36}$/i.test(payload.jobId)||!['sent','empty','limited','failed','uncertain'].includes(payload.kind)
        ||typeof payload.detail!=='string'||payload.detail.length>500)return json({error:'Invalid sender outcome'},400);
      return json({result:'acknowledged',state:await rpc('record_zalo_sender_outcome',{p_id:payload.jobId,p_kind:payload.kind,p_detail:payload.detail})});
    }
    if (payload.action === 'monthlyAttendanceTick') {
      return json({ data: await rpc('monthly_attendance_worker_tick', {}) });
    }
    if (payload.action === 'claimTuitionNoticeV3') {
      const args = payload.args;
      if (!args || typeof args.p_allowed !== 'boolean' || ![0, 5, 10, 15].includes(args.p_slot)) {
        return json({ error: 'Invalid tuition schedule' }, 400);
      }
      return json(await rpc('claim_tuition_notification_protocol_v3', {
        p_allowed: args.p_allowed, p_slot: args.p_slot
      }));
    }
    if (payload.action === 'workWakeupConfig') {
      const url = Deno.env.get('SUPABASE_PUBLIC_URL') || Deno.env.get('SUPABASE_URL');
      const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
      if (!url || !anonKey) throw new Error('Realtime is not configured');
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('zalo-work:' + expected));
      const topic = 'zalo-work:' + [...new Uint8Array(digest)].map(n=>n.toString(16).padStart(2,'0')).join('');
      await rpc('configure_zalo_work_wakeup', {p_topic:topic});
      return json({url,anonKey,topic});
    }
    const tuitionActions: Record<string,{name:string;fields:string[]}> = {
      claimTuitionNotice:{name:'claim_tuition_notification_v1',fields:['p_allowed','p_slot']},
      prepareTuitionNotice:{name:'prepare_tuition_notification',fields:['p_id','p_token','p_manifest','p_text']},
      beginTuitionNoticePart:{name:'begin_tuition_notification_part',fields:['p_id','p_token','p_index','p_allowed']},
      finishTuitionNoticePart:{name:'finish_tuition_notification_part',fields:['p_id','p_token','p_index','p_external_id']},
      failTuitionNotice:{name:'fail_tuition_notification',fields:['p_id','p_token','p_error']},
      queueTuitionCommand:{name:'queue_tuition_notice_zalo_command',fields:['p_uid','p_month','p_external_id']}
    };
    if (Object.hasOwn(tuitionActions,payload.action)) {
      const spec=tuitionActions[payload.action],args=payload.args;
      if(!args || typeof args!=='object' || Array.isArray(args) || Object.keys(args).some(k=>!spec.fields.includes(k)) || spec.fields.some(k=>!(k in args)) || JSON.stringify(args).length>30000
        || ['p_id','p_token'].some(k=>k in args && !/^[0-9a-f-]{36}$/i.test(args[k]))
        || ('p_index' in args && (!Number.isInteger(args.p_index)||args.p_index<0||args.p_index>99))
        || ('p_allowed' in args && typeof args.p_allowed!=='boolean')
        || ('p_slot' in args && ![0,5,10,15].includes(args.p_slot))
        || ('p_manifest' in args && (!Array.isArray(args.p_manifest)||args.p_manifest.length>100||args.p_manifest.some((x:unknown)=>typeof x!=='string'||x.length>200)))) return json({error:'Invalid tuition request'},400);
      if (payload.action==='claimTuitionNotice') return json(await rpc('claim_tuition_notification_wakeup',args));
      return json({data:await rpc(spec.name,args)});
    }
    if (payload.action === 'queueLearningCommand') {
      const args = payload.args;
      if (!args || typeof args.p_uid !== 'string' || !/^\d{1,30}$/.test(args.p_uid)
        || typeof args.p_external_id !== 'string' || !/^\d{1,40}$/.test(args.p_external_id)
        || !['lichhoc','diemdanh','ketqua'].includes(args.p_kind)
        || (args.p_kind === 'diemdanh' ? typeof args.p_month !== 'string'
          || !/^20\d{2}-(0[1-9]|1[0-2])-01$/.test(args.p_month) : args.p_month !== null)) {
        return json({error:'Invalid learning command'},400);
      }
      return json({data:await rpc('queue_zalo_learning_command',{
        p_uid:args.p_uid,p_external_id:args.p_external_id,p_kind:args.p_kind,p_month:args.p_month,
      })});
    }
    if (payload.action === 'validateLearningCommand') {
      if (typeof payload.jobId !== 'string' || !/^[0-9a-f-]{36}$/i.test(payload.jobId)) {
        return json({error:'Invalid learning command job'},400);
      }
      return json({valid:await rpc('validate_zalo_learning_command',{p_job:payload.jobId})});
    }
    if (payload.action === 'classGroupState') return json({data:await rpc('class_group_worker_state',{})});
    if (payload.action === 'claimClassGroup') return json({job:await rpc('claim_zalo_class_group_job',{})});
    if (payload.action === 'validateClassGroup') {
      if (!/^[0-9a-f-]{36}$/i.test(payload.jobId||'') || !/^[0-9a-f-]{36}$/i.test(payload.token||'')) return json({error:'Invalid group lease'},400);
      return json({valid:await rpc('validate_zalo_class_group_job',{p_id:payload.jobId,p_token:payload.token})});
    }
    if (payload.action === 'finishClassGroup') {
      if (!/^[0-9a-f-]{36}$/i.test(payload.jobId||'') || !/^[0-9a-f-]{36}$/i.test(payload.token||'') ||
        !['sent','failed','uncertain','limited'].includes(payload.status) || JSON.stringify(payload.result||{}).length>100000) return json({error:'Invalid group result'},400);
      await rpc('finish_zalo_class_group_job',{p_id:payload.jobId,p_token:payload.token,p_status:payload.status,p_result:payload.result||{},p_error:String(payload.error||'').slice(0,500)});
      return json({success:true});
    }
    if (payload.action === 'syncClassGroup') {
      if (typeof payload.content!=='string' || payload.content.length>10000 || typeof payload.isSelf!=='boolean' || typeof payload.zaloUid!=='string' || !/^[0-9]{1,100}$/.test(payload.zaloUid) || typeof payload.externalId!=='string' || payload.externalId.length>220) return json({error:'Invalid group event'},400);
      return json({result:await rpc('sync_zalo_class_group_event',{p_event:payload})});
    }
    if (payload.action === "localStorageCycle") {
      if (typeof payload.storageId !== "string" || !/^[0-9a-f-]{36}$/i.test(payload.storageId) ||
        !Array.isArray(payload.receipts) || payload.receipts.length > 100 ||
        !Array.isArray(payload.results) || payload.results.length > 5 || JSON.stringify(payload.results).length > 1500000) {
        return json({ error: "Invalid local storage cycle" }, 400);
      }
      return json({ data: await rpc("local_zalo_storage_cycle", {
        p_storage_id: payload.storageId, p_receipts: payload.receipts, p_results: payload.results,
      }) });
    }
    if (payload.action === "automaticTuitionConfig") {
      return json({ data: await rpc("automatic_tuition_config", {}) });
    }
    if (payload.action === "automaticTuitionCandidates") {
      return json({ data: await rpc("automatic_tuition_candidates", {}) });
    }
    if (payload.action === "trialTuitionBillingContext") {
      return json({ data: await rpc("tuition_trial_billing_context", {}) });
    }
    if (payload.action === "saveTrialTuitionBasis") {
      const { month, rows } = payload;
      if (typeof month !== "string" || !/^\d{4}-\d{2}-01$/.test(month) ||
        !Array.isArray(rows) || rows.length > 100) {
        return json({ error: "Invalid trial tuition basis" }, 400);
      }
      await rpc("save_trial_tuition_basis", { p_month: month, p_rows: rows });
      return json({ success: true });
    }
    const automaticActions: Record<string, { rpc: string; fields: string[] }> = {
      enqueueAutomaticTuition: { rpc: "enqueue_automatic_tuition_reminder", fields:
        ["p_parent", "p_month", "p_slot", "p_due", "p_today", "p_phone", "p_payload"] },
      beginAutomaticTuitionPart: { rpc: "begin_automatic_tuition_part", fields:
        ["p_id", "p_token", "p_index", "p_today", "p_allowed", "p_slot"] },
      finishAutomaticTuitionPart: { rpc: "finish_automatic_tuition_part", fields:
        ["p_id", "p_token", "p_index", "p_external_id"] },
      uncertainAutomaticTuition: { rpc: "uncertain_automatic_tuition_reminder", fields:
        ["p_id", "p_token", "p_error"] },
    };
    const automaticAction = Object.hasOwn(automaticActions, payload.action) ? automaticActions[payload.action] : null;
    if (automaticAction) {
      const args = payload.args;
      if (!args || typeof args !== "object" || Array.isArray(args) ||
        automaticAction.fields.some(field => args[field] === undefined || args[field] === null) ||
        ["p_parent", "p_id", "p_token"].some(field => field in args &&
          (typeof args[field] !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(args[field]))) ||
        ["p_month", "p_due", "p_today"].some(field => field in args &&
          (typeof args[field] !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(args[field]) || !Number.isFinite(Date.parse(args[field])))) ||
        ("p_index" in args && (!Number.isInteger(args.p_index) || args.p_index < 0 || args.p_index > 300)) ||
        ("p_slot" in args && ![0, 5, 10, 15].includes(args.p_slot)) ||
        ("p_allowed" in args && typeof args.p_allowed !== "boolean") ||
        ("p_phone" in args && (typeof args.p_phone !== "string" || !/^(0\d{9}|84\d{9})$/.test(args.p_phone))) ||
        ("p_payload" in args && (!args.p_payload || typeof args.p_payload !== "object" || JSON.stringify(args.p_payload).length > 100000)) ||
        ("p_external_id" in args && (typeof args.p_external_id !== "string" || !args.p_external_id.trim() || args.p_external_id.length > 220)) ||
        ("p_error" in args && (typeof args.p_error !== "string" || args.p_error.length > 500))) {
        return json({ error: "Invalid automatic tuition request" }, 400);
      }
      const body = Object.fromEntries(automaticAction.fields.map(field => [field, args[field]]));
      return json({ data: await rpc(automaticAction.rpc, body) });
    }
    if (payload.action === "syncState") {
      return json({ state: await rpc("get_mindup_zalo_sync_state", {}) });
    }
    if (payload.action === "validateOverdueTuition") {
      if (typeof payload.jobId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(payload.jobId)) {
        return json({ error: "Invalid overdue tuition job" }, 400);
      }
      return json({ valid: await rpc("validate_overdue_tuition_dispatch", { p_job: payload.jobId }) });
    }
    if (payload.action === "claimDispatch") {
      const pacing = payload.pacing;
      if (!pacing || !Number.isInteger(pacing.spacingSeconds) ||
        !Number.isInteger(pacing.batchSize) || !Number.isInteger(pacing.batchPauseSeconds)) {
        return json({ error: "Invalid dispatch pacing" }, 400);
      }
      const schedule = payload.automaticSchedule;
      if (schedule && (typeof schedule.today !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(schedule.today) ||
        typeof schedule.allowed !== "boolean" || (schedule.due && ![5, 10, 15].includes(schedule.due.slot)))) {
        return json({ error: "Invalid automatic tuition schedule" }, 400);
      }
      const job = await rpc('claim_zalo_dispatch_with_learning_metadata', {
        p_spacing_seconds: pacing.spacingSeconds,
        p_batch_size: pacing.batchSize,
        p_batch_pause_seconds: pacing.batchPauseSeconds,
        p_today: schedule?.today || null,
        p_slot: schedule?.due?.slot || 0,
        p_allowed: schedule?.allowed === true,
      });
      if (job?.learning_command && payload.learningCommands !== true) {
        await rpc('finish_mindup_zalo_message_v2', {
          p_job_id:job.job_id,p_status:'failed',p_error:'Cần cập nhật bot trước khi gửi kết quả tra cứu.',
        });
        return json({job:null});
      }
      if (!job && payload.pollHints === true) {
        const retryAfterMs = await rpc('zalo_dispatch_poll_hint', {p_automatic_allowed:schedule?.allowed === true});
        return json({job:null,retryAfterMs});
      }
      return json({ job });
    }
    if (payload.action === "reserveAutomaticTuitionSlot") {
      const pacing = payload.pacing;
      if (typeof payload.jobId !== "string" || typeof payload.token !== "string" ||
        !pacing || !Number.isInteger(pacing.spacingSeconds) || !Number.isInteger(pacing.batchSize) ||
        !Number.isInteger(pacing.batchPauseSeconds)) return json({ error: "Invalid automatic dispatch slot" }, 400);
      return json({ sendAt: await rpc("reserve_automatic_tuition_dispatch_slot", {
        p_id: payload.jobId, p_token: payload.token, p_spacing_seconds: pacing.spacingSeconds,
        p_batch_size: pacing.batchSize, p_batch_pause_seconds: pacing.batchPauseSeconds,
      }) });
    }
    if (payload.action === "reserveDispatchSlot") {
      const pacing = payload.pacing;
      if (!pacing || !Number.isInteger(pacing.spacingSeconds) ||
        !Number.isInteger(pacing.batchSize) || !Number.isInteger(pacing.batchPauseSeconds)) {
        return json({ error: "Invalid dispatch pacing" }, 400);
      }
      return json({ sendAt: await rpc("reserve_mindup_zalo_dispatch_slot", {
        p_spacing_seconds: pacing.spacingSeconds,
        p_batch_size: pacing.batchSize,
        p_batch_pause_seconds: pacing.batchPauseSeconds,
      }) });
    }
    if (["claim", "claimTuition", "claimTuitionReceipt"].includes(payload.action)) {
      return json({ error: "Restart the updated bot to use unified dispatch" }, 409);
    }
    if (payload.action === "claimManualParentAction") {
      return json({ dispatch: await rpc("claim_manual_parent_zalo_action", { p_allow_alias: payload.allowAlias !== false }) });
    }
    if (payload.action === "claimParent") {
      const rows = await rpc("claim_zalo_parent_check", {});
      return json({ job: rows?.[0] || null });
    }
    if (payload.action === "pauseAutomation") {
      await rpc("pause_zalo_parent_automation", {
        p_reason: typeof payload.reason === "string" ? payload.reason.slice(0, 500) : null,
      });
      return json({ ok: true });
    }
    if (payload.action === "queueParentGreeting") {
      if (typeof payload.parentId !== "string" || typeof payload.phone !== "string" ||
        typeof payload.uid !== "string" || typeof payload.content !== "string") {
        return json({ error: "Invalid greeting" }, 400);
      }
      return json({ jobId: await rpc("enqueue_mindup_parent_greeting", {
        p_parent_id: payload.parentId, p_phone: payload.phone,
        p_uid: payload.uid, p_content: payload.content,
      }) });
    }
    if (payload.action === "markParentAttempt") {
      if (typeof payload.parentId !== "string" || typeof payload.phone !== "string" ||
        !["invite", "greeting"].includes(payload.kind)) {
        return json({ error: "Invalid contact action" }, 400);
      }
      await rpc("mark_zalo_parent_attempt", {
        p_parent_id: payload.parentId, p_phone: payload.phone, p_action: payload.kind,
      });
      return json({ ok: true });
    }
    if (payload.action === "finishParent") {
      if (typeof payload.parentId !== "string" || typeof payload.phone !== "string" ||
        !["friend", "invited", "not_friend", "not_found", "rate_limited", "error"].includes(payload.status)) {
        return json({ error: "Invalid contact result" }, 400);
      }
      await rpc("finish_zalo_parent_check", {
        p_parent_id: payload.parentId,
        p_phone: payload.phone,
        p_uid: typeof payload.uid === "string" ? payload.uid : null,
        p_status: payload.status,
        p_invited: payload.invited === true,
        p_greeted: payload.greeted === true,
        p_error: typeof payload.error === "string" ? payload.error.slice(0, 500) : null,
        p_invite_attempted: payload.inviteAttempted === true,
        p_greeting_attempted: payload.greetingAttempted === true,
      });
      return json({ ok: true });
    }
    if (payload.action === "finishTuition") {
      if (typeof payload.jobId !== "string" || !["sent", "failed", "uncertain"].includes(payload.status)) {
        return json({ error: "Invalid tuition result" }, 400);
      }
      await rpc("finish_mindup_tuition_dispatch", {
        p_kind: "tuition",
        p_external_id: typeof payload.externalId === "string" ? payload.externalId : null,
        p_job_id: payload.jobId,
        p_status: payload.status,
        p_qr_sent: payload.qrSent === true,
        p_error: typeof payload.error === "string" ? payload.error.slice(0, 500) : null,
      });
      return json({ ok: true });
    }
    if (payload.action === "finishTuitionReceipt") {
      if (typeof payload.jobId !== "string" || !["sent", "failed", "uncertain"].includes(payload.status)) {
        return json({ error: "Invalid tuition receipt result" }, 400);
      }
      await rpc("finish_mindup_tuition_dispatch", {
        p_kind: "receipt",
        p_external_id: typeof payload.externalId === "string" ? payload.externalId : null,
        p_job_id: payload.jobId,
        p_status: payload.status,
        p_error: typeof payload.error === "string" ? payload.error.slice(0, 500) : null,
      });
      return json({ ok: true });
    }
    if (payload.action === "finish") {
      if (typeof payload.jobId !== "string" || !["sent", "failed", "uncertain"].includes(payload.status)) {
        return json({ error: "Invalid completion" }, 400);
      }
      if (payload.status === "sent" && (typeof payload.externalId !== "string" ||
        !payload.externalId.trim() || payload.externalId.length > 220)) {
        return json({ error: "Zalo message id is required" }, 400);
      }
      await rpc("finish_mindup_zalo_message_v2", {
        p_job_id: payload.jobId,
        p_status: payload.status,
        p_error: typeof payload.error === "string" ? payload.error.slice(0, 500) : null,
        p_external_id: payload.status === "sent" ? payload.externalId : null,
      });
      return json({ ok: true });
    }
    if (payload.action === "incoming") {
      const { externalId, zaloUid, content, displayName } = payload;
      if (typeof externalId !== "string" || typeof zaloUid !== "string" || typeof content !== "string") {
        return json({ error: "Invalid message" }, 400);
      }
      const result = await rpc("ingest_mindup_zalo_message", {
        p_external_id: externalId,
        p_zalo_uid: zaloUid,
        p_content: content,
        p_display_name: typeof displayName === "string" ? displayName : null,
      });
      return json({ result });
    }
    if (payload.action === "syncMessage") {
      const { externalId, zaloUid, content, displayName, isSelf, sentAt, isHistory } = payload;
      if (typeof externalId !== "string" || typeof zaloUid !== "string" ||
        typeof content !== "string" || typeof isSelf !== "boolean" ||
        !externalId.trim() || externalId.length > 220 || !zaloUid.trim() || zaloUid.length > 100 ||
        !content.trim() || content.length > 10000 ||
        typeof isHistory !== "boolean" ||
        (sentAt !== null && sentAt !== undefined &&
          (typeof sentAt !== "string" || !Number.isFinite(Date.parse(sentAt))))) {
        return json({ error: "Invalid synchronized message" }, 400);
      }
      const result = await rpc("sync_mindup_zalo_message", {
        p_external_id: externalId,
        p_zalo_uid: zaloUid,
        p_content: content,
        p_display_name: typeof displayName === "string" ? displayName : null,
        p_is_self: isSelf,
        p_sent_at: typeof sentAt === "string" ? sentAt : null,
        p_is_history: isHistory,
      });
      return json({ result });
    }
    if (payload.action === "linkParent") {
      const { externalId, phone, zaloUid, isFriend } = payload;
      if (typeof externalId !== "string" || externalId.length > 220 ||
        typeof phone !== "string" || !/^(0\d{9}|84\d{9})$/.test(phone) ||
        typeof zaloUid !== "string" || !zaloUid || zaloUid.length > 100 ||
        typeof isFriend !== "boolean") {
        return json({ error: "Invalid parent link command" }, 400);
      }
      const result = await rpc("link_zalo_parent_from_command", {
        p_external_id: externalId,
        p_phone: phone,
        p_zalo_uid: zaloUid,
        p_is_friend: isFriend,
      });
      return json({ result });
    }
    if (payload.action === "recordParentAlias") {
      const { externalId, alias, error } = payload;
      if (typeof externalId !== "string" || externalId.length > 220 ||
        (alias !== null && typeof alias !== "string") ||
        (error !== null && typeof error !== "string")) {
        return json({ error: "Invalid parent alias result" }, 400);
      }
      await rpc("record_zalo_parent_alias", {
        p_external_id: externalId,
        p_alias: typeof alias === "string" ? alias.slice(0, 100) : null,
        p_error: typeof error === "string" ? error.slice(0, 500) : null,
      });
      return json({ ok: true });
    }
    if (payload.action === "claimParentAlias") {
      const rows = await rpc("claim_zalo_parent_alias_job", {});
      return json({ job: rows?.[0] || null });
    }
    if (payload.action === "finishParentAlias") {
      const { jobId, status, alias, error, relationshipStatus } = payload;
      if (typeof jobId !== "string" || !["success", "skipped", "failed"].includes(status) ||
        (alias !== null && typeof alias !== "string") ||
        (error !== null && typeof error !== "string") ||
        (relationshipStatus !== null && !["friend", "invited", "not_friend"].includes(relationshipStatus))) {
        return json({ error: "Invalid parent alias completion" }, 400);
      }
      await rpc("finish_zalo_parent_alias_job", {
        p_job_id: jobId,
        p_status: status,
        p_alias: typeof alias === "string" ? alias.slice(0, 100) : null,
        p_error: typeof error === "string" ? error.slice(0, 500) : null,
        p_relationship_status: typeof relationshipStatus === "string" ? relationshipStatus : null,
      });
      return json({ ok: true });
    }
    return json({ error: "Unknown action" }, 400);
  } catch (error) {
    console.error("Zalo gateway operation failed", error);
    return json({ error: "Gateway operation failed" }, 500);
  }
});
