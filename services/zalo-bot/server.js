const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const { buildParentAlias, parseParentLinkCommand } = require('./link-command');
const { GatewayQueue, HistorySync } = require('./message-sync');
const { encodeMessage, encodeUpdate } = require('./zalo-sync-content');
const { readContacts, contactPayload } = require('./zalo-contact-sync');
const { registerOnDemand } = require('./zalo-on-demand');
const friendProfiles = new Map();
const contactFingerprints = new Map();
const { writeJsonAtomic } = require('./sync-store');
const { prepareScoreMessageMedia, sendScoreNotice } = require('./score-message-media');
const { prepareLearningCommandMedia } = require('./learning-command-media');
const { createScheduler, isSendingTime, quietHoursError } = require('./tuition-reminder-scheduler');
const { requireSendAcknowledgement } = require('./send-acknowledgement');
const { createSendPacer, installSendPacing, fetchWithDeadline } = require('./send-pacing');
const {nextDispatchDelay} = require('./dispatch-polling');
const {uncertain,failureDetail,prepareWithDeadline}=require('./delivery-policy');
const {SendObserver}=require('./send-observer');
const { installReadOnly } = require('./zalo-read-only');
const { sendNotification } = require('./tuition-notification');
const TuitionNoticeCommand = require('../../tuition-notice');
const { isLearningCommand, parseLearningCommand } = require('./learning-command');
const { retryPreparation, sendTuitionQr } = require('./tuition-qr');
const { LocalDatabase, eventKey } = require('./local-database');
const { LocalStorageWorker } = require('./local-storage-worker');
const { RealtimeClient } = require('@supabase/realtime-js');
const { WorkWakeup, GatewayCooldown, IDLE_CHECK_MS } = require('./work-wakeup');
const { readParentRelationship } = require('./parent-relationship');
const { downloadQrImage, readImageMetadata } = require('./zalo-image');
const { prepareOverdueTuitionMedia } = require('./overdue-tuition-media');
const {provisionGroup,encodeGroup,encodeGroupUpdate,isGroupCreationLimit}=require('./class-parent-groups');
require('dotenv').config({ path: path.join(__dirname, '.env') });

const app = express();
const PORT = process.env.PORT || 3456;
const HOST = '127.0.0.1';
const GATEWAY_URL = process.env.ZALO_GATEWAY_URL || '';
const GATEWAY_TOKEN = process.env.ZALO_GATEWAY_TOKEN || '';
const READ_ONLY = process.env.ZALO_READ_ONLY === 'true';
const ALLOWED_ORIGINS = new Set([
  'https://www.mindup.edu.vn',
  'https://mindup.edu.vn',
  'https://tuduytoandien.vercel.app',
  'http://localhost:3000',
  'http://127.0.0.1:3000',
  'http://localhost:14173',
  'http://127.0.0.1:14173'
]);

app.use(cors({ origin(origin, callback) {
  callback(null, !origin || ALLOWED_ORIGINS.has(origin));
} }));
app.use((req, res, next) => {
  if (!['127.0.0.1', 'localhost'].includes(String(req.headers.host || '').split(':')[0])) {
    return res.status(403).json({ error: 'Local access only' });
  }
  next();
});
app.use(express.json());
let gatewayBusy = false;
let shuttingDown = false;
let gatewayListening = false;
let gatewayListenerApi = null;
let nextGatewaySendAt = 0;
let nextParentPollAt = 0;
let nextManualParentPollAt = 0;
let nextAliasSyncAt = 0;
let nextAutomaticTuitionTickAt = 0;
let nextDispatchPollAt = 0;
let unifiedTuitionStreak = 0;
let gatewayBatchCount = 0;
const pendingIncoming = new Map();
let senderRuntime=null;
const sendObserver=new SendObserver();
let listenerConnected = false;
let rejectedIncoming = [];
let syncStateBusy = false;
let syncLinkRevision = null;
let nextSyncLinksAt = 0;
const gatewayCooldown = new GatewayCooldown();
const pendingWorkWakeups = new Set();
const workWakeup = new WorkWakeup({ request: payload => gatewayRequest(payload),
  wake: kind => pendingWorkWakeups.add(kind), createClient: (url, options) => new RealtimeClient(url, options) });
function applyWorkWakeups() {
  if (gatewayBusy || !listenerConnected || !pendingWorkWakeups.size) return;
  const kinds = new Set(pendingWorkWakeups); pendingWorkWakeups.clear();
  const has = kind => kinds.has('all') || kinds.has(kind);
  if (has('dispatch')) nextDispatchPollAt = 0;
  if (has('parents')) { nextManualParentPollAt = 0; nextParentPollAt = 0; }
  if (has('groups')) { nextClassGroupPoll = 0; nextClassGroupState = 0; }
  if (has('storage')) {
    if (localStorageWorker.busy) pendingWorkWakeups.add('storage');
    else localStorageWorker.nextAt = 0;
  }
  if (has('links')) nextSyncLinksAt = 0;
  if (kinds.has('all')) nextAutomaticTuitionTickAt = 0;
}
let verifiedParentCount = null;
let classGroupUids=new Set(),nextClassGroupPoll=0,nextClassGroupState=0;
async function syncClassGroups(){
  if(shuttingDown || gatewayBusy || !listenerConnected || !zaloApi || !GATEWAY_TOKEN || campaignStatus!=='idle' || Date.now()<nextClassGroupPoll || Date.now()<gatewayCooldown.until)return;
  if([...pendingIncoming.values()].some(p=>p.action.startsWith('finish')))return;
  nextClassGroupPoll=Date.now()+IDLE_CHECK_MS;gatewayBusy=true;
  try{
    if(Date.now()>=nextClassGroupState){
      const {data}=await gatewayRequest({action:'classGroupState'}),next=new Set((data||[]).map(g=>g.group_uid));
      const added=[...next].some(uid=>!classGroupUids.has(uid));classGroupUids=next;nextClassGroupState=Date.now()+IDLE_CHECK_MS;
      if(classGroupUids.size && !classGroupHistory.connected)classGroupHistory.connection(true);else if(added)classGroupHistory.requestCatchup();
    }
    const {job}=await gatewayRequest({action:'claimClassGroup'});if(!job)return;
    nextClassGroupPoll=Date.now()+1000;
    let status='sent',result={},errorText;
    try{
      const guard=async()=>{const {valid}=await gatewayRequest({action:'validateClassGroup',jobId:job.id,token:job.token});if(!valid)throw Error('Danh sách phụ huynh, lớp hoặc quyền đã thay đổi; chưa thực hiện thao tác Zalo');};
      await guard();
      if(job.kind==='setup'){
        result=await provisionGroup(zaloApi,localStore,job,guard);
      }else{
        if(!job.group_uid)throw Error('Nhóm Zalo chưa liên kết');
        const id=await localStore.send(`class-group:message:${job.id}`,{uid:job.group_uid,text:job.content},async()=>requireSendAcknowledgement(await zaloApi.sendMessage(job.content,job.group_uid,1),0));
        result={external_id:`${job.group_uid}:${id}`};
      }
    }catch(error){
      errorText=String(error.message||error);status=job.kind==='setup'&&!job.group_uid&&isGroupCreationLimit(error)?'limited':isUncertainSendError(error)||/uncertain|timeout|network|fetch failed/i.test(errorText)?'uncertain':'failed';
      if(status!=='limited'&&isZaloLimitError(error))await gatewayRequest({action:'pauseAutomation',reason:errorText});
    }
    const ack={action:'finishClassGroup',jobId:job.id,token:job.token,status,result,error:errorText};
    const key=eventKey(ack);pendingIncoming.set(key,ack);localStore.recordEvent(ack);persistIncoming();await flushIncoming();
    // Catch up only after the cloud mapping is acknowledged, including replies
    // received while the new group was being provisioned.
    if(job.kind==='setup'&&status==='sent')nextClassGroupState=0;
  }catch(error){console.warn('[ZaloBot] Nhóm phụ huynh:',error.message);}
  finally{gatewayBusy=false;}
}
const historyController = new HistorySync({
  requestPage: cursor => zaloApi.listener.requestOldMessages(0, cursor),
  enqueue: queueZaloMessage,
  pendingCount: () => [...pendingIncoming.values()].filter(p => p.action==='syncMessage'&&p.isHistory).length,
  onChange: persistHistory
});
const classGroupHistory=new HistorySync({threadType:1,
  requestPage:cursor=>zaloApi.listener.requestOldMessages(1,cursor),enqueue:queueZaloMessage,
  pendingCount:()=>[...pendingIncoming.values()].filter(p=>p.action==='syncClassGroup'&&p.isHistory).length});
const incomingQueue = new GatewayQueue({
  pending: pendingIncoming, request: gatewayRequest, persist: persistIncoming,
  quarantine: quarantineIncoming,
  onResult: (payload, result) => {
    localStore.acknowledgeEvent(payload);
    if(payload.action==='syncClassGroup')classGroupHistory.result(payload,result);
    else historyController.result(payload, result);
  }
});
const automaticTuitionActions = {
  automatic_tuition_candidates: 'automaticTuitionCandidates',
  enqueue_automatic_tuition_reminder: 'enqueueAutomaticTuition',
  begin_automatic_tuition_part: 'beginAutomaticTuitionPart',
  finish_automatic_tuition_part: 'finishAutomaticTuitionPart',
  uncertain_automatic_tuition_reminder: 'uncertainAutomaticTuition'
};
const automaticTuitionScheduler = createScheduler({
  stopRequested: () => shuttingDown,
  refreshMonthlyAttendance: async () => gatewayRequest({ action: 'monthlyAttendanceTick' }),
  rpc: async (name, args) => {
    const action = automaticTuitionActions[name];
    if (!action) throw new Error('Unsupported automatic tuition RPC');
    const result = await gatewayRequest({ action, args });
    return { data: result.data };
  },
  bank: async () => (await gatewayRequest({ action: 'automaticTuitionConfig' })).data
});

async function gatewayRequest(payload) {
  if (!GATEWAY_URL || !GATEWAY_TOKEN) throw new Error('Zalo gateway is not configured');
  gatewayCooldown.check();
  const response = await fetch(GATEWAY_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-zalo-gateway-token': GATEWAY_TOKEN },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) {
    gatewayCooldown.reject(response.status);
    const failure=await response.json().catch(()=>null);
    const error = new Error(String(failure?.error || `Gateway HTTP ${response.status}`).slice(0,500));
    error.status = response.status;
    throw error;
  }
  const data=await response.json();
  if(['senderState','finishSenderAttempt'].includes(payload.action)&&data.state){
    senderRuntime=data.state;
    localStore.db.prepare("INSERT INTO settings(key,value) VALUES('sender_runtime',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify(senderRuntime));
  }
  return data;
}

async function checkSenderPermit(){
  const defer=message=>{const e=Error(message);e.deferred=true;e.notSent=true;return e;};
  if([...pendingIncoming.values()].some(p=>p.action==='finishSenderAttempt'))throw defer('Đang đồng bộ trạng thái gửi; sẽ tự kiểm tra lại');
  let result;try{result=await gatewayRequest({action:'senderState'});}catch(error){throw defer('Chưa kiểm tra được quyền tiếp tục gửi: '+error.message);}
  if(result.state?.protocol!==1)throw defer('Máy chủ chưa cập nhật cơ chế điều hành gửi tin');
  if(result.state.state!=='running'){
    const error=defer(result.state.reason||'Luồng gửi đang nghỉ hoặc tạm dừng');
    const resumeAt=Date.parse(result.state.resume_at);
    error.senderRetryMs=Number.isFinite(resumeAt) ? Math.max(500,resumeAt-Date.now()) : IDLE_CHECK_MS;
    throw error;
  }
}

async function syncGatewayOutbox() {
  if (READ_ONLY || gatewayBusy || !zaloApi || !listenerConnected || !GATEWAY_URL || !GATEWAY_TOKEN
    || campaignStatus !== 'idle' || Date.now() < nextDispatchPollAt || Date.now()<gatewayCooldown.until) return;
  if (Date.now() >= nextAutomaticTuitionTickAt) {
      nextAutomaticTuitionTickAt = Date.now() + IDLE_CHECK_MS;
      // Enumerating the whole center must not hold the single Zalo sender lock.
      automaticTuitionScheduler.tick().then(result=>{if(result.errors?.length)console.warn('[ZaloBot] Không tạo được một số thông báo học phí:',result.errors.map(e=>e.error).join('; '));}).catch(error =>
        console.warn('[ZaloBot] Automatic tuition scheduler:', error?.message || error));
  }
  gatewayBusy = true;
  nextDispatchPollAt = Date.now() + nextDispatchDelay();
  try {
    await checkSenderPermit();
    const noticeSchedule=automaticTuitionScheduler.schedule();
    const yieldUnifiedTurn=unifiedTuitionStreak>=5;
    const tuition = !yieldUnifiedTurn ? await gatewayRequest({action:'claimTuitionNoticeV3',args:{p_allowed:noticeSchedule.allowed,p_slot:noticeSchedule.due?.slot||0}}) : {data:null};
    if(tuition.data) {
      unifiedTuitionStreak++;
      await sendNotification(tuition.data,{api:zaloApi,store:localStore,
        rpc:async(action,args)=>(await gatewayRequest({action,args})).data,
        acknowledge:acknowledgeDispatch,schedule:()=>automaticTuitionScheduler.schedule()});
      nextDispatchPollAt=Date.now()+500;
      return;
    }
    unifiedTuitionStreak=0;
    const { job, retryAfterMs } = await gatewayRequest({ action: 'claimDispatch', pacing: dispatchPacing(),
      automaticSchedule: automaticTuitionScheduler.schedule(), learningCommands: true, pollHints: true });
    if (!job) {
      nextDispatchPollAt = Date.now() + nextDispatchDelay({yieldUnifiedTurn, sharedRetryMs:retryAfterMs,
        tuitionRetryMs:tuition.retryAfterMs, subscribed:workWakeup.status==='SUBSCRIBED'});
      return;
    }
    nextDispatchPollAt = Date.now() + 500;
    if (job.kind === 'automatic_tuition') {
      await sendQueuedAutomaticTuition(job);
      return;
    }
    if (job.kind === 'receipt') {
      await sendQueuedTuitionReceipt(job);
      return;
    }
    if (job.kind === 'tuition') {
      await sendQueuedTuition(job);
      return;
    }
    if (job.kind !== 'web') throw new Error('Unknown dispatch kind');
    let acknowledgement;
    let media;
    try {
      media = await prepareWithDeadline(async()=>job.learning_command ? await prepareLearningCommandMedia(job.content)
        : await prepareOverdueTuitionMedia(job.content) || await prepareScoreMessageMedia({ text: job.content, audience: 'parent', studentId: job.context_student_id },
        { browserChannel: process.platform === 'win32' ? 'msedge' : undefined, omitScoreTable: true }));
      if (media.errors.length) throw new Error('Không tạo được ảnh bảng điểm/phổ điểm; chưa gửi tin');
      if (media.qrUrls) {
        const {valid}=await gatewayRequest({action:'validateOverdueTuition',jobId:job.job_id});
        if(!valid) throw new Error('Công nợ, mã QR hoặc liên kết đã thay đổi; bỏ qua lượt gửi quá hạn');
      }
      const text = job.learning_command ? media.text : media.text.replace(/__(ACTION|EVALUATION)__[\s\S]*$/, '').trim();
      const messageId = await localStore.send(`web:${job.job_id}`, { uid: job.zalo_uid, text, attachments: media.attachments.length,
        ...(job.learning_command ? {content:job.content,format:'learning-image-v1'} : {}),
        ...(media.qrUrls ? {qrUrls:media.qrUrls} : {}) }, async () => {
        const beforeSend = job.learning_command ? async () => {
          const {valid}=await gatewayRequest({action:'validateLearningCommand',jobId:job.job_id});
          if(!valid) throw new Error('Liên kết phụ huynh hoặc phạm vi học sinh đã thay đổi; chưa gửi tin.');
        } : undefined;
        if (media.isScoreNotice) return sendScoreNotice({ api: zaloApi, store: localStore,
          key: `web:${job.job_id}`, uid: job.zalo_uid, text, content: job.content, attachments: media.attachments });
        const sent = await zaloApi.sendMessage(media.attachments.length ? { msg: text, attachments: media.attachments } : text, job.zalo_uid, undefined, beforeSend);
        return requireSendAcknowledgement(sent, media.attachments.length);
      });
      acknowledgement = { action: 'finish', jobId: job.job_id, status: 'sent',
        externalId: `${job.zalo_uid}:${messageId}`,
        ...(media.isScoreNotice ? { error: `[score-parts:${media.attachments.length + 1}:${media.attachments.length + 1}]` } : {}) };
    } catch (error) {
      await acknowledgeDispatch({ action: 'finish', jobId: job.job_id,
        status: uncertain(error) ? 'uncertain' : 'failed',
        error: (error.scoreProgress || '')+failureDetail(error) });
      return;
    } finally {
      if (media) await media.cleanup().catch(error => console.warn('[ZaloBot] Không dọn được ảnh tạm:', error?.message));
    }
    await acknowledgeDispatch(acknowledgement);
  } catch (error) {
    nextDispatchPollAt = Date.now() + nextDispatchDelay({
      sharedRetryMs:error.senderRetryMs, subscribed:workWakeup.status==='SUBSCRIBED'
    });
    if(!error.deferred)console.warn('[ZaloBot] Không đồng bộ được hàng đợi:', error?.message || error);
  } finally {
    gatewayBusy = false;
  }
}

async function sendQueuedAutomaticTuition(job) {
  await automaticTuitionScheduler.dispatchClaimed(job, async ({ uid, part, prepared }) => {
    const attempt = Number(job.payload.retry_attempt || 0);
    const baseKey = `automatic:${job.id}:${job.payload.parts.indexOf(part)}`;
    const receiptKey = baseKey + (attempt ? `:retry:${attempt}` : '');
    const priorKeys = Array.from({ length: attempt }, (_, n) => baseKey + (n ? `:retry:${n}` : ''));
    return await localStore.send(receiptKey, { uid, part }, async () => {
      if (!isSendingTime()) throw quietHoursError();
      const sent = await zaloApi.sendMessage(part.kind === 'text' ? part.content : {
        msg: 'Mã QR thanh toán học phí MindUp', attachments: [prepared.file]
      }, uid, undefined, () => { if (!isSendingTime()) throw quietHoursError(); });
      return `${uid}:${requireSendAcknowledgement(sent, part.kind === 'text' ? 0 : 1)}`;
    }, priorKeys);
  }, async (part, claimed, index) => {
    let file;
    const cleanup = async () => { if (file) await fs.promises.unlink(file).catch(() => {}); };
    try {
      const { sendAt } = await gatewayRequest({ action: 'reserveAutomaticTuitionSlot',
        jobId: claimed.id, token: claimed.token, pacing: dispatchPacing() });
      if (!sendAt) {
        if (!isSendingTime()) throw quietHoursError();
        const error=new Error('Shared Zalo dispatcher paused');error.deferred=true;throw error;
      }
      await sleep(Math.max(0, new Date(sendAt).getTime() - Date.now()));
      if (!isSendingTime()) throw quietHoursError();
      if (part.kind === 'qr') {
        file = path.join(__dirname, 'temp', `automatic_tuition_${claimed.id}_${index}.png`);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        await downloadImage(part.url, file);
      }
      return { file, cleanup };
    } catch (error) { await cleanup(); throw error; }
  });
}

function dispatchPacing() {
  return {
    spacingSeconds: 10,
    batchSize: 50,
    batchPauseSeconds: 0
  };
}

async function acknowledgeDispatch(payload) {
  const key = `ack:${payload.action}:${payload.jobId}`;
    pendingIncoming.set(key, payload);
  try {
    persistIncoming();
    await gatewayRequest(payload);
    localStore.acknowledgeEvent(payload);
    pendingIncoming.delete(key);
    persistIncoming();
    return true;
  } catch (error) {
    console.error('[ZaloBot] Chưa lưu được kết quả gửi:', error?.message || error);
    return false;
  }
}

function scheduleNextGatewayAction() {
  gatewayBatchCount++;
  const pauseSeconds = gatewayBatchCount >= botConfig.batchSize
    ? botConfig.batchPauseMinutes * 60 : 0;
  if (pauseSeconds) gatewayBatchCount = 0;
  nextGatewaySendAt = Date.now() + (pauseSeconds || getRandomDelay(
    botConfig.minDelaySeconds, botConfig.maxDelaySeconds)) * 1000;
}

function isZaloLimitError(error) {
  return /rate.?limit|quota|too many|429|giới hạn|thao tác quá nhiều|tạm khóa/i
    .test(String(error?.message || error));
}

function isUncertainSendError(error) {
  return /uncertain delivery|timeout|timed out|network|fetch failed|econn|socket|connection|aborted|reset/i
    .test(String(error?.message || error));
}

function buildParentGreeting(studentName, recipientKey) {
  const student = String(studentName || '').trim();
  const child = student ? `em ${student}` : 'con';
  const opening = student
    ? `Trung tâm MindUp xin chào Quý phụ huynh của em ${student}!`
    : 'Trung tâm MindUp xin chào Quý phụ huynh!';
  const variants = [
    `MindUp vừa gửi lời mời kết bạn Zalo tới anh/chị. Đây là kênh liên hệ của trung tâm để cập nhật lịch học, nhận xét học tập, kết quả kiểm tra và thông tin học phí của ${child}. Anh/chị vui lòng xác nhận lời mời; khi cần trao đổi, cứ nhắn tại đây để nhân sự phụ trách tiếp nhận và phản hồi. Cảm ơn anh/chị đã đồng hành cùng MindUp!`,
    `Chúng tôi gửi lời mời kết bạn để việc trao đổi về ${child} được thuận tiện hơn. Qua cuộc trò chuyện này, MindUp sẽ thông báo lịch học, tình hình học tập, điểm kiểm tra và học phí; anh/chị cũng có thể nhắn lại mọi thắc mắc cho trung tâm. Mong anh/chị xác nhận lời mời kết bạn. MindUp cảm ơn anh/chị!`,
    `MindUp rất vui được đồng hành cùng gia đình trong quá trình học tập của ${child}. Trung tâm vừa gửi lời mời kết bạn Zalo; sau khi anh/chị xác nhận, chúng tôi sẽ dùng kênh này để gửi lịch học, đánh giá học tập, kết quả kiểm tra và nhắc học phí khi cần. Nếu có điều gì muốn trao đổi, anh/chị hãy nhắn trực tiếp tại đây. Xin cảm ơn anh/chị!`,
    `Để anh/chị tiện theo dõi việc học của ${child}, MindUp đã gửi lời mời kết bạn từ tài khoản trung tâm. Khi kết nối, các thông báo về lịch học, nhận xét, điểm kiểm tra và học phí sẽ được gửi qua cuộc trò chuyện này. Anh/chị có thể phản hồi ngay tại đây, nhân sự phụ trách sẽ hỗ trợ. Rất mong anh/chị xác nhận lời mời. MindUp xin cảm ơn!`
  ];
  const hash = [...String(recipientKey || student)].reduce((value, char) => value + char.charCodeAt(0), 0);
  return `${opening}\n\n${variants[hash % variants.length]}`;
}

function buildFriendRequestGreeting(studentName) {
  const student = String(studentName || '').trim();
  return `MindUp xin chào Quý phụ huynh${student ? ` của em ${student}` : ''}. Anh/chị vui lòng đồng ý kết bạn để trung tâm tiện trao đổi việc học của con. Cảm ơn anh/chị!`;
}

async function checkQueuedParent(job) {
  const previousStatus = ['friend', 'invited', 'not_friend'].includes(job.status)
    ? job.status : 'error';
  let stage = 'Khởi tạo kiểm tra';
  const result = {
    action: 'finishParent', parentId: job.parent_id, phone: job.phone,
    uid: job.zalo_uid || null, status: previousStatus, invited: false, greeted: false,
    error: null
  };
  try {
    const phone = job.phone.startsWith('0') ? `84${job.phone.slice(1)}` : job.phone;
    let uid = job.zalo_uid || friendPhoneMap.get(phone)?.userId || null;
    if (!uid) {
      stage = 'Tìm tài khoản Zalo';
      const found = await zaloApi.findUser(phone).catch(error => {
        if (/không tìm thấy|user không hợp lệ|not found|invalid user/i
          .test(String(error?.message || error))) return null;
        throw error;
      });
      if (!found?.uid) {
        result.status = 'not_found';
        await gatewayRequest(result);
        return;
      }
      uid = String(found.uid);
    }
    result.uid = String(uid);
    stage = 'Kiểm tra quan hệ Zalo';
    const relationship = await readParentRelationship(zaloApi, result.uid, friendUserIdSet);
    if (!relationship) throw new Error('Không đọc được trạng thái kết bạn');
    if (relationship.is_friend === 1) {
      result.status = 'friend';
    } else if (relationship.is_requested === 1) {
      stage = 'Chấp nhận lời mời kết bạn';
      await zaloApi.acceptFriendRequest(result.uid);
      result.status = 'friend';
    } else {
      result.status = relationship.is_requesting === 1 ? 'invited' : 'not_friend';
      if (result.status === 'not_friend' && !job.invitation_attempted_at) {
        await gatewayRequest({ action: 'markParentAttempt', parentId: job.parent_id,
          phone: job.phone, kind: 'invite' });
        stage = 'Gửi lời mời kết bạn';
        await zaloApi.sendFriendRequest(buildFriendRequestGreeting(job.student_name), result.uid);
        result.invited = true;
        result.status = 'invited';
        // Relationship state is eventually consistent. A successful send response is
        // authoritative; only promote to friend when the immediate refresh already sees it.
        const confirmed = await zaloApi.getFriendRequestStatus(result.uid).catch(() => null);
        if (confirmed?.is_friend === 1) result.status = 'friend';
      } else if (result.status === 'not_friend' && job.invitation_attempted_at) {
        // A successful/recorded invitation remains authoritative. Zalo's relationship
        // endpoint can temporarily stop reporting is_requesting while still pending.
        result.status = 'invited';
        result.error = null;
      }
    }
    // Some Zalo accounts allow an ordinary message before friendship is accepted.
    // A successful greeting is the capability check that unlocks the tuition notice.
    if (['friend', 'invited'].includes(result.status) && !job.greeting_attempted_at &&
      !job.greeting_sent_at && (result.invited || job.invitation_sent_at || job.invitation_attempted_at)) {
      stage = 'Xếp hàng tin chào';
      await gatewayRequest({ action: 'queueParentGreeting', parentId: job.parent_id,
        phone: job.phone, uid: result.uid,
        content: buildParentGreeting(job.student_name, job.parent_id) });
    }
  } catch (error) {
    result.status = isZaloLimitError(error) ? 'rate_limited'
      : (result.status === 'friend' || result.status === 'invited' || result.status === 'not_friend'
        ? result.status : 'error');
    result.error = `${stage}: ${String(error?.message || error)}`;
    console.warn('[ZaloBot] Kiểm tra phụ huynh:', result.error);
  }
  await gatewayRequest(result);
}

async function sendQueuedTuition(job) {
  let qrSent = false;
  let externalId = null;
  if (job.content !== null) try {
    externalId = await localStore.send(`tuition:${job.job_id}:text`, { uid: job.zalo_uid, content: job.content }, async () => {
      const sent = await zaloApi.sendMessage(job.content, job.zalo_uid);
      return `${job.zalo_uid}:${requireSendAcknowledgement(sent)}`;
    });
  } catch (error) {
    await acknowledgeDispatch({ action: 'finishTuition', jobId: job.job_id,
      status: uncertain(error) ? 'uncertain' : 'failed',error:failureDetail(error) });
    return;
  }
  let qrError = null;
  if (job.qr_url) {
    const tempFile = path.join(__dirname, 'temp', `tuition_${job.job_id}.png`);
    let qrStage = 'Giữ lượt gửi QR';
    try {
      const { sendAt } = await retryPreparation(() => gatewayRequest({ action: 'reserveDispatchSlot', pacing: dispatchPacing() }));
      if (!sendAt) {const error=new Error('Hàng gửi Zalo đang tạm dừng');error.deferred=true;throw error;}
      await sleep(Math.max(0, new Date(sendAt).getTime() - Date.now()));
      fs.mkdirSync(path.dirname(tempFile), { recursive: true });
      qrStage = 'Tải ảnh từ VietQR';
      await retryPreparation(() => downloadImage(job.qr_url, tempFile));
      qrStage = 'Gửi ảnh QR qua Zalo';
      await localStore.send(`tuition:${job.job_id}:qr`, { uid: job.zalo_uid, qr: job.qr_url }, () => sendTuitionQr(zaloApi, job.zalo_uid, tempFile));
      qrSent = true;
    } catch (error) {
      qrError = `Đã gửi nội dung, ảnh QR lỗi (${error.qrStage || qrStage}): ${error?.message || error}${error?.cause?.code ? ' [' + error.cause.code + ']' : ''}`;
    } finally {
      try { fs.unlinkSync(tempFile); } catch (_) {}
    }
  }
  await acknowledgeDispatch({ action: 'finishTuition', jobId: job.job_id,
    status: 'sent', externalId, qrSent, error: qrError });
}

async function sendQueuedTuitionReceipt(job) {
  let externalId = null;
  try {
    externalId = await localStore.send(`receipt:${job.job_id}`, { uid: job.zalo_uid, content: job.content }, async () => {
      const sent = await zaloApi.sendMessage(job.content, job.zalo_uid);
      return `${job.zalo_uid}:${requireSendAcknowledgement(sent)}`;
    });
  } catch (error) {
    await acknowledgeDispatch({ action: 'finishTuitionReceipt', jobId: job.job_id,
      status: uncertain(error) ? 'uncertain' : 'failed',error:failureDetail(error) });
    return;
  }
  await acknowledgeDispatch({ action: 'finishTuitionReceipt', jobId: job.job_id, status: 'sent', externalId });
}

async function syncQueuedParentAlias(job) {
  try {
    const relationship = await zaloApi.getFriendRequestStatus(job.zalo_uid);
    if (relationship?.is_friend !== 1) {
      const relationshipStatus = relationship?.is_requesting === 1 ? 'invited' : 'not_friend';
      await gatewayRequest({ action: 'finishParentAlias', jobId: job.job_id,
        status: 'skipped', alias: null, relationshipStatus,
        error: relationshipStatus === 'invited' ? 'Đang chờ phụ huynh chấp nhận kết bạn' : 'Không còn là bạn bè Zalo' });
      return;
    }
    const alias = buildParentAlias(job.student_names, job.phone);
    await zaloApi.changeFriendAlias(alias, job.zalo_uid);
    let verified = false;
    for (let page = 1; page <= 100; page++) {
      const result = await zaloApi.getAliasList(100, page);
      if (!Array.isArray(result?.items)) throw new Error('Không đọc được biệt danh từ Zalo');
      const entry = result.items.find(item => String(item.userId) === String(job.zalo_uid));
      if (entry) {
        verified = entry.alias === alias;
        break;
      }
      if (result.items.length < 100) break;
    }
    if (!verified) throw new Error('Zalo chưa xác nhận biệt danh mới; hãy thử đồng bộ lại');
    await gatewayRequest({ action: 'finishParentAlias', jobId: job.job_id,
      status: 'success', alias, error: null, relationshipStatus: 'friend' });
  } catch (error) {
    if (isZaloLimitError(error)) nextAliasSyncAt = Date.now() + 30 * 60 * 1000;
    await gatewayRequest({ action: 'finishParentAlias', jobId: job.job_id,
      status: 'failed', alias: null, relationshipStatus: null,
      error: `Không đổi được biệt danh: ${String(error?.message || error)}` });
  }
}

async function syncParentTuition() {
  if (gatewayBusy || !zaloApi || !listenerConnected || !GATEWAY_URL || !GATEWAY_TOKEN ||
    campaignStatus !== 'idle' || Date.now()<gatewayCooldown.until || Date.now()<nextGatewaySendAt) return;
  gatewayBusy = true;
  let processedKind = null;
  try {
    if (Date.now() >= nextManualParentPollAt) {
      nextManualParentPollAt = Date.now() + IDLE_CHECK_MS;
      const { dispatch } = await gatewayRequest({ action: 'claimManualParentAction', allowAlias: Date.now() >= nextAliasSyncAt });
      if (dispatch?.job) {
        nextManualParentPollAt = Date.now() + 5000;
        processedKind = dispatch.kind;
        if (dispatch.kind === 'alias') await syncQueuedParentAlias(dispatch.job);
        else await checkQueuedParent(dispatch.job);
        return;
      }
    }
    if (Date.now() < nextParentPollAt) return;
    nextParentPollAt = Date.now() + IDLE_CHECK_MS;
    if (Date.now() >= nextAliasSyncAt) {
      const { job: aliasJob } = await gatewayRequest({ action: 'claimParentAlias' });
      if (aliasJob) {
        processedKind = 'alias';
        await syncQueuedParentAlias(aliasJob);
        return;
      }
    }
    const { job: parentJob } = await gatewayRequest({ action: 'claimParent' });
    if (parentJob) {
      processedKind = 'parent';
      await checkQueuedParent(parentJob);
      return;
    }
  } catch (error) {
    console.warn('[ZaloBot] Đồng bộ phụ huynh/học phí:', error?.message || error);
  } finally {
    if (processedKind) {
      scheduleNextGatewayAction();
      nextParentPollAt = nextGatewaySendAt;
    }
    gatewayBusy = false;
  }
}

async function flushIncoming() {
  if (!GATEWAY_URL || !GATEWAY_TOKEN || Date.now()<gatewayCooldown.until) return;
  try {
    for (const payload of localStore.pendingEvents()) {
      const key = eventKey(payload);
      if (!pendingIncoming.has(key)) pendingIncoming.set(key,payload);
    }
    await incomingQueue.flush();
  } catch (error) {
    incomingQueue.lastError = String(error?.message || error);
    console.error('[ZaloBot] Cannot persist the sync queue:', incomingQueue.lastError);
  }
}

async function refreshSyncLinks() {
  if (syncStateBusy || !listenerConnected || !GATEWAY_URL || !GATEWAY_TOKEN || Date.now()<nextSyncLinksAt || Date.now()<gatewayCooldown.until) return;
  nextSyncLinksAt = Date.now() + IDLE_CHECK_MS;
  syncStateBusy = true;
  try {
    const { state } = await gatewayRequest({ action: 'syncState' });
    if (typeof state?.revision !== 'string' || !Number.isFinite(state?.linked)) throw new Error('Invalid sync state');
    const changed = syncLinkRevision !== null && syncLinkRevision !== state.revision;
    verifiedParentCount = state.linked;
    syncLinkRevision = state.revision;
    if (changed || historyController.state.status === 'failed') historyController.requestCatchup();
  } catch (error) {
    console.warn('[ZaloBot] Cannot refresh verified Zalo links:', error?.message || error);
  } finally {
    syncStateBusy = false;
  }
}

function startGatewayListener() {
  if (!zaloApi || !GATEWAY_URL || !GATEWAY_TOKEN) return;
  if (gatewayListening && gatewayListenerApi === zaloApi) return;
  try { gatewayListenerApi?.listener?.stop(); } catch (_) {}
  gatewayListenerApi = zaloApi;
  listenerConnected = false;
  historyController.connection(false);
  gatewayListening = true;
  const listeningApi = zaloApi;
  zaloApi.listener.on('connected', () => {
    if (zaloApi !== listeningApi) return;
    listenerConnected = true;
    pendingWorkWakeups.add('all');
    workWakeup.connect().catch(console.error);
    botStatus = 'connected';
    historyController.connection(true);
    refreshSyncLinks().catch(console.error);
  });
  const disconnected = () => {
    if (zaloApi !== listeningApi) return;
    listenerConnected = false;
    botStatus = 'disconnected';
    historyController.connection(false);
    classGroupHistory.connection(false);
  };
  zaloApi.listener.on('disconnected', disconnected);
  zaloApi.listener.on('closed', disconnected);
  zaloApi.listener.on('message', (message) => {
    if (zaloApi !== listeningApi) return;
    if (message.isSelf && message.type===0) {
      if(isLearningCommand(message.data?.content)) {
        handleLearningCommand(message).catch(error=>console.warn('[ZaloBot] Lệnh tra cứu:',error.message));
        return;
      }
      if(TuitionNoticeCommand.isCommand(message.data?.content)) {
        handleTuitionNoticeCommand(message).catch(error=>console.error('[ZaloBot] Lệnh học phí:',error.message));
        return;
      }
      const isLinkCommand = !!parseParentLinkCommand(message.data?.content);
      handleParentLinkCommand(message).catch(error => {
        console.error('[ZaloBot] Không xử lý được lệnh liên kết phụ huynh:', error?.message || error);
      });
      if (isLinkCommand) return;
    }
    queueZaloMessage(message, false);
  });
  zaloApi.listener.on('old_messages', (messages, type) => {
    if (zaloApi !== listeningApi) return;
    historyController.receive(messages, type);
    classGroupHistory.receive(messages,type);
    try { persistIncoming(); } catch (error) {
      incomingQueue.lastError = String(error?.message || error);
      console.error('[ZaloBot] Cannot persist history page:', error);
    }
    flushIncoming().catch(console.error);
  });
  zaloApi.listener.on('error', error => console.warn('[ZaloBot] Zalo listener:', error));
  for (const kind of ['undo','reaction']) zaloApi.listener.on(kind,event=>{if(zaloApi===listeningApi) queueZaloUpdate(kind,event);});
  for (const [eventName,kind] of [['seen_messages','seen'],['delivered_messages','delivered']]) {
    zaloApi.listener.on(eventName,events=>{if(zaloApi===listeningApi) for(const event of events || []) queueZaloUpdate(kind,event); });
  }
  zaloApi.listener.on('old_reactions',(events,isGroup)=>{if(zaloApi===listeningApi && !isGroup) for(const event of events || []) queueZaloUpdate('reaction',event);});
  zaloApi.listener.start({ retryOnClose: true });
}

function messageTimestamp(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) return null;
  const date = new Date(numeric < 1e12 ? numeric * 1000 : numeric);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function queueZaloMessage(message, isHistory) {
  sendObserver.observe(message,isHistory);
  if (message?.isSelf && message.type === 0 && isLearningCommand(message.data?.content)) return false;
  if(message.isSelf && TuitionNoticeCommand.isCommand(message.data?.content)) return false;
  if(message?.type===1){
    const payload=encodeGroup(message,classGroupUids);if(!payload)return false;payload.isHistory=isHistory===true;
    localStore.recordEvent(payload);if(pendingIncoming.has(payload.externalId)||pendingIncoming.size>=5000)return false;
    pendingIncoming.set(payload.externalId,payload);persistIncoming();if(!isHistory)flushIncoming().catch(console.error);return true;
  }
  if (message?.type !== 0) return false;
  const content = message.data?.content;
  if (message.isSelf && parseParentLinkCommand(content)) return false;
  const messageId = String(message.data?.msgId || message.data?.cliMsgId || '');
  const zaloUid = String(message.threadId || '');
  if (!messageId || !zaloUid) return false;
  const externalId = `${zaloUid}:${messageId}`;
  const normalized = encodeMessage(message,friendProfiles.get(zaloUid));
  if(!normalized) return false;
  localStore.recordEvent({...normalized,isHistory:isHistory===true});
  if (pendingIncoming.has(externalId)) return false;
  if (pendingIncoming.size >= 5000) {
    console.error('[ZaloBot] Hàng đợi đồng bộ Zalo đầy, tạm dừng nhận thêm');
    return false;
  }
  pendingIncoming.set(externalId, {...normalized,isHistory:isHistory===true});
  if (!isHistory) {
    try { persistIncoming(); } catch (error) {
      incomingQueue.lastError = String(error?.message || error);
      console.error('[ZaloBot] Không lưu được tin đồng bộ trên máy:', error);
    }
    flushIncoming().catch(console.error);
  }
  return true;
}

function queueZaloUpdate(kind,event) {
  const payload=encodeGroupUpdate(kind,event,classGroupUids)||encodeUpdate(kind,event);
  if(payload) localStore.recordEvent(payload);
  if(!payload || pendingIncoming.has(payload.externalId) || pendingIncoming.size>=5000) return;
  pendingIncoming.set(payload.externalId,payload);
  try { persistIncoming(); } catch(error) { console.error('[ZaloBot] Cannot persist update:',error.message); }
  flushIncoming().catch(console.error);
}

function startHistorySync(maxPages) {
  return historyController.start(maxPages);
}

let lastLearningCommand = 'Chưa nhận lệnh tra cứu từ khi bot khởi động.';
let learningCommandSequence = 0;

async function handleLearningCommand(message) {
  if (READ_ONLY || !message.isSelf || message.type !== 0) return;
  const sequence = ++learningCommandSequence;
  const command = parseLearningCommand(message.data?.content);
  const uid = String(message.threadId || '');
  const id = String(message.data?.msgId || '');
  let status = 'Dùng #lichhoc, #diemdanh, #diemdanh11, #diemdanh 11/2026 hoặc #ketqua.';
  if (command && /^\d{1,30}$/.test(uid) && /^\d{1,40}$/.test(id)) {
    try {
      const {data} = await gatewayRequest({action:'queueLearningCommand',
        args:{p_uid:uid,p_external_id:id,p_kind:command.kind,p_month:command.month}});
      const outcomes = {
        queued:'Đã xếp hàng gửi kết quả.',
        duplicate:'Lệnh này đã được xử lý.',
        not_linked:'Cuộc trò chuyện chưa liên kết đúng phụ huynh.',
        no_data:'Chưa có dữ liệu phù hợp để gửi.',
        too_long:'Kết quả quá dài để gửi trong một tin.',
      };
      status = outcomes[data?.status] || 'Chưa xếp hàng được kết quả.';
      if (data?.status === 'queued') pendingWorkWakeups.add('dispatch');
    } catch (error) {
      console.warn('[ZaloBot] Lệnh tra cứu:',error.message);
      status = 'Không xử lý được lệnh. Kiểm tra gateway hoặc thử lại sau.';
    }
  }
  if (sequence === learningCommandSequence) {
    lastLearningCommand = status + '\n' + new Date().toLocaleString('vi-VN', {timeZone:'Asia/Ho_Chi_Minh'});
  }
  if (uid && id && message.data?.cliMsgId && typeof zaloApi?.undo === 'function') {
    await zaloApi.undo({msgId:id,cliMsgId:message.data.cliMsgId},uid,0)
      .catch(()=>console.warn('[ZaloBot] Không thu hồi được lệnh tra cứu.'));
  }
}

let lastTuitionCommand = null;
let tuitionCommandSequence = 0;

async function handleTuitionNoticeCommand(message) {
  if(READ_ONLY || !message.isSelf || message.type!==0) return;
  const id=String(message.data?.msgId||'');
  if(!id || !message.threadId) return;
  const commandSequence = ++tuitionCommandSequence;
  let month = null;
  let status = 'error';
  let reason = 'Không xử lý được lệnh. Kiểm tra kết nối hoặc thử lại sau.';
  try {
    const command=TuitionNoticeCommand.parseCommand(message.data?.content);
    if(command) {
      month = command.month;
      const {data}=await gatewayRequest({action:'queueTuitionCommand',args:{p_uid:String(message.threadId),p_month:month+'-01',p_external_id:command.actual?`actual:${id}`:id}});
      if(data?.queued) {
        status = 'queued';
        reason = 'Đã xếp hàng gửi học phí.';
        pendingWorkWakeups.add('dispatch');
      } else {
        status = 'not_queued';
        reason = ['Đã thanh toán đủ hoặc đã có yêu cầu chờ gửi',
          'Đã có yêu cầu học phí chờ xử lý hoặc cần đối soát.',
          'Lượt học phí đang tạm dừng trong đợt.',
          'Lượt học phí cần đối soát trong đợt trước.',
          'Không có học phí còn thiếu đủ điều kiện gửi.', 'Chưa có phiếu tự động đã gửi cho tháng này.',
          'Chưa có dữ liệu học phí thực tế hoặc mẫu đã tắt.'].includes(data?.reason)
          ? data.reason : 'Hệ thống không tạo thêm yêu cầu gửi.';
      }
    } else {
      status = 'invalid_command';
      reason = 'Dùng #hocphi hoặc #hocphithucte, có thể kèm MM/YYYY.';
    }
  } catch(error) {
    if(!month) {
      status = 'invalid_command';
      reason = 'Dùng #hocphi hoặc #hocphithucte, có thể kèm MM/YYYY.';
    } else {
      if(error.message === 'Cuộc trò chuyện chưa liên kết đúng phụ huynh') reason = error.message;
      console.warn('[ZaloBot] Lệnh học phí:', error.message);
    }
  }
  if(commandSequence === tuitionCommandSequence) {
    lastTuitionCommand = {status, reason, month, checkedAt: new Date().toISOString()};
    console.info('[ZaloBot] Kết quả #hocphi:', status);
  }
  if(message.data.cliMsgId && typeof zaloApi.undo==='function') {
    await zaloApi.undo({msgId:id,cliMsgId:message.data.cliMsgId},String(message.threadId),0).catch(()=>console.warn('[ZaloBot] Không thu hồi được lệnh học phí; yêu cầu vẫn đã xếp hàng'));
  }
}

async function handleParentLinkCommand(message) {
  if (message.type !== 0) return;
  const command = parseParentLinkCommand(message.data?.content);
  if (!command) return;
  const zaloUid = String(message.threadId || '');
  const messageId = String(message.data?.msgId || message.data?.cliMsgId || '');
  if (!zaloUid || !messageId) {
    console.warn('[ZaloBot] Bỏ qua lệnh liên kết thiếu UID hoặc mã tin nhắn');
    return;
  }
  const externalId = `self-link:${zaloUid}:${messageId}`;
  const relationship = await zaloApi.getFriendRequestStatus(zaloUid).catch(error => {
    throw new Error(`Không kiểm tra được trạng thái kết bạn: ${error?.message || error}`);
  });
  const isFriend = relationship?.is_friend === 1;
  const { result } = await gatewayRequest({
    action: 'linkParent', externalId, phone: command.phone, zaloUid, isFriend
  });
  if (!result || !['linked', 'already_linked'].includes(result.status)) {
    console.warn(`[ZaloBot] Lệnh liên kết ${command.phone} bị từ chối: ${result?.message || 'Không rõ lý do'}`);
    return;
  }

  let alias = null;
  let aliasError = null;
  try {
    alias = buildParentAlias(result.student_names, result.phone);
    await zaloApi.changeFriendAlias(alias, zaloUid);
    console.log(`[ZaloBot] Đã liên kết ${result.parent_name || command.phone} và đặt biệt danh "${alias}"`);
  } catch (error) {
    aliasError = String(error?.message || error);
    alias = null;
    console.warn('[ZaloBot] Đã liên kết phụ huynh nhưng chưa đổi được biệt danh:', aliasError);
  }
  await gatewayRequest({ action: 'recordParentAlias', externalId, alias, error: aliasError });
  friendUserIdSet.add(zaloUid);
}

// Session and Storage setup
const SESSION_DIR = path.join(__dirname, 'session');
const SESSION_FILE = path.join(SESSION_DIR, 'session.json');
const INCOMING_FILE = path.join(SESSION_DIR, 'pending-incoming.json');
const REJECTED_FILE = path.join(SESSION_DIR, 'rejected-incoming.json');
const HISTORY_FILE = path.join(SESSION_DIR, 'history-sync.json');
if (!fs.existsSync(SESSION_DIR)) {
  fs.mkdirSync(SESSION_DIR, { recursive: true });
}
const localStore = new LocalDatabase(path.join(SESSION_DIR,'zalo-local.sqlite'), GATEWAY_URL);
try{senderRuntime=JSON.parse(localStore.db.prepare("SELECT value FROM settings WHERE key='sender_runtime'").get()?.value||'null');}catch(_){}
function installControlledPacing(api){return installSendPacing(api,paceZaloSend,{
  beforeDispatch:checkSenderPermit,observer:sendObserver,
  onOutcome:({id,kind,detail=''})=>acknowledgeDispatch({action:'finishSenderAttempt',jobId:id,kind,detail})
});}
const paceZaloSend = createSendPacer({
  readDeadline: () => localStore.db.prepare("SELECT value FROM settings WHERE key='next_zalo_send_at'").get()?.value,
  writeDeadline: deadline => localStore.db.prepare("INSERT INTO settings(key,value) VALUES('next_zalo_send_at',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(String(deadline))
});
const localStorageWorker = new LocalStorageWorker({ store: localStore, request: gatewayRequest });
try {
  for (const payload of JSON.parse(fs.readFileSync(INCOMING_FILE, 'utf8'))) {
    if (payload?.externalId || (payload?.action?.startsWith('finish') && payload.jobId)) localStore.recordEvent(payload);
    if (['finish', 'finishTuition', 'finishTuitionReceipt'].includes(payload?.action) && payload.jobId) {
      // Replaying a durable acknowledgement cannot send another Zalo message.
      payload.retryAt = 0;
      pendingIncoming.set(`ack:${payload.action}:${payload.jobId}`, payload);
    }
    else if (payload?.externalId) pendingIncoming.set(payload.externalId, payload);
  }
} catch (error) {
  if (error.code !== 'ENOENT') console.error('[ZaloBot] Không đọc được tin nhận đang chờ:', error);
}
try {
  const saved = JSON.parse(fs.readFileSync(REJECTED_FILE, 'utf8'));
  if (!Array.isArray(saved)) throw new Error('Invalid rejected sync data');
  rejectedIncoming = saved;
} catch (error) {
  if (error.code !== 'ENOENT') console.error('[ZaloBot] Cannot read rejected sync messages:', error);
}
try {
  const saved = JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8'));
  historyController.state = { ...historyController.state, ...saved };
  if (['running', 'uploading'].includes(historyController.state.status)) {
    historyController.state.status = 'interrupted';
    historyController.state.error = 'Bot restarted; history will restart after connecting';
  }
} catch (error) {
  if (error.code !== 'ENOENT') console.error('[ZaloBot] Cannot read history progress:', error);
}

function persistHistory(state) {
  try {
    writeJsonAtomic(HISTORY_FILE, state);
  } catch (error) {
    console.error('[ZaloBot] Cannot save history progress:', error);
  }
}

function quarantineIncoming(payload, error) {
  const next = [...rejectedIncoming, { payload, error, rejectedAt: new Date().toISOString() }].slice(-500);
  writeJsonAtomic(REJECTED_FILE, next);
  rejectedIncoming = next;
}

function persistIncoming() {
  localStore.recordEvents(pendingIncoming.values());
  writeJsonAtomic(INCOMING_FILE, [...pendingIncoming.values()]);
}

// Bot State
let botStatus = 'disconnected'; // 'disconnected' | 'qr_ready' | 'connected'
let qrCodeDataUrl = null;
let userInfo = null;
let zaloInstance = null;
let zaloApi = null;
let isLoggingIn = false;
let automaticLoginEnabled = true;
let disconnectedSince = 0;
let nextSessionRetryAt = 0;
let sessionRetryCount = 0;

async function recoverSavedSession() {
  if (!automaticLoginEnabled || isLoggingIn || gatewayBusy || listenerConnected
      || !fs.existsSync(SESSION_FILE) || botStatus === 'qr_ready') {
    if (listenerConnected) {
      disconnectedSince = 0;
      sessionRetryCount = 0;
      nextSessionRetryAt = 0;
    }
    return;
  }
  const now = Date.now();
  if (!disconnectedSince) disconnectedSince = now;
  if (now - disconnectedSince < 60000 || now < nextSessionRetryAt) return;
  nextSessionRetryAt = now + Math.min(300000, 30000 * (2 ** Math.min(sessionRetryCount++, 4)));
  console.log('[ZaloBot] Restoring saved session after connection loss.');
  await initZaloClient();
}

let friendPhoneMap = new Map();
let friendUserIdSet = new Set();
let completedResults = [];

async function syncFriendsList() {
  if (!zaloApi || typeof zaloApi.getAllFriends !== 'function') return;
  try {
    console.log("[ZaloBot] Đang đồng bộ danh bạ bạn bè Zalo vào bộ nhớ cache...");
    const {friends,aliases,aliasesKnown} = await readContacts(zaloApi);
    const previousProfiles = new Map(friendProfiles);

    friendPhoneMap.clear();
    friendUserIdSet.clear();
    friendProfiles.clear();

    for (const f of friends) {
      const uid = String(f.userId || f.uid || '');
      if (uid) {
        friendUserIdSet.add(uid);
        const profile={displayName:f.displayName,zaloName:f.zaloName,avatar:f.avatar,
          alias:aliasesKnown?(aliases.get(uid) || ''):previousProfiles.get(uid)?.alias,aliasKnown:aliasesKnown};
        friendProfiles.set(uid,profile);
        const payload=contactPayload(uid,profile);
        if(contactFingerprints.get(uid)!==payload.externalId) {
          pendingIncoming.set(payload.externalId,payload);
          contactFingerprints.set(uid,payload.externalId);
        }
      }

      const rawPhone = String(f.phoneNumber || f.phone || '').replace(/\D/g, '');
      if (rawPhone) {
        friendPhoneMap.set(rawPhone, f);
        if (rawPhone.startsWith('84')) {
          friendPhoneMap.set('0' + rawPhone.substring(2), f);
        } else if (rawPhone.startsWith('0')) {
          friendPhoneMap.set('84' + rawPhone.substring(1), f);
        }
      }
    }
    // Aliases can outlive friendship. Mirror them without treating that UID as a friend.
    if(aliasesKnown) for(const uid of new Set([...aliases.keys(),...previousProfiles.keys()])) {
      if(friendUserIdSet.has(uid)) continue;
      const profile={...previousProfiles.get(uid),alias:aliases.get(uid) || '',aliasKnown:true};
      friendProfiles.set(uid,profile);
      const payload=contactPayload(uid,profile);
      if(contactFingerprints.get(uid)!==payload.externalId) {
        pendingIncoming.set(payload.externalId,payload);contactFingerprints.set(uid,payload.externalId);
      }
    }
    persistIncoming();flushIncoming().catch(console.error);
    console.log(`[ZaloBot] ✓ Đã đồng bộ ${friendUserIdSet.size} bạn bè vào bộ nhớ cache! Biệt danh: ${aliasesKnown?'đã đọc đầy đủ':'chưa đọc đầy đủ, giữ dữ liệu cũ'}`);
  } catch (err) {
    console.warn("[ZaloBot] Lỗi khi đồng bộ danh bạ bạn bè:", err?.message || err);
  }
}

// Campaign Queue State
let campaignQueue = [];
let campaignStatus = 'idle'; // 'idle' | 'running' | 'paused'
let isWorkerRunning = false;
let currentProgress = {
  total: 0,
  sent: 0,
  friendRequested: 0,
  failed: 0,
  skipped: 0,
  currentStudent: '',
  currentPhone: '',
  nextSendInSeconds: 0,
  batchCount: 0
};

// Anti-ban configuration
let botConfig = {
  minDelaySeconds: 45,
  maxDelaySeconds: 90,
  batchSize: 50,
  batchPauseMinutes: 30
};

// Helper: Download image to local file for Zalo attachment upload
function downloadImage(url, destPath) {
  return downloadQrImage(url, destPath);
}

// Helper: Random Delay (Anti-Ban)
function getRandomDelay(minSec, maxSec) {
  return Math.floor(Math.random() * (maxSec - minSec + 1) + minSec);
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// ==========================================
// Zalo Connection Management
// ==========================================
async function initZaloClient(forceQr = false) {
  if (isLoggingIn) return;
  isLoggingIn = true;

  try {
    let zca;
    try {
      zca = require('zca-js');
    } catch (e) {
      console.warn("[ZaloBot] Chưa tải được thư viện zca-js.");
      isLoggingIn = false;
      return;
    }

    const { Zalo, LoginQRCallbackEventType } = zca;
    if (!Zalo) {
      isLoggingIn = false;
      return;
    }

    zaloInstance = new Zalo({
      selfListen: true,
      polyfill: fetchWithDeadline,
      checkUpdate: false,
      imageMetadataGetter: readImageMetadata
    });

    // 1. Try saved session if available and not forcing new QR
    if (!forceQr && fs.existsSync(SESSION_FILE)) {
      try {
        const savedSession = JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8'));
        if (savedSession && savedSession.cookie && savedSession.imei) {
          console.log("[ZaloBot] Thử khôi phục đăng nhập bằng phiên đã lưu...");
          const api = await zaloInstance.login(savedSession);
          if (api) {
            zaloApi = installReadOnly(installControlledPacing(api), READ_ONLY);
            botStatus = 'connected';
            userInfo = { uid: api.getOwnId() };
            qrCodeDataUrl = null;
            console.log("[ZaloBot] ✓ Đăng nhập bằng session cũ thành công!");
            syncFriendsList().catch(console.error);
            startGatewayListener();
            isLoggingIn = false;
            return;
          }
        }
      } catch (sessErr) {
        console.warn('[ZaloBot] Cannot restore saved session; will retry without deleting it:', sessErr?.message || sessErr);
      }
      // A failed request does not prove that the saved credentials have expired.
      // QR replacement is explicit, so temporary outages cannot discard recovery.
      botStatus = 'disconnected';
      isLoggingIn = false;
      return;
    }

    // 2. Start QR login flow
    botStatus = 'qr_ready';
    console.log("[ZaloBot] Đang tạo mã QR đăng nhập...");

    zaloInstance.loginQR({}, (event) => {
      if (!event) return;

      if (event.type === LoginQRCallbackEventType.QRCodeGenerated) {
        if (event.data && event.data.image) {
          const rawBase64 = event.data.image.replace(/^data:image\/png;base64,/, '');
          qrCodeDataUrl = `data:image/png;base64,${rawBase64}`;
          botStatus = 'qr_ready';
          console.log("[ZaloBot] ✓ Đã sinh mã QR đăng nhập. Sẵn sàng quét trên app Zalo!");
        }
      } else if (event.type === LoginQRCallbackEventType.QRCodeScanned) {
        console.log("[ZaloBot] 📱 Mã QR đã được quét. Vui lòng bấm [Xác nhận đăng nhập] trên điện thoại!");
      } else if (event.type === LoginQRCallbackEventType.QRCodeExpired) {
        console.log("[ZaloBot] Mã QR đã hết hạn.");
        botStatus = 'disconnected';
        qrCodeDataUrl = null;
      } else if (event.type === LoginQRCallbackEventType.GotLoginInfo) {
        console.log("[ZaloBot] ✓ Nhận thông tin đăng nhập thành công. Đang lưu session...");
        try {
          fs.writeFileSync(SESSION_FILE, JSON.stringify(event.data, null, 2), 'utf8');
        } catch (e) {
          console.error("[ZaloBot] Không thể ghi file session:", e);
        }
      }
    }).then(api => {
      if (api) {
        zaloApi = installReadOnly(installControlledPacing(api), READ_ONLY);
        botStatus = 'connected';
        userInfo = { uid: api.getOwnId() };
        qrCodeDataUrl = null;
        console.log("[ZaloBot] 🎉 Đăng nhập Zalo thành công! Bot đã sẵn sàng hoạt động.");
        syncFriendsList().catch(console.error);
        startGatewayListener();
      }
    }).catch(err => {
      console.warn("[ZaloBot] Kết thúc lượt quét QR:", err?.message || err);
      if (botStatus !== 'connected') {
        botStatus = 'disconnected';
      }
    }).finally(() => {
      isLoggingIn = false;
    });

  } catch (err) {
    console.error("[ZaloBot] Lỗi khởi tạo Zalo Client:", err);
    botStatus = 'disconnected';
    isLoggingIn = false;
  }
}

// ==========================================
// Anti-Ban Campaign Worker
// ==========================================
async function startCampaignWorker() {
  if (isWorkerRunning) return;
  isWorkerRunning = true;
  campaignStatus = 'running';

  console.log(`[ZaloBot] 🚀 Bắt đầu chiến dịch gửi tin (${campaignQueue.length} phụ huynh).`);

  while (campaignQueue.length > 0) {
    if (campaignStatus === 'paused') {
      console.log("[ZaloBot] Chiến dịch đang tạm dừng...");
      await sleep(2000);
      continue;
    }
    if (campaignStatus === 'idle') {
      console.log("[ZaloBot] Chiến dịch đã dừng.");
      break;
    }

    // Batch pause check
    if (currentProgress.batchCount >= botConfig.batchSize) {
      console.log(`[ZaloBot] 🛡️ Đã gửi hết mẻ ${botConfig.batchSize} tin. Nghỉ ${botConfig.batchPauseMinutes} phút để bảo vệ tài khoản...`);
      for (let sec = botConfig.batchPauseMinutes * 60; sec > 0; sec--) {
        if (campaignStatus !== 'running') break;
        currentProgress.nextSendInSeconds = sec;
        await sleep(1000);
      }
      currentProgress.batchCount = 0;
    }

    const item = campaignQueue.shift();
    if (!item) break;

    currentProgress.currentStudent = item.studentName || 'Học sinh';
    currentProgress.currentPhone = item.phone || '';

    // Calculate human-like delay
    const delaySec = getRandomDelay(botConfig.minDelaySeconds, botConfig.maxDelaySeconds);
    console.log(`[ZaloBot] Chuẩn bị xử lý cho PH em ${item.studentName} (${item.phone}). Đợi ${delaySec}s để chống chặn...`);

    for (let s = delaySec; s > 0; s--) {
      if (campaignStatus !== 'running') break;
      currentProgress.nextSendInSeconds = s;
      await sleep(1000);
    }

    if (campaignStatus !== 'running') {
      campaignQueue.unshift(item);
      continue;
    }

    // Execute Send & Friendship check
    try {
      const result = await sendMessageToParent(item);
      currentProgress.batchCount++;
      if (result.status === 'friend_requested') {
        currentProgress.friendRequested = (currentProgress.friendRequested || 0) + 1;
        completedResults.push({
          studentId: item.studentId,
          phone: item.phone,
          studentName: item.studentName,
          status: 'friend_requested',
          isFriend: false,
          note: item.note
        });
        console.log(`[ZaloBot] [⚠️ CHƯA KẾT BẠN] Đã gửi lời mời & tin chào cho PH em ${item.studentName} (${item.phone}). Note: Cần gọi điện.`);
      } else {
        currentProgress.sent++;
        completedResults.push({
          studentId: item.studentId,
          phone: item.phone,
          studentName: item.studentName,
          status: 'sent',
          isFriend: true,
          note: 'Đã gửi học phí (Bạn bè)'
        });
        console.log(`[ZaloBot] [✓ ĐÃ GỬI BẠN BÈ] PH em ${item.studentName} (${item.phone}) thành công.`);
      }
    } catch (sendErr) {
      currentProgress.failed++;
      item.status = 'failed';
      item.error = sendErr?.message || String(sendErr);
      completedResults.push({
        studentId: item.studentId,
        phone: item.phone,
        studentName: item.studentName,
        status: 'failed',
        isFriend: false,
        error: item.error
      });
      console.error(`[ZaloBot] [✗ THẤT BẠI] Gửi PH em ${item.studentName} (${item.phone}):`, item.error);
    }
  }

  isWorkerRunning = false;
  if (campaignStatus === 'running') {
    campaignStatus = 'idle';
    console.log(`[ZaloBot] Hoàn thành chiến dịch! Gửi bạn bè: ${currentProgress.sent}, Chưa kết bạn (đã mời): ${currentProgress.friendRequested || 0}, Lỗi: ${currentProgress.failed}`);
  }
}

async function sendMessageToParent(item) {
  const cleanPhone = String(item.phone || '').replace(/\D/g, '');
  if (!cleanPhone || cleanPhone.length < 9) {
    throw new Error('Số điện thoại không hợp lệ: ' + item.phone);
  }

  // Format phone to 84... and 0...
  let intlPhone = cleanPhone;
  if (intlPhone.startsWith('0')) {
    intlPhone = '84' + intlPhone.substring(1);
  }
  let localPhone = cleanPhone;
  if (localPhone.startsWith('84')) {
    localPhone = '0' + localPhone.substring(2);
  }

  if (zaloApi && typeof zaloApi.findUser === 'function') {
    // 1. Kiểm tra bạn bè trong cache danh bạ SĐT trước (nếu có để tiết kiệm quota)
    const cachedFriend = friendPhoneMap.get(intlPhone) || friendPhoneMap.get(localPhone);
    let threadId = cachedFriend ? String(cachedFriend.userId || cachedFriend.uid) : null;

    // 2. Nếu chưa có threadId, tìm kiếm qua SĐT
    if (!threadId) {
      console.log(`[ZaloBot] Tìm kiếm tài khoản Zalo qua SĐT ${item.phone}...`);
      const userResult = await zaloApi.findUser(intlPhone).catch(() => null);
      if (!userResult || !userResult.uid) {
        throw new Error(`Không tìm thấy tài khoản Zalo với SĐT ${item.phone}`);
      }
      threadId = String(userResult.uid);
    }

    // 3. XÁC THỰC QUAN HỆ BẠN BÈ THỜI GIAN THỰC TỪ SERVER ZALO (CHUẨN XÁC 100%)
    let isFriend = false;
    let isRequesting = false;
    let isRequested = false;

    if (typeof zaloApi.getFriendRequestStatus === 'function') {
      try {
        const friendStatus = await zaloApi.getFriendRequestStatus(threadId);
        console.log(`[ZaloBot] Trạng thái quan hệ với PH em ${item.studentName} (UID: ${threadId}):`, friendStatus);
        if (friendStatus) {
          isFriend = (friendStatus.is_friend === 1);
          isRequesting = (friendStatus.is_requesting === 1);
          isRequested = (friendStatus.is_requested === 1);
        }
      } catch (stErr) {
        console.warn(`[ZaloBot] Lỗi kiểm tra getFriendRequestStatus:`, stErr?.message || stErr);
      }
    } else {
      if (friendUserIdSet.has(threadId)) {
        isFriend = true;
      }
    }

    // ========================================================
    // KỊCH BẢN 1: NẾU ĐÃ LÀ BẠN BÈ -> Gửi học phí + ảnh QR
    // ========================================================
    if (isFriend) {
      console.log(`[ZaloBot] ✓ ĐÃ LÀ BẠN BÈ với PH em ${item.studentName} (${item.phone}). Bắt đầu gửi học phí + QR...`);
      friendUserIdSet.add(threadId);
      friendPhoneMap.set(intlPhone, { userId: threadId });
      friendPhoneMap.set(localPhone, { userId: threadId });

      // Gửi tin nhắn nội dung học phí
      if (typeof zaloApi.sendMessage === 'function') {
        await zaloApi.sendMessage(item.messageText, threadId);
      }

      // Gửi ảnh mã QR đính kèm
      if (item.qrUrl && typeof zaloApi.sendMessage === 'function') {
        const tempDir = path.join(__dirname, 'temp');
        if (!fs.existsSync(tempDir)) fs.mkdirSync(tempDir, { recursive: true });
        const tempQrFile = path.join(tempDir, `qr_${Date.now()}_${Math.floor(Math.random() * 10000)}.png`);

        try {
          console.log(`[ZaloBot] Đang tải ảnh QR từ VietQR cho ${item.studentName}...`);
          await downloadImage(item.qrUrl, tempQrFile);
          console.log(`[ZaloBot] Đang gửi ảnh QR đính kèm qua Zalo cho ${item.studentName}...`);
          await zaloApi.sendMessage({
            msg: `Mã QR thanh toán học phí em ${item.studentName} (Quét để tự động điền thông tin):`,
            attachments: [tempQrFile]
          }, threadId);
          console.log(`[ZaloBot] ✓ Đã gửi ảnh QR cho ${item.studentName} thành công!`);
        } catch (imgErr) {
          console.warn("[ZaloBot] Không gửi được ảnh QR đính kèm:", imgErr?.message || imgErr);
        } finally {
          if (fs.existsSync(tempQrFile)) {
            try { fs.unlinkSync(tempQrFile); } catch (e) {}
          }
        }
      }

      item.status = 'sent';
      item.isFriend = true;
      item.note = 'Đã gửi học phí (Bạn bè)';
      return item;
    }

    // ========================================================
    // KỊCH BẢN 2: CHƯA PHẢI BẠN BÈ
    // -> Gửi lời mời kết bạn + Nhắn tin chào thân thiện + Ghi chú cần gọi điện
    // ========================================================
    console.log(`[ZaloBot] ⚠️ CHƯA KẾT BẠN với PH em ${item.studentName} (${item.phone}). Bắt đầu gửi lời mời kết bạn & tin chào...`);
    // Xóa khỏi cache nếu trước đây từng có (do mới hủy kết bạn)
    friendUserIdSet.delete(threadId);
    friendPhoneMap.delete(intlPhone);
    friendPhoneMap.delete(localPhone);

    // A. Xử lý Lời mời kết bạn
    const friendReqMsg = buildFriendRequestGreeting(item.studentName);

    let newlyRequested = false;
    if (isRequested) {
      console.log(`[ZaloBot] Phụ huynh em ${item.studentName} đã gửi lời mời trước đó. Tự động chấp nhận...`);
      try {
        if (typeof zaloApi.acceptFriendRequest === 'function') {
          await zaloApi.acceptFriendRequest(threadId);
        }
      } catch (accErr) {
        console.warn(`[ZaloBot] Lỗi chấp nhận kết bạn:`, accErr?.message || accErr);
      }
    } else if (!isRequesting) {
      try {
        if (typeof zaloApi.sendFriendRequest === 'function') {
          await zaloApi.sendFriendRequest(friendReqMsg, threadId);
          newlyRequested = true;
          console.log(`[ZaloBot] ✓ Đã gửi Lời mời kết bạn tới PH em ${item.studentName} (${item.phone}).`);
        }
      } catch (reqErr) {
        const errMsg = reqErr?.message || String(reqErr);
        if (errMsg.includes('225') || errMsg.includes('already friends')) {
          console.log(`[ZaloBot] Phụ huynh em ${item.studentName} thực tế đã là bạn bè.`);
          isFriend = true;
        } else {
          console.warn(`[ZaloBot] Lời mời kết bạn cho PH em ${item.studentName}:`, errMsg);
        }
      }
    } else {
      console.log(`[ZaloBot] Đã gửi lời mời kết bạn từ trước đó cho PH em ${item.studentName}, đang chờ đồng ý.`);
    }

    // Zalo will reject a normal chat until the parent accepts. The friend request
    // already carries the short greeting; the queued checker sends the full one later.
    if (newlyRequested) console.log(`[ZaloBot] Tin chào ngắn đã được đính kèm lời mời kết bạn.`);

    item.status = 'friend_requested';
    item.isFriend = false;
    item.note = 'Chưa kết bạn với phụ huynh này (Cần gọi điện thoại trực tiếp)';
    return item;

  } else {
    // Chế độ mô phỏng kiểm thử (nếu chưa đăng nhập Zalo thật)
    console.log(`[SIMULATION MODE] Gửi tin đến SĐT ${intlPhone}:\n${item.messageText}`);
    await sleep(400);
    item.status = 'sent';
    item.isFriend = true;
    item.note = 'Đã gửi (Mô phỏng)';
    return item;
  }
}

// ==========================================
// REST API Endpoints
// ==========================================

// 1. Trạng thái Bot và Tiến độ hiện tại
if(GATEWAY_URL) registerOnDemand(app,{gatewayUrl:GATEWAY_URL,persistResult:async payload=>{
    const key=payload.externalId;pendingIncoming.set(key,payload);persistIncoming();
    const result=await gatewayRequest(payload);pendingIncoming.delete(key);persistIncoming();return result;
  },
  getApi:()=>listenerConnected?zaloApi:null,isBusy:()=>gatewayBusy,setBusy:value=>{gatewayBusy=value;},requireAck:requireSendAcknowledgement});

app.post('/api/check-work', (req, res) => {
  if (req.headers.origin && !ALLOWED_ORIGINS.has(req.headers.origin)) return res.status(403).json({ error: 'Origin not allowed' });
  if (shuttingDown || !listenerConnected || !zaloApi) return res.status(503).json({ error: 'Bot chưa kết nối Zalo. Hãy kết nối lại trước.' });
  if (READ_ONLY) return res.status(409).json({ error: 'Bot đang ở chế độ chỉ đọc.' });
  pendingWorkWakeups.add('all');
  res.json({ accepted: true, busy: gatewayBusy, cooldownUntil: gatewayCooldown.until || null });
});

app.get('/api/status', (req, res) => {
  res.json({
    botStatus,
    readOnly: READ_ONLY,
    hasQr: !!qrCodeDataUrl,
    userInfo,
    friendsCount: friendUserIdSet.size,
    campaign: {
      status: campaignStatus,
      queueLength: campaignQueue.length,
      progress: currentProgress,
      completedResults: completedResults.slice(-100)
    },
    historySync: { ...historyController.state, listenerConnected, verifiedParents: verifiedParentCount,
      pendingUpload: [...pendingIncoming.values()].filter(p => p.action === 'syncMessage').length,
      pendingAcknowledgements: [...pendingIncoming.values()].filter(p => p.action.startsWith('finish')).length,
      rejectedMessages: rejectedIncoming.length, lastUploadError: incomingQueue.lastError },
    localStorage: { ...localStore.status(), lastError: localStorageWorker.lastError },
    workNotifications: { status: workWakeup.status, lastError: workWakeup.lastError,
      fallbackIntervalSeconds: IDLE_CHECK_MS/1000, gatewayPausedUntil: gatewayCooldown.until || null },
    classGroups:{known:classGroupUids.size,history:classGroupHistory.state},
    config: botConfig,
    sendPacing: { minimumIntervalSeconds: 10, maximumIntervalSeconds: 12, random: true },
    dispatchPolling:{busy:gatewayBusy,nextCheckAt:new Date(nextDispatchPollAt).toISOString(),maximumIdleSeconds:10},
    senderRuntime,
    tuitionNotifications: { version: 3, command: '#hocphi', actualCommand: '#hocphithucte', monthlyStatements: false, separateQr: false, monthlyAttendance: true }
  });
});

app.get('/api/learning-command-status', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.type('text/plain').send(lastLearningCommand);
});

app.get('/api/tuition-command-status', (req, res) => {
  res.set('Cache-Control', 'no-store');
  const command = lastTuitionCommand;
  res.type('text/plain').send(command
    ? [command.reason, command.month && 'Tháng học phí: '+command.month,
      'Thời điểm: '+new Date(command.checkedAt).toLocaleString('vi-VN', {timeZone:'Asia/Ho_Chi_Minh'})].filter(Boolean).join('\n')
    : 'Chưa ghi nhận lệnh #hocphi từ khi bot khởi động.');
});

app.get('/api/zalo-diagnostics', async (req, res) => {
  if (!zaloApi || botStatus !== 'connected') return res.status(503).json({ error: 'Zalo offline' });
  try {
    const [requests, account] = await Promise.all([
      zaloApi.getSentFriendRequest(), zaloApi.fetchAccountInfo()
    ]);
    const entries = Object.values(requests || {});
    res.json({ accountId: zaloApi.getOwnId(), pendingFriendRequests: entries.length,
      accountName: account?.profile?.displayName || account?.profile?.zaloName || null,
      accountPhoneSuffix: String(account?.profile?.phoneNumber || '').slice(-4) || null,
      latestRequestAt: entries.length ? Math.max(...entries.map(item => Number(item.fReqInfo?.time || 0))) : null });
  } catch (error) {
    if (error?.code === 112) return res.json({ accountId: zaloApi.getOwnId(), pendingFriendRequests: 0 });
    res.status(502).json({ error: String(error?.message || error) });
  }
});

// 2. Lấy mã QR đăng nhập
app.get('/api/qr', (req, res) => {
  if (qrCodeDataUrl) {
    const base64Data = qrCodeDataUrl.replace(/^data:image\/png;base64,/, '');
    const imgBuffer = Buffer.from(base64Data, 'base64');
    res.writeHead(200, {
      'Content-Type': 'image/png',
      'Content-Length': imgBuffer.length
    });
    res.end(imgBuffer);
  } else {
    res.status(404).send('Chưa có mã QR');
  }
});

// 3. Yêu cầu tạo mới QR đăng nhập
app.post('/api/login-qr', async (req, res) => {
  try {
    automaticLoginEnabled = true;
    initZaloClient(true).catch(console.error);
    res.json({ success: true, message: 'Đang khởi tạo mã QR...' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 4. Đăng xuất Zalo
app.post('/api/logout', (req, res) => {
  try {
    automaticLoginEnabled = false;
    try { zaloApi?.listener?.stop(); } catch (_) {}
    gatewayListening = false;
    gatewayListenerApi = null;
    listenerConnected = false;
    historyController.connection(false);
    if (fs.existsSync(SESSION_FILE)) {
      fs.unlinkSync(SESSION_FILE);
    }
    botStatus = 'disconnected';
    zaloApi = null;
    userInfo = null;
    qrCodeDataUrl = null;
    res.json({ success: true, message: 'Đã đăng xuất tài khoản Zalo.' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 5. Cập nhật cấu hình giãn cách chống chặn
app.post('/api/config', (req, res) => {
  const { minDelaySeconds, maxDelaySeconds, batchSize, batchPauseMinutes } = req.body || {};
  if (minDelaySeconds) botConfig.minDelaySeconds = Math.max(30, Number(minDelaySeconds));
  if (maxDelaySeconds) botConfig.maxDelaySeconds = Math.max(botConfig.minDelaySeconds, Number(maxDelaySeconds));
  if (batchSize) botConfig.batchSize = Math.max(10, Number(batchSize));
  if (batchPauseMinutes) botConfig.batchPauseMinutes = Math.max(5, Number(batchPauseMinutes));
  res.json({ success: true, config: botConfig });
});

// 6. Khởi động chiến dịch gửi danh sách phụ huynh
app.post('/api/start-campaign', (req, res) => {
  return res.status(409).json({ success: false, error: 'Hãy xếp hàng gửi học phí trên web để sử dụng hàng đợi chung.' });
});

// 7. Tạm dừng / Tiếp tục / Hủy chiến dịch
app.post('/api/pause-campaign', (req, res) => {
  campaignStatus = 'paused';
  res.json({ success: true, message: 'Đã tạm dừng chiến dịch.' });
});

app.post('/api/resume-campaign', (req, res) => {
  if (campaignStatus === 'paused') {
    campaignStatus = 'running';
    if (!isWorkerRunning) startCampaignWorker();
  }
  res.json({ success: true, message: 'Đã tiếp tục chiến dịch.' });
});

app.post('/api/stop-campaign', (req, res) => {
  campaignStatus = 'idle';
  campaignQueue = [];
  res.json({ success: true, message: 'Đã hủy chiến dịch hiện tại.' });
});

app.post('/api/sync-zalo-history', (req, res) => {
  try {
    const requested = Number(req.body?.maxPages || 100);
    const maxPages = Math.max(1, Math.min(200, Number.isFinite(requested) ? requested : 100));
    res.json({ success: true, historySync: startHistorySync(maxPages) });
  } catch (error) {
    res.status(503).json({ success: false, error: String(error?.message || error) });
  }
});

// 8. Gửi thử 1 tin nhắn test
app.post('/api/test-send', async (req, res) => {
  return res.status(409).json({ success: false, error: 'Hãy gửi qua Tin nhắn trên web để sử dụng hàng đợi chung.' });
});

// Khởi động server
app.post('/api/shutdown', async (req, res) => {
  // Only the local launcher may stop the service, never a web page.
  if (req.headers.origin || req.headers['sec-fetch-site']) return res.status(403).json({ error: 'Launcher only' });
  if (shuttingDown) return res.status(409).json({ error: 'Shutdown already in progress' });
  shuttingDown = true;
  const deadline = Date.now() + 120000;
  while (gatewayBusy && Date.now() < deadline) await sleep(250);
  if (gatewayBusy) {
    shuttingDown = false;
    return res.status(409).json({ error: 'Active send has not finished; retry later' });
  }
  try {
    persistIncoming();
    workWakeup.close();
    res.json({ success: true });
    setTimeout(() => process.exit(0), 300);
  } catch (error) {
    shuttingDown = false;
    res.status(500).json({ error: 'Could not persist pending messages' });
  }
});

app.listen(PORT, HOST, () => {
  console.log(`=======================================================`);
  console.log(`🤖 Dịch vụ Zalo Bot MindUp đang chạy tại: http://localhost:${PORT}`);
  console.log('Hàng gửi Zalo chung: mỗi tin cách nhau tối thiểu 10 giây, tự dừng khi Zalo giới hạn.');
  console.log(`=======================================================`);

  // Tự động kiểm tra session Zalo khi khởi động
  initZaloClient().catch(console.error);
  setInterval(()=>syncClassGroups().catch(console.error),1000).unref();
  setInterval(async () => {
    if (shuttingDown) return;
    applyWorkWakeups();
    workWakeup.connect().catch(console.error);
    if (listenerConnected && Date.now()>=gatewayCooldown.until) workWakeup.acknowledge().catch(console.error);
    await syncGatewayOutbox();
    if (shuttingDown) return;
    await syncParentTuition();
  }, 500).unref();
  setInterval(flushIncoming, 10000).unref();
  setInterval(() => { if (!shuttingDown && GATEWAY_URL && GATEWAY_TOKEN && Date.now()>=gatewayCooldown.until) localStorageWorker.tick().catch(console.error); }, 1000).unref();
  setInterval(refreshSyncLinks, 1000).unref();
  setInterval(()=>{if(listenerConnected) syncFriendsList().catch(console.error);},300000).unref();
  setInterval(() => recoverSavedSession().catch(console.error), 10000).unref();
});
