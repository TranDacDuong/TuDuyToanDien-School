const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const {sendNotification}=require('../services/zalo-bot/tuition-notification-v1');
const {PGlite}=require('../services/zalo-bot/node_modules/@electric-sql/pglite');

test('lost acknowledgement is retried without publishing the part again',async()=>{
 let sends=0,acks=0;
 const seen=new Map();
 await sendNotification({id:'job',token:'token',revision:0,next_part:0,dispatch_uid:'123',payload:{}},{
  api:{sendMessage:async(content,uid,type,guard)=>{await guard();sends++;return {message:{msgId:'456'}};}},
  store:{confirmedSend:()=>null,send:async(key,identity,operation)=>{assert.ok(!seen.has(key));const value=await operation();seen.set(key,value);return value;}},
  rpc:async()=>true,acknowledge:async receipt=>{acks++;assert.equal(receipt.args.p_external_id,'123:456');return acks>1;},
  schedule:()=>({allowed:true}),wait:async()=>{},
  prepare:async()=>({manifest:['text'],text:'text',parts:[{kind:'text',content:'text',identity:'text'}],cleanup:async()=>{}}),
 });
 assert.equal(sends,1);assert.equal(acks,2);
});

test('expired acknowledged prefixes resume, while started or unacknowledged parts remain uncertain',async()=>{
 const db=new PGlite();
 try {
  await db.exec(`
   CREATE TABLE tuition_notice_jobs(id int,status text,token text,lease_until timestamptz,updated_at timestamptz,
     part_started boolean,next_part int,error_message text,acknowledgements jsonb);
   CREATE FUNCTION claim_tuition_notification(boolean) RETURNS jsonb LANGUAGE plpgsql AS $$
   BEGIN
    UPDATE public.tuition_notice_jobs SET status='uncertain',lease_until=NULL,error_message='Interrupted dispatcher; kết quả gửi chưa xác nhận',updated_at=now() WHERE status='processing' AND lease_until<=now();
    RETURN null;
   END;$$;
   INSERT INTO tuition_notice_jobs VALUES
    (1,'uncertain','token',null,now(),false,1,'Interrupted dispatcher; kết quả gửi chưa xác nhận','[{"index":0,"external_id":"123:456"}]'),
    (2,'uncertain','token',null,now(),true,1,'Interrupted dispatcher; kết quả gửi chưa xác nhận','[{"index":0,"external_id":"123:456"}]'),
    (3,'uncertain','token',null,now(),false,1,'Interrupted dispatcher; kết quả gửi chưa xác nhận','[]'),
    (4,'processing','token',now()-interval '1 minute',now(),false,1,null,'[{"index":0,"external_id":"123:456"}]');
  `);
  const sql=fs.readFileSync('SQL resume acknowledged notice parts.sql','utf8');
  await db.exec(sql);await db.exec(sql);
  await db.query('SELECT claim_tuition_notification(false)');
  assert.deepEqual((await db.query('SELECT status FROM tuition_notice_jobs ORDER BY id')).rows.map(r=>r.status),
    ['queued','uncertain','uncertain','queued']);
 } finally {await db.close();}
});
