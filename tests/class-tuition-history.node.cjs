const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {PGlite}=require('../services/zalo-bot/node_modules/@electric-sql/pglite');
const Calculation=require('../tuition-calculation');

test('class detail shows the historical rate for the selected month', () => {
 const source = fs.readFileSync('class_manage.js', 'utf8');
 const shell = source.slice(source.indexOf('  function renderShell(){'), source.indexOf('  window.cvSwitchTab'));
 assert.match(source, /makeup_fee,tuition_history,sessions_per_week/);
 const body = {};
 const cls = {
  tuition_fee: 100000, tuition_type: 'per_session',
  tuition_history: [
   { effective_from: '2026-07-01', tuition_fee: 120000, tuition_type: 'per_session' },
   { effective_from: '2026-10-01', tuition_fee: 100000, tuition_type: 'per_session' }
  ]
 };
 const render = new Function('window', 'document', '_cachedClass', '_currentMonth', `
  const _role = 'admin', _classId = 'class';
  const _currentYear = 2026;
  const todayStr = () => '2026-12-10';
  const getSchedulesForMonth = () => [];
  const getMinRoomCapacity = () => 0;
  const renderScheduleSummary = () => '';
  const formatTuition = (fee, type) => fee + '/' + type;
  ${shell}
  renderShell();
 `);
 const window = { TuitionCalculation: Calculation };
 const document = { getElementById: () => body };
 render(window, document, cls, 7);
 assert.match(body.innerHTML, /120000\/per_session/);
 render(window, document, cls, 9);
 assert.match(body.innerHTML, /100000\/per_session/);
 render(window, document, { ...cls, tuition_history: [] }, 7);
 assert.match(body.innerHTML, /100000\/per_session/);
});

test('class editor selects historical month and submits the rate separately from metadata',async()=>{
 const {chromium}=require('@playwright/test');
 const browser=await chromium.launch({headless:true,channel:'msedge'});
 try {
  const page=await browser.newPage({viewport:{width:1100,height:900}});
  await page.route('**/*',route=>route.abort());
  const html=fs.readFileSync('class.html','utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'');
  await page.setContent(html);
  await page.evaluate(()=>{
   const history=[
    {effective_from:'0001-01-01',tuition_type:'per_session',tuition_fee:100000,makeup_fee:0},
    {effective_from:'2026-12-01',tuition_type:'per_session',tuition_fee:200000,makeup_fee:null},
   ];
   window.calls=[];
   window.alert=()=>{};
   window.confirm=()=>true;
   window.sb={from(table){
    const rows=table==='grades'?[{id:'g',name:'9'}]:table==='subjects'?[{id:'subject',name:'Math'}]:[];
    const q={select:()=>q,eq:()=>q,in:()=>q,order:()=>q,
     single:async()=>({data:{id:'c',class_name:'Math 9',grade_id:'g',subject_id:'subject',tuition_history:history,sessions_per_week:1}}),
     then:resolve=>Promise.resolve({data:rows}).then(resolve)};
    return q;
   },rpc:async(name,args)=>{calls.push({name,args});return {error:{message:'Synthetic stop before metadata update'}};}};
  });
  await page.addScriptTag({path:'tuition-discounts.js'});
  await page.addScriptTag({path:'tuition-calculation.js'});
  await page.addScriptTag({path:'class_create.js'});
  await page.evaluate(()=>window.fillEditClass('c'));
  await page.locator('#tuitionEffectiveMonth').fill('2026-08');
  await page.locator('#tuitionEffectiveMonth').dispatchEvent('change');
  assert.equal(await page.locator('#tuition_fee').inputValue(),'100000');
  assert.equal(await page.locator('#makeup_fee').inputValue(),'0');
  await page.locator('#tuition_fee').fill('120000');
  await page.locator('#tuitionRateReason').fill('Mức áp dụng từ tháng 8');
  await page.evaluate(()=>document.getElementById('classForm').onsubmit({preventDefault(){}}));
  const calls=await page.evaluate(()=>window.calls);
  assert.equal(calls.length,1);
  assert.equal(calls[0].name,'save_class_tuition_rate');
  assert.equal(calls[0].args.p_month,'2026-08-01');
  assert.equal(calls[0].args.p_fee,120000);
  assert.equal(calls[0].args.p_makeup,0);
  assert.equal(calls[0].args.p_expected_history.length,2);
  await page.screenshot({path:require('node:path').join(require('node:os').tmpdir(),'mindup-rate-editor.png'),fullPage:false});
 } finally {await browser.close();}
});

test('month rates preserve old months and paid snapshots while exposing an adjustment preview',()=>{
 const rates=[
  {effective_from:'0001-01-01',tuition_type:'per_session',tuition_fee:100,makeup_fee:50},
  {effective_from:'2026-08-01',tuition_type:'per_session',tuition_fee:120,makeup_fee:60},
  {effective_from:'2026-12-01',tuition_type:'per_month',tuition_fee:1000,makeup_fee:80},
 ];
 const cls={id:'c',class_name:'Math',tuition_fee:1000,tuition_type:'per_month',tuition_history:rates,
  class_schedules:[{id:1,session_no:1,weekday:1,start_time:'18:00',end_time:'19:00',effective_from:'2026-01-01'}]};
 assert.equal(Calculation.classRateForMonth(cls,'2026-07').tuition_fee,100);
 assert.equal(Calculation.classRateForMonth(cls,'2026-08').makeup_fee,60);
 assert.equal(Calculation.classRateForMonth(cls,'2026-11').tuition_type,'per_session');
 const input={ym:'2026-08',classes:[cls],classStudents:[{class_id:'c',student_id:'s',joined_at:'2026-01-01'}],attData:[]};
 const newRow=Calculation.buildRowsForMonth(input)[0];
 assert.equal(newRow.amount,600);
 const payment={month:'2026-08-01',amount_paid:500,tuition_rate_snapshots:{c:[rates[0]]}};
 const unlocked=Calculation.buildRowsForMonth({...input,payments:{s:payment}})[0];
 assert.equal(unlocked.amount,600);
 assert.equal(unlocked.rateProposal,undefined);
 const oldRow=Calculation.buildRowsForMonth({...input,payments:{s:{...payment,locked_at:'2026-08-31'}}})[0];
 assert.equal(oldRow.amount,500);
 assert.equal(oldRow.rateProposal.amount,600);
 assert.equal(payment.amount_paid,500);
 assert.equal(Calculation.buildRowsForMonth({...input,ym:'2026-12'})[0].amount,1000);
 assert.equal(Calculation.buildRowsForMonth({...input,billingMode:'scheduled'})[0].amount,600);
});

test('rate changes are versioned, audited, concurrent-safe and preserve collected payments',async()=>{
 const db=new PGlite();
 const cls='00000000-0000-0000-0000-000000000001', student='00000000-0000-0000-0000-000000000002';
 try {
  await db.exec(`
   CREATE ROLE anon; CREATE ROLE authenticated;
   CREATE SCHEMA auth;
   CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$SELECT '00000000-0000-0000-0000-000000000099'::uuid$$;
   CREATE FUNCTION mindup_is_admin(uuid) RETURNS boolean LANGUAGE sql AS $$SELECT current_setting('test.admin',true)='yes'$$;
   CREATE FUNCTION has_app_permission(text) RETURNS boolean LANGUAGE sql AS $$SELECT false$$;
   CREATE TABLE classes(id uuid PRIMARY KEY,tuition_type text,tuition_fee numeric,makeup_fee numeric);
   CREATE TABLE tuition_payments(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),student_id uuid,month date,amount_paid numeric DEFAULT 0,
     amount_due numeric DEFAULT 0,locked_at timestamptz,locked_by uuid,locked_snapshot jsonb,gross_amount numeric,
     discount_amount numeric,gross_components jsonb,updated_at timestamptz,UNIQUE(student_id,month));
   CREATE TABLE class_students(class_id uuid,student_id uuid,joined_at timestamptz,left_at timestamptz);
   INSERT INTO classes VALUES('${cls}','per_session',100,50);
   INSERT INTO class_students VALUES('${cls}','${student}','2026-01-01',null);
   INSERT INTO tuition_payments(student_id,month,amount_paid,amount_due) VALUES
     ('${student}','2026-07-01',500,500),('${student}','2026-08-01',500,500),
     ('${student}','2026-09-01',0,500),('${student}','2026-12-01',0,800);
  `);
  await db.exec(`
   ALTER TABLE classes ADD COLUMN hidden boolean DEFAULT false;
   ALTER TABLE class_students ADD COLUMN is_trial boolean DEFAULT false;
   ALTER TABLE class_students ADD COLUMN tuition_starts_on date;
   CREATE TABLE class_schedules(id int,class_id uuid,weekday int,session_no int,effective_from date);
   CREATE TABLE class_student_schedules(class_id uuid,student_id uuid,schedule_id int,effective_from date);
   CREATE TABLE attendance(student_id uuid,class_id uuid,date date,status text);
   CREATE TABLE supplementary_sessions(id uuid,parent_class_id uuid,status text,session_date date,fee_per_student numeric);
   CREATE TABLE supplementary_session_students(session_id uuid,student_id uuid,tuition_fee numeric);
   INSERT INTO class_schedules VALUES(1,'${cls}',1,1,'2026-01-01');
  `);
  const scheduled=fs.readFileSync('SQL scheduled tuition and monthly attendance.sql','utf8');
  await db.exec(scheduled.slice(scheduled.indexOf('CREATE OR REPLACE FUNCTION public.scheduled_tuition_components'),
    scheduled.indexOf('CREATE OR REPLACE FUNCTION public.refresh_scheduled_tuition')));
  const sql=fs.readFileSync('SQL class tuition rate history.sql','utf8');
  await db.exec(sql);await db.exec(sql);
  const history=async()=>(await db.query('SELECT tuition_history FROM classes WHERE id=$1',[cls])).rows[0].tuition_history;
  const save=async(month,fee,expected)=>db.query('SELECT save_class_tuition_rate($1,$2,$3,$4,$5,$6,$7)',[cls,month,'per_session',fee,null,expected,'Adjust rate']);
  const baseline=await history();
  await assert.rejects(()=>save('2026-08-01',120,baseline),/permission/);
  await db.exec("SELECT set_config('test.admin','yes',false)");
  await assert.rejects(()=>db.query('UPDATE classes SET tuition_fee=200 WHERE id=$1',[cls]),/chọn tháng/);
  await save('2026-12-01',200,baseline);
  await save('2026-08-01',120,await history());
  await assert.rejects(()=>save('2026-08-01',130,baseline),/máy khác/);
  const rate=async month=>(await db.query('SELECT class_tuition_rate($1,$2,null) AS rate',[cls,month])).rows[0].rate;
  assert.equal((await rate('2026-07-01')).tuition_fee,100);
  assert.equal((await rate('2026-08-01')).tuition_fee,120);
  assert.equal((await rate('2026-12-01')).tuition_fee,200);
  const scheduledAugust=(await db.query("SELECT scheduled_tuition_components($1,'2026-08-01') AS components",[student])).rows[0].components;
  assert.equal(scheduledAugust[0].amount,500);
  const payments=(await db.query('SELECT * FROM tuition_payments ORDER BY month')).rows;
  assert.deepEqual(payments.map(p=>Number(p.amount_paid)),[500,500,0,0]);
  assert.deepEqual(payments[0].tuition_rate_snapshots,{});
  assert.equal(payments[1].tuition_rate_snapshots[cls][0].tuition_fee,100);
  assert.equal(payments[2].tuition_rate_refresh_needed,true);
  assert.equal(payments[3].tuition_rate_refresh_needed,true);
  assert.equal((await db.query('SELECT class_tuition_rate($1,$2,$3) AS rate',[cls,'2026-08-01',student])).rows[0].rate.tuition_fee,100);
  const rows=[{class_id:cls,history:await history(),amount:600,gross_amount:600,percent:0,present:5,absent:0,makeup:0}];
  const args=[student,'2026-08-01',payments[1].tuition_rate_snapshots,500,500,rows];
  await db.query('SELECT confirm_tuition_rate_adjustment($1,$2,$3,$4,$5,$6)',args);
  await assert.rejects(()=>db.query('SELECT confirm_tuition_rate_adjustment($1,$2,$3,$4,$5,$6)',args),/Tải lại/);
  const adjusted=(await db.query("SELECT * FROM tuition_payments WHERE month='2026-08-01'")).rows[0];
  assert.equal(Number(adjusted.amount_due),600);
  assert.equal(Number(adjusted.amount_paid),500);
  assert.deepEqual(adjusted.tuition_rate_snapshots,{});
  assert.equal(Number((await db.query('SELECT count(*) FROM class_tuition_rate_changes')).rows[0].count),3);
  await db.exec(`
   CREATE FUNCTION save_tuition_discount_basis(date,jsonb) RETURNS void LANGUAGE plpgsql AS $$
   BEGIN
     UPDATE tuition_payments SET tuition_rate_refresh_needed=false
       WHERE (tuition_payments.amount_due, tuition_payments.gross_amount) IS DISTINCT FROM (0::numeric,0::numeric);
   END;$$;
  `);
  await db.query("UPDATE tuition_payments SET tuition_rate_snapshots=$1 WHERE month='2026-08-01'",[JSON.stringify(payments[1].tuition_rate_snapshots)]);
  await db.query("UPDATE tuition_payments SET tuition_rate_snapshots=$1 WHERE month='2026-07-01'",[JSON.stringify(payments[1].tuition_rate_snapshots)]);
  await db.exec(fs.readFileSync('SQL sync unclosed tuition rates.sql','utf8'));
  assert.equal((await db.query("SELECT class_tuition_rate($1,'2026-08-01',$2) r",[cls,student])).rows[0].r.tuition_fee,100);
  const reopened=(await db.query("SELECT * FROM tuition_payments WHERE month='2026-07-01'")).rows[0];
  assert.deepEqual(reopened.tuition_rate_snapshots,{});
  assert.equal(reopened.tuition_rate_refresh_needed,true);
  assert.equal(Number(reopened.amount_paid),500);
 } finally {await db.close();}
});
