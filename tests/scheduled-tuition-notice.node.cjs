const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createRequire } = require('node:module');
const sharp = createRequire(path.resolve('services/zalo-bot/package.json'))('sharp');
const Calculation = require('../tuition-calculation');
const Media = require('../services/zalo-bot/tuition-notification-v3');
const { prepareNotification } = require('../services/zalo-bot/tuition-notification');
const { createScheduler } = require('../services/zalo-bot/tuition-reminder-scheduler');
const { PGlite } = createRequire(path.resolve('services/zalo-bot/package.json'))('@electric-sql/pglite');

function fixture() {
  const classes = [{ id: 'class', class_name: 'Vật lý 10', tuition_type: 'per_session', tuition_fee: 100000,
    class_schedules: [{ id: 1, weekday: 6, session_no: 1, start_time: '18:00', end_time: '19:30', effective_from: '2026-01-01' }] }];
  const context = {
    classes, classStudents: [{ student_id: 'student', class_id: 'class', joined_at: '2026-10-01' }],
    attData: [{ student_id: 'student', class_id: 'class', date: '2026-10-03', schedule_id: 1, status: 'absent', status_overridden: true },
      { student_id: 'student', class_id: 'class', date: '2026-10-10', schedule_id: 1, status: 'trial', status_overridden: true },
      { student_id: 'student', class_id: 'class', date: '2026-10-12', schedule_id: 99, status: 'makeup', status_overridden: true }],
    payments: [{ student_id: 'student', month: '2026-10-01', amount_due: 500000, amount_paid: 200000,
      gross_amount: 500000, discount_amount: 0, note: 'Chuyển dư từ học phí tháng 2026-09: 100.000đ',
      gross_components: [{ class_id: 'class', amount: 500000, percent: 0 }] }]
  };
  return { version: 3, month: '2026-10', captured_at: '2026-11-01T00:00:00Z',
    bank: { code: 'vietinbank', bankName: 'VietinBank', account: '104888332556' },
    children: [{ student_id: 'student', student_name: 'Học sinh thử nghiệm', remaining: 300000,
      transfer_memo: 'SEVQR HP1026 Thu Nghiem 1234',
      debts: [{ month: '2026-10-01', remaining: 300000 }] }],
    statement_context: context, billing_context: context };
}

test('one default present session preserves all planned sessions; no present sessions removes the charge', () => {
  const payload = fixture();
  const input = { ...payload.billing_context, ym: payload.month, billingMode: 'scheduled', payments: {} };
  const [row] = Calculation.buildRowsForMonth(input);
  assert.equal(row.scheduledSessions, 5);
  assert.equal(row.amount, 500000);
  assert.equal(Calculation.buildRowsForMonth({ ...input, attData: [] })[0].amount, row.amount);
  const allAbsent = ['03','10','17','24','31'].map(day => ({
    student_id:'student',class_id:'class',date:`2026-10-${day}`,schedule_id:1,status:'absent'
  }));
  assert.equal(Calculation.buildRowsForMonth({ ...input, attData: allAbsent })[0].amount, 0);
  assert.equal(Calculation.buildRowsForMonth({ ...input, attData: allAbsent.slice(0,4) })[0].amount, 500000);
  assert.equal(Calculation.buildRowsForMonth({ ...input, billingMode: 'actual' })[0].amount, 400000);
});

test('confirmed attendance between enrollment periods is billed once and appears on the statement', () => {
  const payload = fixture();
  const context = payload.statement_context;
  payload.month = '2026-12';
  const debt = { month: '2026-12-01', remaining: 780000 };
  context.classes[0].tuition_fee = 120000;
  context.classes[0].class_schedules = [1, 5].map((weekday, i) => ({
    id: i + 1, weekday, session_no: i + 1, start_time: '18:00', end_time: '19:30'
  }));
  context.classStudents = [
    { student_id: 'student', class_id: 'class', joined_at: '2026-11-01', left_at: '2026-12-02' },
    { student_id: 'student', class_id: 'class', joined_at: '2026-12-14' },
  ];
  context.attData = ['06', '07', '13', '14'].map(day => ({
    student_id: 'student', class_id: 'class', date: '2026-12-' + day, schedule_id: 1, status: 'present', status_overridden: true
  }));
  context.attData.push({ ...context.attData[0], date: '2026-12-08', status_overridden: false },
    { ...context.attData[0], date: '2026-12-09', status: 'trial' },
    { ...context.attData[0], date: '2026-12-10', status: 'absent' });
  context.payments = [];
  const row = Calculation.buildRowsForMonth({ ...context, ym: payload.month, billingMode: 'scheduled', payments: {} })[0];
  assert.equal(row.scheduledSessions, 5);
  assert.equal(row.billableSessions, 8);
  assert.equal(row.amount, 960000);
  assert.deepEqual(row.billableDates.map(date => date.slice(-2)), ['06', '07', '13', '14', '18', '21', '25', '28']);
  const lines = Media.summaryLines(payload, { id: 'student', debts: [debt] });
  assert.ok(lines.some(line => line.text?.startsWith('8 buổi tính phí')));
  assert.ok(lines.some(line => line.text?.includes('06/12, 07/12, 13/12, 14/12')));
});

test('one tuition image embeds QR and separates carried credit from cash already paid', async () => {
  const payload = fixture();
  const calls = [];
  const result = await prepareNotification(payload, { download: async (url, file) => {
    calls.push(url);
    await sharp({ create: { width: 390, height: 390, channels: 3, background: '#000000' } }).png().toFile(file);
  } });
  try {
    assert.equal(result.parts.length, 2);
    assert.match(calls[0], /amount=300000/);
    assert.doesNotMatch(result.text, /Ảnh điểm danh/);
    const lines = Media.summaryLines(payload, { id: 'student', debts: payload.children[0].debts });
    assert.equal(lines.find(row => row.text === 'Tiền thừa kỳ trước đã chuyển sang').amount, '100.000đ');
    assert.equal(lines.find(row => row.text === 'Đã nộp trong kỳ').amount, '100.000đ');
    assert.ok((await fs.stat(result.parts[1].file)).size > 1000);
    const retry = await prepareNotification(payload, { startPart: 2, download: () => { throw Error('Confirmed image downloaded again'); } });
    assert.deepEqual(result.manifest, retry.manifest);
    await retry.cleanup();
  } finally { await result.cleanup(); }
});

test('next-month attendance report preserves actual statuses without tuition or QR', async () => {
  const payload = { ...fixture(), kind: 'attendance_report' };
  const pages = Media.attendancePages(payload, payload.children[0]);
  assert.match(pages[0].svg, /Vắng/);
  assert.match(pages[0].svg, /Học thử/);
  assert.match(pages[0].svg, /Học bù/);
  assert.doesNotMatch(pages[0].svg, /THANH TOÁN|QR/);
  const result = await prepareNotification(payload, { download: () => { throw Error('Report requested payment QR'); } });
  try { assert.equal(result.parts.length, 2); } finally { await result.cleanup(); }
});

test('monthly reports run on day 1 independently of tuition slots and lunar exclusions', async () => {
  let reports = 0;
  const scheduler = createScheduler({ clock: () => new Date('2026-12-01T00:00:00Z'), convert: day => day.endsWith('-01') ? 1 : 8,
    rpc: () => { throw Error('Tuition enumeration on excluded day'); },
    refreshMonthlyAttendance: async () => { reports++; } });
  await scheduler.tick();
  await scheduler.tick();
  assert.equal(reports, 1);
});

test('database scheduled basis agrees with timetable and preserves payments, credit and locks', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE ROLE anon;CREATE ROLE authenticated;CREATE ROLE service_role;
    CREATE TABLE classes(id uuid PRIMARY KEY,hidden boolean,tuition_type text,tuition_fee numeric);
    CREATE TABLE class_students(student_id uuid,class_id uuid,joined_at timestamptz,left_at timestamptz,
      is_trial boolean DEFAULT false,tuition_starts_on date);
    CREATE TABLE class_schedules(id int,class_id uuid,weekday int,session_no int,effective_from date);
    CREATE TABLE class_student_schedules(student_id uuid,class_id uuid,schedule_id int,effective_from date);
    CREATE TABLE parent_students(student_id uuid,parent_id uuid,revoked_at timestamptz);
    CREATE TABLE attendance(student_id uuid,class_id uuid,date date,status text,schedule_id int);
    CREATE TABLE supplementary_sessions(id uuid,parent_class_id uuid,status text,session_date date,fee_per_student numeric);
    CREATE TABLE supplementary_session_students(student_id uuid,session_id uuid,tuition_fee numeric);
    CREATE TABLE tuition_payments(student_id uuid,month date,amount_due numeric,amount_paid numeric,
      gross_amount numeric,discount_amount numeric,gross_components jsonb,locked_at timestamptz,
      note text,updated_at timestamptz,UNIQUE(student_id,month));
    CREATE TABLE tuition_discounts(student_id uuid,cancelled boolean,starts_month date,ends_month date,
      class_ids uuid[],percent numeric,created_at timestamptz);
  `);
  const migration = await fs.readFile('SQL scheduled tuition and monthly attendance.sql', 'utf8');
  const discounts = await fs.readFile('SQL defer tuition after trial.sql', 'utf8');
  await db.exec(discounts.slice(discounts.indexOf('CREATE OR REPLACE FUNCTION public.tuition_discount_totals'),
    discounts.indexOf('CREATE OR REPLACE FUNCTION public.save_tuition_discount_basis')));
  const calculation = migration.slice(migration.indexOf('CREATE OR REPLACE FUNCTION public.scheduled_tuition_components'),
    migration.indexOf('CREATE OR REPLACE FUNCTION public.tuition_notice_context'));
  await db.exec(calculation);
  await db.exec(await fs.readFile('SQL scheduled tuition presence gate.sql', 'utf8'));
  await db.exec("SET timezone='Asia/Ho_Chi_Minh'" );
  const student = '00000000-0000-0000-0000-000000000001';
  const cls = '00000000-0000-0000-0000-000000000002';
  await db.query("INSERT INTO classes VALUES($1,false,'per_session',100000)", [cls]);
  await db.query("INSERT INTO class_schedules VALUES(1,$1,6,1,'2020-01-01')", [cls]);
  await db.query("INSERT INTO class_students(student_id,class_id,joined_at) VALUES($1,$2,'2026-10-01')", [student, cls]);
  await db.query("INSERT INTO attendance VALUES($1,$2,'2026-10-03','absent',1),($1,$2,'2026-10-10','trial',1),($1,$2,'2026-10-12','makeup',null)", [student, cls]);
  assert.equal((await db.query("SELECT scheduled_tuition_components($1,'2026-10-01') c", [student])).rows[0].c[0].amount, 500000);
  await db.query("INSERT INTO attendance SELECT $1,$2,date,'absent',1 FROM unnest(ARRAY['2026-10-17','2026-10-24','2026-10-31']::date[]) date", [student, cls]);
  assert.equal((await db.query("SELECT scheduled_tuition_components($1,'2026-10-01') c", [student])).rows[0].c[0].amount, 0);
  await db.exec(`
    ALTER TABLE attendance ADD status_overridden boolean DEFAULT false;
    CREATE FUNCTION class_tuition_rate(uuid,date,uuid) RETURNS jsonb LANGUAGE sql AS $$
      SELECT jsonb_build_object('tuition_type',tuition_type,'tuition_fee',tuition_fee) FROM classes WHERE id=$1
    $$;
  `);
  await db.exec(await fs.readFile('SQL bill confirmed off-schedule attendance.sql', 'utf8'));
  await db.query("INSERT INTO attendance VALUES($1,$2,'2026-10-13','present',9,true),($1,$2,'2026-10-13','present',null,true),($1,$2,'2026-10-14','present',9,false)", [student, cls]);
  assert.equal((await db.query("SELECT scheduled_tuition_components($1,'2026-10-01') c", [student])).rows[0].c[0].amount, 100000);
  await db.query("UPDATE class_students SET joined_at=date_trunc('month',now()) WHERE student_id=$1", [student]);
  await db.query(`INSERT INTO tuition_payments(student_id,month,amount_due,amount_paid,note)
    VALUES($1,date_trunc('month',now()),1,123456,'manual credit')`, [student]);
  await db.exec("SELECT refresh_scheduled_tuition(NULL,date_trunc('month',now())::date)");
  if (new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Ho_Chi_Minh',year:'numeric',month:'2-digit'}).format(new Date()) < '2026-12') {
    assert.equal((await db.query("SELECT amount_due FROM tuition_payments")).rows[0].amount_due, '1');
    await db.exec(calculation.replace("date '2026-12-01'", "date '2000-01-01'"));
    await db.exec(await fs.readFile('SQL scheduled tuition presence gate.sql', 'utf8'));
    await db.exec(await fs.readFile('SQL bill confirmed off-schedule attendance.sql', 'utf8'));
    await db.exec("SELECT refresh_scheduled_tuition(NULL,date_trunc('month',now())::date)");
  }
  const payment = (await db.query("SELECT * FROM tuition_payments")).rows[0];
  assert.equal(payment.amount_paid, '123456');
  assert.equal(payment.note, 'manual credit');
  assert.ok(Number(payment.amount_due) > 1);
  await db.exec("UPDATE tuition_payments SET locked_at=now(),amount_due=42");
  await db.exec("SELECT refresh_scheduled_tuition(NULL,date_trunc('month',now())::date)");
  assert.equal((await db.query("SELECT amount_due FROM tuition_payments")).rows[0].amount_due, '42');
  await db.exec("UPDATE tuition_payments SET locked_at=NULL,amount_paid=0,amount_due=960000; UPDATE class_students SET left_at=date_trunc('month',now())-interval '1 day'");
  await db.exec("SELECT refresh_scheduled_tuition(NULL,date_trunc('month',now())::date)");
  assert.equal((await db.query("SELECT amount_due FROM tuition_payments")).rows[0].amount_due, '0');
});

test('monthly report queue is idempotent, link scoped, and uses existing two-sweep dispatch protocol', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const originalTest = await fs.readFile('tests/unified-tuition-notification-database.node.cjs', 'utf8');
  const U = n => '00000000-0000-0000-0000-' + String(n).padStart(12, '0');
  const fixtureBlocks = [...originalTest.matchAll(/await db.exec\(`([\s\S]*?)`\);/g)].slice(0, 2);
  for (const block of fixtureBlocks) {
    // Reuse the existing database fixture without running its test suite.
    await db.exec(Function('U', 'return `' + block[1] + '`')(U));
  }
  await db.exec(await fs.readFile('SQL unified tuition notifications.sql', 'utf8'));
  await db.exec(await fs.readFile('SQL monthly tuition statements and separate QR.sql', 'utf8'));
  await db.exec(`
    ALTER TABLE classes ADD PRIMARY KEY(id), ADD tuition_type text DEFAULT 'per_session', ADD tuition_fee numeric DEFAULT 100000;
    ALTER TABLE class_schedules ADD weekday int, ADD session_no int, ADD effective_from date;
    ALTER TABLE class_students ADD joined_at timestamptz, ADD left_at timestamptz, ADD is_trial boolean DEFAULT false, ADD tuition_starts_on date;
    ALTER TABLE class_student_schedules ADD class_id uuid, ADD schedule_id int, ADD effective_from date;
    ALTER TABLE attendance ADD status text, ADD status_overridden boolean, ADD schedule_id int;
    ALTER TABLE tuition_payments ADD gross_amount numeric, ADD discount_amount numeric,
      ADD gross_components jsonb, ADD updated_at timestamptz, ADD note text, ADD paid_at timestamptz,
      ADD UNIQUE(student_id,month);
    ALTER TABLE tuition_discounts ADD cancelled boolean, ADD starts_month date, ADD ends_month date,
      ADD class_ids uuid[], ADD percent numeric, ADD created_at timestamptz;
    ALTER TABLE supplementary_sessions ADD fee_per_student numeric;
    ALTER TABLE supplementary_session_students ADD tuition_fee numeric;
    CREATE FUNCTION automatic_tuition_candidates() RETURNS TABLE(parent_id uuid,phone text,children jsonb)
    LANGUAGE plpgsql AS $$BEGIN
      RETURN QUERY SELECT u.id,u.phone,automatic_tuition_snapshot(u.id,date_trunc('month',now())::date)
      FROM users u WHERE u.role='parent';
    END;$$;
    CREATE FUNCTION mindup_is_admin(uuid) RETURNS boolean LANGUAGE sql AS $$SELECT true$$;
    CREATE FUNCTION teacher_manages_student(uuid) RETURNS boolean LANGUAGE sql AS $$SELECT false$$;
    CREATE FUNCTION claim_tuition_notification_wakeup(p_allowed boolean,p_slot int) RETURNS jsonb LANGUAGE plpgsql AS $$
      DECLARE job jsonb;more_work boolean;
      BEGIN
        job:=claim_tuition_notification_v1(p_allowed,p_slot);
        SELECT EXISTS(SELECT 1 FROM tuition_notice_jobs j WHERE NOT j.paused AND j.status='queued') INTO more_work;
        RETURN jsonb_build_object('data',job,'retryAfterMs',CASE WHEN more_work THEN 10000 ELSE 3600000 END);
      END;
    $$;
    CREATE SCHEMA cron;
    CREATE TABLE cron.job(jobid int,jobname text);
    CREATE FUNCTION cron.unschedule(int) RETURNS boolean LANGUAGE sql AS $$SELECT true$$;
    CREATE FUNCTION cron.schedule(text,text,text) RETURNS int LANGUAGE sql AS $$SELECT 1$$;
    INSERT INTO classes(id,class_name,hidden) VALUES('${U(10)}','Vật lý',false);
    INSERT INTO class_students(student_id,class_id,joined_at) VALUES('${U(4)}','${U(10)}',date_trunc('month',now())-interval '1 month');
    INSERT INTO class_schedules VALUES(1,'${U(10)}',6,1,'2020-01-01');
    ALTER TABLE messages ADD message_key text,ADD context_student_id uuid,ADD created_at timestamptz;
    ALTER TABLE zalo_outbox ADD id uuid,ADD message_id uuid,ADD content text,ADD audience_user_id uuid,
      ADD automation_paused boolean,ADD error_message text,ADD created_at timestamptz,ADD updated_at timestamptz,
      ADD score_parts_done int,ADD score_parts_total int;
    ALTER TABLE automatic_tuition_reminders ADD id uuid,ADD due_date date,ADD message_id uuid,ADD payload jsonb,
      ADD next_part int,ADD created_at timestamptz,ADD updated_at timestamptz,ADD error_message text;
    ALTER TABLE zalo_tuition_deliveries ADD id uuid,ADD batch_id uuid,ADD student_id uuid,ADD message_id uuid,
      ADD dispatch_paused boolean,ADD qr_sent_at timestamptz,ADD sent_at timestamptz,ADD qr_url text,
      ADD content text,ADD created_at timestamptz,ADD error_message text;
    ALTER TABLE zalo_tuition_receipts ADD id uuid,ADD parent_id uuid,ADD student_id uuid,ADD message_id uuid,
      ADD error_message text,ADD created_at timestamptz,ADD updated_at timestamptz,ADD content text;
    CREATE TABLE message_campaign_recipients(outbox_id uuid,run_id uuid,parent_id uuid,student_ids uuid[],error_message text,content text);
    CREATE TABLE message_campaign_runs(id uuid,campaign_id uuid,created_at timestamptz);
    CREATE TABLE message_campaigns(id uuid,name text);
    CREATE TABLE evaluation_zalo_publications(evaluation_id uuid,parent_id uuid,outbox_id uuid,message_id uuid,
      delivery_error text,updated_at timestamptz,zalo_delivery_status text);
    CREATE TABLE session_student_evaluations(id uuid,class_session_id uuid,class_id uuid,student_id uuid);
    CREATE TABLE attendance_parent_publications(message_id uuid,class_id uuid,attendance_date date);
    CREATE TABLE class_sessions(id uuid,class_id uuid,session_date date);
    CREATE FUNCTION can_manage_zalo_send_batches() RETURNS boolean LANGUAGE sql AS $$SELECT true$$;
    CREATE FUNCTION can_manage_zalo_send_item(text,uuid,uuid) RETURNS boolean LANGUAGE sql AS $$SELECT true$$;
  `);
  const discounts = await fs.readFile('SQL defer tuition after trial.sql', 'utf8');
  await db.exec(discounts.slice(discounts.indexOf('CREATE OR REPLACE FUNCTION public.tuition_discount_totals'),
    discounts.indexOf('CREATE OR REPLACE FUNCTION public.save_tuition_discount_basis')));
  const batchSchema = await fs.readFile('SQL Zalo send batches.sql', 'utf8');
  await db.exec(batchSchema.slice(batchSchema.indexOf('CREATE OR REPLACE VIEW public.zalo_send_batch_items'),
    batchSchema.indexOf('REVOKE ALL ON public.zalo_send_batch_items')));
  const overview = await fs.readFile('SQL Zalo send overview.sql', 'utf8');
  await db.exec(overview.slice(overview.indexOf('CREATE OR REPLACE VIEW public.zalo_send_overview_items'),
    overview.indexOf('CREATE OR REPLACE FUNCTION public.get_zalo_send_overview')));
  const migration = await fs.readFile('SQL scheduled tuition and monthly attendance.sql', 'utf8');
  await db.exec(migration);
  await db.exec(migration);
  await db.query(`INSERT INTO tuition_payments(student_id,month,amount_due,amount_paid)
    VALUES($1,date_trunc('month',now())-interval '1 month',700000,800000)`, [U(4)]);
  const carry = (await db.query(`SELECT transfer_tuition_surplus($1,(date_trunc('month',now())-interval '1 month')::date,800000,500000) result`, [U(4)])).rows[0].result;
  assert.equal(Number(carry.credit_carried), 300000);
  assert.equal(Number(carry.amount_paid), 300000);
  await assert.rejects(db.query(`SELECT transfer_tuition_surplus($1,(date_trunc('month',now())-interval '1 month')::date,800000,500000)`, [U(4)]), /thay đổi/);
  await db.exec(`SELECT set_config('test.role','service_role',false);
    UPDATE monthly_attendance_control SET starts_month=date_trunc('month',now())::date;`);
  assert.equal((await db.query('SELECT enqueue_monthly_attendance() n')).rows[0].n, 0);
  assert.equal((await db.query('SELECT monthly_attendance_worker_tick() n')).rows[0].n, 1);
  assert.equal((await db.query('SELECT monthly_attendance_worker_tick() n')).rows[0].n, 0);
  const job = (await db.query('SELECT * FROM tuition_notice_jobs')).rows[0];
  assert.equal((await db.query('SELECT category FROM zalo_send_batch_items')).rows[0].category, 'attendance_report');
  const overviewRows = (await db.query('SELECT get_zalo_send_overview() rows')).rows[0].rows;
  assert.equal(overviewRows.find(row => row.category === 'attendance_report').total, 1);
  assert.equal(job.payload.kind, 'attendance_report');
  assert.equal(job.payload.children.length, 1);
  assert.equal(job.parent_id, U(2));
  assert.equal((await db.query('SELECT claim_tuition_notification(true) job')).rows[0].job, null);
  assert.equal((await db.query('SELECT claim_tuition_notification_wakeup(true,5) result')).rows[0].result.retryAfterMs, 3600000);
  await db.exec("UPDATE mindup_zalo_dispatch_control SET next_automatic_scan_at='-infinity'");
  const localHour = Number((await db.query("SELECT extract(hour FROM now() AT TIME ZONE 'Asia/Ho_Chi_Minh') h")).rows[0].h);
  const claimed = (await db.query('SELECT claim_tuition_notification_protocol_v3(true,5) result')).rows[0].result.data;
  if (localHour >= 6) {
    assert.equal(claimed.id, job.id);
    assert.equal(claimed.scan_attempts, 1);
    await db.query("SELECT prepare_tuition_notification($1,$2,$3,'Report')", [job.id, claimed.token, JSON.stringify(['text', 'image'])]);
    await db.exec(`UPDATE parent_students SET revoked_at=now() WHERE parent_id='${U(2)}' AND student_id='${U(4)}'`);
    assert.equal((await db.query('SELECT begin_tuition_notification_part($1,$2,0,true) ok', [job.id, claimed.token])).rows[0].ok, false);
    assert.equal((await db.query('SELECT status FROM tuition_notice_jobs')).rows[0].status, 'cancelled');
  } else {
    assert.equal(claimed, null);
  }
});
