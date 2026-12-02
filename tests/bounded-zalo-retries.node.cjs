const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const {PGlite}=require('../services/zalo-bot/node_modules/@electric-sql/pglite');
const {uncertain,failureDetail,withDeadline,prepareWithDeadline}=require('../services/zalo-bot/delivery-policy');
const {createSendPacer}=require('../services/zalo-bot/send-pacing');
test('random pacing persists 10–12 seconds across failures and restart',async()=>{
 let now=0,deadline=0;const starts=[],randoms=[0,0.5,1,0];
 const config={clock:()=>now,random:()=>randoms.shift(),readDeadline:()=>deadline,writeDeadline:v=>deadline=v,sleep:async ms=>now+=ms};
 const pace=createSendPacer(config);
 await pace(()=>starts.push(now));await assert.rejects(pace(()=>{starts.push(now);throw Error('rejected');}));
 await pace(()=>starts.push(now));await createSendPacer(config)(()=>starts.push(now));
 assert.deepEqual(starts,[0,10000,21000,33000]);
});
test('timeouts release the lane but cannot authorize another send; late preparation is cleaned',async()=>{
 assert.equal(uncertain(Error('network timeout')),true);assert.equal(uncertain({message:'upload timeout',notSent:true}),false);
 assert.match(failureDetail(Error('recipient rejected')),/^\[retryable:not-sent\]/);
 assert.doesNotMatch(failureDetail(Error('Zalo returned no message id')), /retryable/);
 await assert.rejects(withDeadline(()=>new Promise(()=>{}),5),e=>uncertain(e));
 let complete,cleaned=false;const pending=prepareWithDeadline(()=>new Promise(resolve=>complete=resolve),5);
 await assert.rejects(pending,e=>!uncertain(e));complete({cleanup:async()=>cleaned=true});await new Promise(r=>setTimeout(r,5));assert.equal(cleaned,true);
});
test('all five queues defer one proven failure; uncertain/sent/cancelled and historical failures never replay',async t=>{
 const db=new PGlite();t.after(()=>db.close());
 await db.exec(`CREATE ROLE anon;CREATE ROLE authenticated;CREATE ROLE service_role;CREATE SCHEMA auth;
 CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql AS $$SELECT 'service_role'::text$$;`);
 await db.exec('CREATE FUNCTION is_admin_actor() RETURNS boolean LANGUAGE sql AS $$SELECT false$$;');
 const tables=['zalo_outbox','zalo_tuition_receipts','zalo_tuition_deliveries','tuition_notice_jobs','automatic_tuition_reminders'];
 for(const table of tables)await db.exec(`CREATE TABLE ${table}(id uuid PRIMARY KEY,status text,error_message text,updated_at timestamptz,locked_until timestamptz,lease_until timestamptz,token uuid,part_started boolean DEFAULT false,scan_pass int DEFAULT 1,scan_started boolean DEFAULT true,scan_attempts int DEFAULT 1,revision int DEFAULT 0,retry_count int DEFAULT 0,attempts int DEFAULT 1);`);
 // Exact anchors are deliberately checked by the migration against the current claims.
 await db.exec(`CREATE FUNCTION claim_tuition_notification(boolean) RETURNS jsonb LANGUAGE plpgsql AS $$ BEGIN
 IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'Service role required'; END IF;
 UPDATE tuition_notice_jobs j SET status='queued' WHERE j.status='uncertain' AND j.scan_pass=1 AND j.scan_attempts<2 AND NOT j.paused;
 RETURN null;END;$$;
 CREATE FUNCTION claim_automatic_tuition_reminder(date,integer) RETURNS jsonb LANGUAGE plpgsql AS $$ BEGIN
 IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'Service role required'; END IF;
 UPDATE automatic_tuition_reminders r SET status='queued' WHERE r.status='uncertain' AND r.scan_pass=1 AND r.scan_attempts<2;
 RETURN null;END;$$;
 CREATE FUNCTION claim_next_mindup_zalo_dispatch(integer,integer,integer) RETURNS jsonb LANGUAGE plpgsql AS $$ BEGIN
 IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'Service role required'; END IF;RETURN null;END;$$;
 ALTER TABLE tuition_notice_jobs ADD COLUMN paused boolean DEFAULT false;`);
 const migration=fs.readFileSync('SQL bounded Zalo delivery retries.sql','utf8');await db.exec(migration);await db.exec(migration);
 for(const table of tables){
  await db.exec(`INSERT INTO ${table}(id,status) SELECT ('00000000-0000-0000-0000-'||lpad(n::text,12,'0'))::uuid,'processing' FROM generate_series(1,5)n;
   UPDATE ${table} SET status='${table.includes('notice')||table==='automatic_tuition_reminders'?'uncertain':'failed'}',error_message='[retryable:not-sent] recipient rejected' WHERE id::text LIKE '%000001';
   UPDATE ${table} SET status='uncertain',error_message='network timeout' WHERE id::text LIKE '%000002';
   UPDATE ${table} SET status='sent' WHERE id::text LIKE '%000003';
   UPDATE ${table} SET status='cancelled' WHERE id::text LIKE '%000004';
   UPDATE ${table} SET status='failed',error_message='old failure' WHERE id::text LIKE '%000005';`);
 }
 const count=async()=>Number((await db.query('SELECT count(*) n FROM zalo_delivery_retry_jobs')).rows[0].n);
 assert.equal(await count(),5);assert.equal((await db.query('SELECT process_zalo_delivery_retries() n')).rows[0].n,0);
 for(const table of tables){
  await db.exec(`INSERT INTO ${table}(id,status) VALUES('00000000-0000-0000-0000-000000000006','processing');
   UPDATE ${table} SET status='failed',error_message='[deferred:sender] manual pause' WHERE id::text LIKE '%000006';`);
  const status=(await db.query(`SELECT status FROM ${table} WHERE id::text LIKE '%000006'`)).rows[0].status;
  assert.equal(status,['zalo_outbox','zalo_tuition_receipts'].includes(table)?'pending':'queued');
  await db.exec(`DELETE FROM ${table} WHERE id::text LIKE '%000006'`);
 }
 assert.equal(await count(),5);
 await db.exec("UPDATE zalo_delivery_retry_jobs SET retry_at=now()-interval '1 second'");
 assert.equal((await db.query('SELECT process_zalo_delivery_retries() n')).rows[0].n,5);
 for(const table of tables){
  const rows=(await db.query(`SELECT status FROM ${table} ORDER BY id`)).rows.map(r=>r.status);
  assert.equal(rows[0],['tuition_notice_jobs','automatic_tuition_reminders','zalo_tuition_deliveries'].includes(table)?'queued':'pending');
  assert.deepEqual(rows.slice(1),['uncertain','sent','cancelled','failed']);
  await db.exec(`UPDATE ${table} SET status='processing' WHERE id::text LIKE '%000001';UPDATE ${table} SET status='failed',error_message='[retryable:not-sent] second failure' WHERE id::text LIKE '%000001';`);
 }
 assert.equal(await count(),5);assert.equal((await db.query('SELECT process_zalo_delivery_retries() n')).rows[0].n,0);
 await db.exec('SET ROLE authenticated');await assert.rejects(db.query('SELECT process_zalo_delivery_retries()'),/permission denied/);
});
