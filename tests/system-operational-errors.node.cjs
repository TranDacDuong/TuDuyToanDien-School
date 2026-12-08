const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { createRequire } = require('node:module');
const path = require('node:path');
const { PGlite } = createRequire(path.resolve('services/zalo-bot/package.json'))('@electric-sql/pglite');

test('operational errors are admin-only and a blocked tuition command is recorded once', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const parent = '10000000-0000-0000-0000-000000000001';
  const student = '10000000-0000-0000-0000-000000000002';
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE SQL AS $$
      SELECT nullif(current_setting('test.uid',true),'')::uuid $$;
    CREATE FUNCTION auth.role() RETURNS text LANGUAGE SQL AS $$ SELECT current_setting('role') $$;
    CREATE FUNCTION public.is_admin_actor() RETURNS boolean LANGUAGE SQL AS $$
      SELECT auth.uid()='10000000-0000-0000-0000-000000000003' $$;
    CREATE TABLE public.users (id uuid PRIMARY KEY, full_name text, phone text);
    CREATE TABLE public.parent_students (parent_id uuid, student_id uuid, revoked_at timestamptz);
    CREATE TABLE public.zalo_verified_links (zalo_uid text, audience_user_id uuid, enabled boolean);
    CREATE TABLE public.zalo_send_batch_items (id int, updated_at timestamptz, category text, parent_id uuid, status text, error_message text);
    CREATE TABLE public.print_requests (id int, created_at timestamptz, filename text, print_detail text, status text);
    CREATE FUNCTION public.queue_tuition_notice_zalo_command(text,date,text) RETURNS jsonb LANGUAGE SQL AS $$
      SELECT jsonb_build_object('queued',0,'reason','Không có học phí còn thiếu đủ điều kiện gửi.') $$;
    CREATE FUNCTION public.tuition_debt_snapshot(uuid,date) RETURNS jsonb LANGUAGE SQL AS $$ SELECT '[{}]'::jsonb $$;
    INSERT INTO public.users VALUES ('${parent}','Phụ huynh thử nghiệm',NULL),('${student}','Học sinh thử nghiệm','');
    INSERT INTO public.parent_students VALUES ('${parent}','${student}',NULL);
    INSERT INTO public.zalo_verified_links VALUES ('123','${parent}',true);
    INSERT INTO public.zalo_send_batch_items VALUES (1,now(),'tuition','${parent}','uncertain','Chưa xác nhận');
    INSERT INTO public.print_requests VALUES (1,now(),'test.pdf',NULL,'review');`);
  await db.exec(readFileSync('SQL system operational errors.sql', 'utf8'));
  await db.exec('SET ROLE service_role');
  const command = "SELECT queue_tuition_notice_zalo_command('123','2026-12-01','456') AS result";
  for (let i = 0; i < 2; i++) {
    const { rows: [{ result }] } = await db.query(command);
    assert.equal(result.queued, 0);
    assert.match(result.reason, /số điện thoại thanh toán thiếu hoặc sai định dạng/);
  }
  await db.exec(`RESET ROLE; SET ROLE authenticated; SET test.uid='${parent}'`);
  await assert.rejects(db.query('SELECT * FROM list_system_operational_errors()'), /Admin required/);
  await assert.rejects(db.query(command), /permission denied/);
  await assert.rejects(db.query('SELECT * FROM system_command_failures'), /permission denied/);
  await db.exec("SET test.uid='10000000-0000-0000-0000-000000000003'");
  const { rows } = await db.query('SELECT * FROM list_system_operational_errors()');
  assert.deepEqual(rows.map(row => row.source).sort(), ['command', 'print', 'zalo']);
  assert.equal((await db.query("SELECT * FROM list_system_operational_errors('command',1)")).rows.length, 0);
  assert.equal((await db.query("SELECT detail FROM list_system_operational_errors('zalo')")).rows[0].detail, 'Chưa xác nhận');
});
