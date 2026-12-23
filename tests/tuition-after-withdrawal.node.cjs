const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { PGlite } = require('@electric-sql/pglite');

test('unclosed tuition after withdrawal is cleared and cannot be reintroduced', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated;
      CREATE TABLE class_students(student_id uuid, class_id uuid, joined_at timestamptz, left_at timestamptz, is_trial boolean DEFAULT false);
      CREATE TABLE attendance(student_id uuid, date date, status text);
      CREATE TABLE supplementary_sessions(id int, status text, session_date date, fee_per_student numeric);
      CREATE TABLE supplementary_session_students(student_id uuid, session_id int, tuition_fee numeric);
      CREATE TABLE tuition_payments(student_id uuid, month date, amount_due numeric, amount_paid numeric DEFAULT 0,
        locked_at timestamptz, gross_amount numeric, discount_amount numeric, gross_components jsonb,
        tuition_rate_snapshots jsonb, tuition_rate_refresh_needed boolean, updated_at timestamptz, UNIQUE(student_id,month));
      CREATE FUNCTION tuition_debt_snapshot(p_student uuid,p_month date) RETURNS jsonb LANGUAGE sql STABLE AS $$
        SELECT coalesce(jsonb_agg(jsonb_build_object('month',payment.month,'remaining',available.remaining)),'[]'::jsonb)
        FROM public.tuition_payments payment
        CROSS JOIN LATERAL (SELECT payment.amount_due-payment.amount_paid AS remaining) available
        WHERE payment.student_id=p_student AND payment.month<=p_month AND available.remaining>0;
      $$;
    `);
    const student = i => `00000000-0000-0000-0000-${String(i).padStart(12, '0')}`;
    const cls = student(100);
    for (let i=1; i<=7; i++) await db.query('INSERT INTO class_students VALUES($1,$2,$3,$4,false)', [student(i),cls,'2026-07-01','2026-10-16']);
    await db.query('INSERT INTO class_students VALUES($1,$2,$3,NULL,false)', [student(2),student(101),'2026-10-20']);
    await db.query("INSERT INTO attendance VALUES($1,'2026-11-06','makeup')", [student(3)]);
    await db.exec("INSERT INTO supplementary_sessions VALUES(1,'completed','2026-11-10',120000)");
    await db.query('INSERT INTO supplementary_session_students VALUES($1,1,120000)', [student(4)]);
    for (let i=1; i<=7; i++) await db.query("INSERT INTO tuition_payments(student_id,month,amount_due,amount_paid,locked_at) VALUES($1,'2026-11-01',960000,$2,$3)", [student(i),i===6?100000:0,i===5?'2026-11-30':null]);
    await db.query("INSERT INTO tuition_payments(student_id,month,amount_due) VALUES($1,'2026-10-01',120000)", [student(1)]);
    await db.exec(fs.readFileSync('SQL prevent tuition after withdrawal.sql','utf8'));
    const get = async (i, month='2026-11-01') => (await db.query('SELECT amount_due,amount_paid FROM tuition_payments WHERE student_id=$1 AND month=$2',[student(i),month])).rows[0];
    assert.equal(Number((await get(1)).amount_due),0);
    assert.equal(Number((await get(1,'2026-10-01')).amount_due),120000);
    for (const i of [2,3,4,5]) assert.equal(Number((await get(i)).amount_due),960000);
    await db.query("INSERT INTO tuition_payments(student_id,month,amount_due) VALUES($1,'2026-11-01',960000) ON CONFLICT(student_id,month) DO UPDATE SET amount_due=excluded.amount_due",[student(5)]);
    assert.equal(Number((await get(5)).amount_due),960000);
    assert.equal(Number((await get(6)).amount_due),0);
    assert.equal(Number((await get(6)).amount_paid),100000);
    await db.query("UPDATE tuition_payments SET amount_due=960000 WHERE student_id=$1 AND month='2026-11-01'",[student(1)]);
    assert.equal(Number((await get(1)).amount_due),0);
    const debt=(await db.query("SELECT tuition_debt_snapshot($1,'2026-12-01') AS debt",[student(1)])).rows[0].debt;
    assert.equal(debt.length,1);
    assert.equal(debt[0].month,'2026-10-01');
    await db.query('UPDATE class_students SET left_at=NULL WHERE student_id=$1',[student(7)]);
    await db.query("UPDATE tuition_payments SET amount_due=960000 WHERE student_id=$1 AND month='2026-11-01'",[student(7)]);
    assert.equal(Number((await get(7)).amount_due),960000);
    await db.query("UPDATE class_students SET left_at='2026-10-16' WHERE student_id=$1",[student(7)]);
    assert.equal(Number((await get(7)).amount_due),0);
  } finally { await db.close(); }
});
