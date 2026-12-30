const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');

test('PostgreSQL freezes the planned count independently from attendance and paid amounts', async t => {
  const db = new PGlite();
  t.after(()=>db.close());
  const student = '00000000-0000-0000-0000-000000000001';
  const math = '00000000-0000-0000-0000-000000000002';
  const physics = '00000000-0000-0000-0000-000000000003';
  const month = '2020-11-01';
  await db.exec(`
    CREATE TABLE class_students(student_id uuid,class_id uuid,joined_at date,left_at date,is_trial boolean,tuition_starts_on date);
    CREATE TABLE class_schedules(id int,class_id uuid,weekday int,session_no int,effective_from date);
    CREATE TABLE class_student_schedules(student_id uuid,class_id uuid,schedule_id int,effective_from date);
    CREATE TABLE attendance(student_id uuid,class_id uuid,schedule_id int,date date,status text,status_overridden boolean);
    CREATE TABLE classes(id uuid PRIMARY KEY,class_name text,hidden boolean);
    CREATE TABLE tuition_payments(student_id uuid,month date,amount_due numeric,amount_paid numeric);
    CREATE TABLE tuition_transfer_bundles(student_id uuid);
    CREATE FUNCTION class_tuition_rate(uuid,date,uuid) RETURNS jsonb LANGUAGE sql STABLE AS
      $$SELECT '{"tuition_type":"per_session","tuition_fee":120000}'::jsonb$$;
    CREATE FUNCTION tuition_discount_totals(uuid,date,jsonb) RETURNS jsonb LANGUAGE sql STABLE AS
      $$SELECT jsonb_build_object('due',coalesce(sum((c->>'amount')::numeric),0),'discount',0) FROM jsonb_array_elements($3)c$$;
    INSERT INTO classes VALUES ('${math}','Toán',false),('${physics}','Vật lý',false);
    INSERT INTO class_students VALUES ('${student}','${math}','${month}',NULL,false,NULL),('${student}','${physics}','${month}',NULL,false,NULL);
    INSERT INTO class_schedules VALUES (1,'${math}',4,1,'2020-01-01'),(2,'${physics}',4,1,'2020-01-01');
    INSERT INTO attendance SELECT '${student}',s.class_id,s.id,d,'absent',true
      FROM class_schedules s CROSS JOIN unnest(ARRAY['2020-11-05','2020-11-12','2020-11-19','2020-11-26']::date[]) d;
    UPDATE attendance SET status='makeup' WHERE class_id='${math}' AND date='2020-11-12';
    INSERT INTO tuition_payments VALUES ('${student}','${month}',120000,100000);`);
  const migration = fs.readFileSync(path.join(__dirname,'..','SQL separate actual and notified tuition.sql'),'utf8');
  await db.exec(migration.slice(0,migration.indexOf('CREATE OR REPLACE FUNCTION public.parent_notice_memo')).replace(/BEGIN;\s*/,''));
  const debt = () => db.query('SELECT public.parent_notice_debts($1,$2) AS debts',[student,month]);
  const result = (await debt()).rows[0].debts;
  assert.equal(result.length,1);
  assert.equal(result[0].due,480000);
  assert.equal(result[0].remaining,380000);
  assert.deepEqual(result[0].notice_classes.map(c=>[c.class_id,c.sessions,c.dates]),[
    [math,4,['2020-11-05','2020-11-12','2020-11-19','2020-11-26']]
  ]);
  assert.deepEqual((await db.query('SELECT amount_due,amount_paid FROM tuition_payments')).rows,[{amount_due:'120000',amount_paid:'100000'}]);
  await db.exec('UPDATE tuition_payments SET amount_paid=480000');
  assert.deepEqual((await debt()).rows[0].debts,[]);
});
