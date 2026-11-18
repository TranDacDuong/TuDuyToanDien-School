const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { PGlite } = require('../services/zalo-bot/node_modules/@electric-sql/pglite');
const { isLearningCommand, parseLearningCommand } = require('../services/zalo-bot/learning-command');

test('learning commands accept explicit or Vietnam-local months and reject other hashtags', () => {
  const now = new Date('2026-11-30T17:30:00Z');
  assert.deepEqual(parseLearningCommand('#DIEMDANH', now), {kind:'diemdanh',month:'2026-12-01'});
  assert.deepEqual(parseLearningCommand('#diemdanh11', now), {kind:'diemdanh',month:'2026-11-01'});
  assert.deepEqual(parseLearningCommand('#diemdanh 11/2025', now), {kind:'diemdanh',month:'2025-11-01'});
  for (const name of ['lichhoc','ketqua']) assert.deepEqual(parseLearningCommand('#'+name), {kind:name,month:null});
  for (const value of ['#diemdanh13','#lichhoc 11','#diemdanh11 2025']) {
    assert.equal(isLearningCommand(value),true);
    assert.equal(parseLearningCommand(value),null);
  }
  for (const value of ['#buoitiep','#hocbu','#hocphi','lịch #lichhoc','#ketquakhac']) {
    assert.equal(isLearningCommand(value),false);
  }
});

test('database queues one scoped response and guards the link again at dispatch', async () => {
  const db = new PGlite();
  const id = suffix => '00000000-0000-0000-0000-'+String(suffix).padStart(12,'0');
  const [parent, other, child, sibling, stranger, cls, room, evaluation, draft] = [2,3,4,5,6,7,8,9,10].map(id);
  try {
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE SCHEMA auth;
      CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql AS $$SELECT current_setting('test.role',true)$$;
      CREATE TABLE users(id uuid PRIMARY KEY,role text,full_name text);
      CREATE TABLE zalo_verified_links(audience_user_id uuid,zalo_uid text,enabled boolean);
      CREATE TABLE parent_students(parent_id uuid,student_id uuid,revoked_at timestamptz);
      CREATE TABLE classes(id uuid,class_name text);
      CREATE TABLE rooms(id uuid,room_name text,location text);
      CREATE TABLE class_students(student_id uuid,class_id uuid,joined_at timestamptz,left_at timestamptz,is_trial boolean);
      CREATE TABLE class_schedules(id integer,class_id uuid,weekday integer,session_no integer,effective_from date,start_time time,end_time time,room_id uuid);
      CREATE TABLE class_student_schedules(class_id uuid,student_id uuid,session_no integer,schedule_id integer,effective_from date);
      CREATE TABLE attendance(student_id uuid,class_id uuid,date date,status text);
      CREATE TABLE session_student_evaluations(id uuid,student_id uuid,class_id uuid,state text,final_message text,
        generated_message text,notification_published_at timestamptz,sent_at timestamptz);
      CREATE TABLE evaluation_zalo_publications(evaluation_id uuid,parent_id uuid);
      CREATE TABLE messages(id uuid DEFAULT gen_random_uuid(),conversation_id uuid,sender_id uuid,content text,transport text,zalo_dispatch_source text);
      CREATE TABLE zalo_outbox(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),message_id uuid,conversation_id uuid,audience_user_id uuid,
        zalo_uid text,content text,dispatch_priority integer,status text DEFAULT 'pending');
      CREATE FUNCTION ensure_mindup_official_audience_conversation(p_parent uuid) RETURNS uuid LANGUAGE sql AS $$SELECT p_parent$$;
      CREATE FUNCTION claim_next_mindup_zalo_dispatch_with_automatic(integer,integer,integer,date,integer,boolean)
      RETURNS jsonb LANGUAGE sql AS $$
        UPDATE zalo_outbox SET status='processing' WHERE id=(SELECT id FROM zalo_outbox WHERE status='pending' ORDER BY content LIMIT 1)
        RETURNING jsonb_build_object('kind','web','job_id',id)
      $$;
      INSERT INTO users VALUES ('${parent}','parent','Parent'),('${other}','parent','Other'),
        ('${child}','student','Child A'),('${sibling}','student','Child B'),('${stranger}','student','Hidden');
      INSERT INTO zalo_verified_links VALUES ('${parent}','123',true),('${other}','456',false);
      INSERT INTO parent_students VALUES ('${parent}','${child}',null),('${parent}','${sibling}',null),
        ('${parent}','${stranger}',now()),('${other}','${stranger}',null);
      INSERT INTO classes VALUES ('${cls}','Math');
      INSERT INTO rooms VALUES ('${room}','Room 1','Center');
      INSERT INTO class_students VALUES ('${child}','${cls}','2024-10-01',null,false),
        ('${sibling}','${cls}','2024-10-01',null,false),('${stranger}','${cls}','2024-10-01',null,false);
      INSERT INTO class_schedules VALUES (1,'${cls}',1,1,'2024-10-01','18:00','19:00','${room}'),
        (2,'${cls}',2,2,'2024-10-01','20:00','21:00',null),
        (3,'${cls}',3,1,'2099-10-01','17:00','18:00','${room}');
      INSERT INTO class_student_schedules VALUES ('${cls}','${child}',1,1,'2024-10-01');
      INSERT INTO attendance VALUES ('${child}','${cls}','2025-11-03','present'),
        ('${sibling}','${cls}','2025-11-10','trial'),('${stranger}','${cls}','2025-11-20','absent'),
        ('${child}','${cls}','2025-12-01','makeup');
      INSERT INTO session_student_evaluations VALUES
        ('${evaluation}','${child}','${cls}','sent','Published note',null,'2025-11-15',null),
        ('${draft}','${child}','${cls}','draft','Hidden draft',null,null,null);
      INSERT INTO evaluation_zalo_publications VALUES ('${evaluation}','${parent}'),('${draft}','${parent}');
    `);
    const migration=fs.readFileSync('SQL Zalo learning commands.sql','utf8');
    await db.exec(migration);
    await db.exec(migration);
    const queue=async(uid,key,kind,month=null)=>(await db.query('SELECT queue_zalo_learning_command($1,$2,$3,$4) AS result',[uid,key,kind,month])).rows[0].result.status;
    await db.exec("SELECT set_config('test.role','authenticated',false)");
    await assert.rejects(()=>queue('123','1','lichhoc'),/Service role required/);
    await db.exec("SELECT set_config('test.role','service_role',false)");
    assert.equal(await queue('456','1','lichhoc'),'not_linked');
    assert.equal(await queue('123','1','lichhoc'),'queued');
    assert.equal(await queue('123','1','ketqua'),'duplicate');
    assert.equal(await queue('123','2','diemdanh','2025-11-01'),'queued');
    assert.equal(await queue('123','3','ketqua'),'queued');
    assert.equal(await queue('123','4','diemdanh','2025-01-01'),'no_data');
    const jobs=(await db.query('SELECT content FROM zalo_outbox')).rows.map(row=>row.content);
    assert.equal(jobs.length,3);
    assert.match(jobs[0],/Child A — Math\nT2 18:00–19:00 · Room 1 \(Center\)/);
    assert.match(jobs[0],/từ 01\/10\/2099/);
    assert.doesNotMatch(jobs[0].split('Child B')[0],/20:00/);
    assert.match(jobs[1],/03\/11 Có mặt[\s\S]*10\/11 Học thử/);
    assert.doesNotMatch(jobs[1],/01\/12/);
    assert.match(jobs[2],/Published note/);
    assert.ok(jobs.every(content=>!content.includes('Hidden')));
    const {job}=(await db.query("SELECT claim_zalo_dispatch_with_learning_metadata(10,50,0,null,0,false) AS job")).rows[0];
    assert.equal(job.learning_command,true);
    const validate=async()=>(await db.query('SELECT validate_zalo_learning_command($1) AS valid',[job.job_id])).rows[0].valid;
    assert.equal(await validate(),true);
    await db.query('UPDATE parent_students SET revoked_at=now() WHERE parent_id=$1 AND student_id=$2',[parent,child]);
    assert.equal(await validate(),false);
  } finally { await db.close(); }
});
