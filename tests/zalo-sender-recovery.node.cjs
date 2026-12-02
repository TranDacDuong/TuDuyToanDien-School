const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const {PGlite}=require('../services/zalo-bot/node_modules/@electric-sql/pglite');
const {SendObserver}=require('../services/zalo-bot/send-observer');
const {installSendPacing}=require('../services/zalo-bot/send-pacing');
const U=n=>'00000000-0000-0000-0000-'+String(n).padStart(12,'0');
test('live self event repairs one empty response; wrong thread, text, history or missing timestamp cannot confirm',async()=>{
 const observer=new SendObserver({clock:()=>1000000,waitMs:5});let sends=0;const outcomes=[];
 const event={isSelf:true,type:0,threadId:'123',data:{content:'Hello',ts:1000000,msgId:'456'}};
 const api=installSendPacing({sendMessage:async()=>{sends++;observer.observe(event);return {message:'',attachment:[]};}},fn=>fn(),{observer,beforeDispatch:async()=>{},onOutcome:async r=>outcomes.push(r)});
 assert.equal((await api.sendMessage('Hello','123')).message.msgId,'456');assert.equal(sends,1);assert.equal(outcomes[0].kind,'sent');
 const check=observer.begin('Hello','123');observer.observe(event,true);
 observer.observe({...event,threadId:'wrong'});observer.observe({...event,data:{...event.data,content:'wrong'}});observer.observe({...event,data:{...event.data,ts:undefined}});
 assert.equal(await observer.receipt(check),null);observer.end(check);
});
test('empty response reports once; a manual pause prevents the next SDK call',async()=>{
 const outcomes=[];let sends=0,paused=false;
 const api=installSendPacing({sendMessage:async()=>{sends++;return {message:'',attachment:[]};}},fn=>fn(),{observer:new SendObserver({waitMs:1}),beforeDispatch:async()=>{if(paused){const e=Error('Paused');e.deferred=true;throw e;}},onOutcome:async r=>outcomes.push(r)});
 await assert.rejects(api.sendMessage('Hello','123'),/no message id/);assert.equal(outcomes.length,1);assert.equal(outcomes[0].kind,'empty');
 paused=true;await assert.rejects(api.sendMessage('Next','123'),/Paused/);assert.equal(sends,1);assert.equal(outcomes.length,1);
});
test('durable 15 minute/hourly cooldown, idempotent outcomes, manual schedule/cancel and permissions',async t=>{
 const db=new PGlite();t.after(()=>db.close());
 await db.exec(`CREATE ROLE anon;CREATE ROLE authenticated;CREATE ROLE service_role;CREATE SCHEMA auth;
 CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql AS $$SELECT coalesce(current_setting('test.role',true),'service_role')$$;
 CREATE FUNCTION is_admin_actor() RETURNS boolean LANGUAGE sql AS $$SELECT coalesce(current_setting('test.admin',true),'true')::boolean$$;
 CREATE TABLE mindup_zalo_dispatch_control(id int,paused boolean);INSERT INTO mindup_zalo_dispatch_control VALUES(1,false);
 CREATE TABLE zalo_automation_state(id int,paused boolean,reason text);INSERT INTO zalo_automation_state VALUES(1,false,null);`);
 await db.exec(`CREATE TABLE message_campaigns(state text,updated_at timestamptz);INSERT INTO message_campaigns(state)VALUES('scheduled'),('finished');`);
 await db.exec(`CREATE FUNCTION list_zalo_recipient_status(text,text,integer,text,text) RETURNS jsonb LANGUAGE sql AS $$SELECT jsonb_build_array(jsonb_build_object('id','${U(4)}','queue','web','status','failed'))$$;`);
 const tables=['zalo_outbox','zalo_tuition_receipts','zalo_tuition_deliveries','tuition_notice_jobs','automatic_tuition_reminders'];
 for(const table of tables)await db.exec(`CREATE TABLE ${table}(id uuid PRIMARY KEY,status text,error_message text,updated_at timestamptz,locked_until timestamptz,lease_until timestamptz,token uuid,part_started boolean DEFAULT false,scan_pass int DEFAULT 1,scan_started boolean DEFAULT true,scan_attempts int DEFAULT 1,revision int DEFAULT 0,retry_count int DEFAULT 0,attempts int DEFAULT 1,paused boolean DEFAULT false);`);
 for(const [sig,statement] of [
  ['claim_tuition_notification(boolean)',`UPDATE tuition_notice_jobs j SET status='queued' WHERE j.status='uncertain' AND j.scan_pass=1 AND j.scan_attempts<2 AND NOT j.paused;`],
  ['claim_automatic_tuition_reminder(date,integer)',`UPDATE automatic_tuition_reminders r SET status='queued' WHERE r.status='uncertain' AND r.scan_pass=1 AND r.scan_attempts<2;`],
  ['claim_next_mindup_zalo_dispatch(integer,integer,integer)','']])await db.exec(`CREATE FUNCTION ${sig} RETURNS jsonb LANGUAGE plpgsql AS $$ BEGIN
 IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'Service role required'; END IF;
 ${statement} RETURN jsonb_build_object('claimed',true);END;$$;`);
 for(const file of ['SQL bounded Zalo delivery retries.sql','SQL Zalo sender recovery controls.sql']){await db.exec(fs.readFileSync(file,'utf8'));await db.exec(fs.readFileSync(file,'utf8'));}
 const val=async(sql,args=[])=>Object.values((await db.query(sql,args)).rows[0])[0];const state=()=>val('SELECT get_zalo_sender_runtime()');let seq=100;
 const outcome=kind=>val('SELECT record_zalo_sender_outcome($1,$2,$3)',[U(seq++),kind,'synthetic']);
 const control=async(action,time=null)=>val('SELECT control_zalo_sender($1,$2,$3)',[action,(await state()).revision,time]);
 await outcome('empty');await outcome('sent');await outcome('empty');assert.equal((await state()).empty_streak,1);
 await outcome('empty');let s=await outcome('empty');assert.equal(s.state,'cooldown');assert.equal(s.cooldown_level,1);
 assert.ok(Date.parse(s.resume_at)-Date.parse(s.server_now)>14*60000);const rev=s.revision;
 await val('SELECT record_zalo_sender_outcome($1,$2,$3)',[U(seq-1),'empty','replay']);assert.equal((await state()).revision,rev);
 assert.equal(await val('SELECT claim_next_mindup_zalo_dispatch(10,50,0)'),null);
 await db.exec(`UPDATE zalo_sender_runtime SET resume_at=now()-interval '1 second'`);assert.equal((await state()).state,'running');
 await outcome('empty');await outcome('empty');s=await outcome('empty');assert.equal(s.cooldown_level,2);assert.ok(Date.parse(s.resume_at)-Date.parse(s.server_now)>59*60000);
 s=await control('pause');await outcome('sent');assert.equal((await state()).state,'paused');
 await assert.rejects(val(`SELECT control_zalo_sender('resume',$1)`,[s.revision-1]),/đã thay đổi/);
 await control('schedule',new Date(Date.now()+3600000).toISOString());assert.equal((await state()).state,'scheduled');
 await control('resume');assert.equal((await state()).cooldown_level,2);
 for(const table of tables){const pending=['zalo_outbox','zalo_tuition_receipts'].includes(table)?'pending':'queued';await db.exec(`INSERT INTO ${table}(id,status)VALUES('${U(1)}','${pending}'),('${U(2)}','sent'),('${U(3)}','processing');`);}
 await db.exec(`INSERT INTO zalo_delivery_retry_jobs(queue,job_id,first_error) VALUES('zalo_outbox','${U(4)}','synthetic')`);
 assert.equal((await val('SELECT list_zalo_recipient_status(null,null,0,null,null)'))[0].awaiting_second_scan,true);
 await control('cancel');for(const table of tables)assert.deepEqual((await db.query(`SELECT status FROM ${table} ORDER BY id`)).rows.map(r=>r.status),['cancelled','sent','processing']);
 assert.deepEqual((await db.query('SELECT state FROM message_campaigns ORDER BY state')).rows.map(r=>r.state),['cancelled','finished']);
 assert.equal(await val('SELECT state FROM zalo_delivery_retry_jobs'),'closed');
 await control('resume');for(const table of tables)assert.equal(await val(`SELECT status FROM ${table} WHERE id='${U(1)}'`),'cancelled');
 await db.exec(`SELECT set_config('test.admin','false',false);SELECT set_config('test.role','authenticated',false);SET ROLE authenticated;`);
 await assert.rejects(state(),/Admin required/);await assert.rejects(val(`SELECT control_zalo_sender('resume',0)`),/Admin required/);
 await assert.rejects(val(`SELECT record_zalo_sender_outcome(gen_random_uuid(),'sent','')`),/permission denied/);
});
