"use strict";
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createStore,today,monday}=require('./store');
const {createJobs}=require('./ai-jobs');
const {fields}=require('../../personal-facebook-workflows');

const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const review={passed:true,score:98,feedback:'OK',issues:[],missing_facts:[],duplicate:false,source_checks:[]};
const photo=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aLsoAAAAASUVORK5CYII=','base64');
function fixture(){const root=fs.mkdtempSync(path.join(os.tmpdir(),'mindup-qa7-'));const store=createStore(root);store.seed();return {root,store};}
function type(store,slug){return store.all('types').find(t=>t.slug===slug);}
function newPlan(store,slug,details={},date='2026-12-21'){return store.savePlan({type_id:type(store,slug).id,plan_date:date,publish_time:'20:30',topic:'QA '+slug,instruction:'Test only',reference_links:'',status:'planned',editorial_details:details});}
function fakeDraft(slug){if(slug==='method')return {title:'Tự kiểm tra kiến thức',method_name:'Tự kiểm tra',explanation:'Tự kiểm tra là cách chủ động nhớ lại kiến thức đã học trước khi mở sách để kiểm tra đáp án.',application:'Sau buổi Toán, em đóng vở và tự viết ba công thức cần nhớ, sau đó mở vở đối chiếu và sửa từng lỗi.',benefit:'Cách này giúp học sinh nhận ra phần kiến thức còn chưa chắc và có căn cứ để lựa chọn nội dung cần ôn lại.',sources:[{title:'Test source',url:'https://example.com/article',claim:'Claim'}],missing_facts:[]};if(slug==='curiosity')return {title:'Chiếc chảo parabol',application_name:'Chảo parabol',hook:'Em có từng tự hỏi vì sao chảo thu tín hiệu lại có hình cong đặc biệt như vậy không?',explanation:'Các tia song song với trục phản xạ trên mặt parabol và hướng về tiêu điểm, giúp tập trung tín hiệu vào bộ thu.',connection:'Tính chất này nối hình dạng đồ thị parabol với một thiết bị thực tế mà học sinh có thể quan sát.',image_prompt:'Minh họa mặt cắt parabol với các tia phản xạ hướng về tiêu điểm',sources:[{title:'Test source',url:'https://example.com/article',claim:'Claim'}],missing_facts:[]};return {title:'Test '+slug,content:'Unique caption for '+slug,author:'',quote:slug==='quote'?'Một câu nguyên bản kiểm thử':'',sources:slug==='curiosity'?[{title:'Test source',url:'https://example.com/article',claim:'Claim'}]:[],image_title:'Test '+slug,image_lines:slug==='recap'?['Nhánh 1','Nhánh 2','Nhánh 3']:['Text'],image_note:'',missing_facts:[]};}
function fakeMaterial(){return {title:'Test material',content:'Unique caption for material',scope_note:'Scope',sources:[],questions:[1,2,3].map(i=>({question_text:'Material question '+i,difficulty:i,answer:'Answer '+i,answer_text:'Solution '+i}))};}
function fakeSolve(n){return {solutions:Array.from({length:n},(_,i)=>({index:i+1,answer:'Answer',solution:'Solution',valid:true,issue:''})),scope_valid:true,scope_issues:''};}
async function fakeRender(job,dir){fs.mkdirSync(dir,{recursive:true});const output={};for(const kind of job.material?['pdf','docx','image']:['image']){const file=path.join(dir,kind+'.test');fs.writeFileSync(file,'test bytes');output[kind]=file;}return output;}
async function fakeImage({workDir}){fs.mkdirSync(workDir,{recursive:true});const file=path.join(workDir,'generated.png');fs.writeFileSync(file,photo);return file;}
async function wait(store,id,status='done'){for(let i=0;i<400;i++){const j=store.get('jobs',id);if(j.status===status)return j;if(['done','error','needs_review','cancelled'].includes(j.status))throw Error(`${j.status}: ${j.error||''}`);await sleep(5);}throw Error('Job timeout');}
async function close(store){await new Promise(resolve=>setImmediate(resolve));store.db.close();}

test('all eleven article types have a complete input, generation, review and draft flow',async()=>{
  const {root,store}=fixture();const week=store.ensureWeek('2026-12-21');store.saveScope({id:week.scope.id,topic:'Căn thức',grade:'9'});
  let slug='material';const calls=[];
  const engine=createJobs(store,root,{generateImage:async args=>{if(slug==='curiosity'){assert.equal(args.illustration.subject,'Chảo parabol');assert.ok(args.illustration.image_prompt.includes('tiêu điểm'));}else{assert.equal(args.heading,slug==='challenge'?'Bạn có giải được không?':'Em có mắc lỗi này không?');assert.equal(args.question,'Question '+slug);}return fakeImage(args);},invoke:async({schema,prompt})=>{if(schema.properties.image_ok){if(slug==='curiosity'){assert.ok(prompt.includes('Chảo parabol'));return {image_ok:true,visible_text:'',issues:[]};}assert.ok(prompt.includes(slug==='challenge'?'Bạn có giải được không?':'Em có mắc lỗi này không?'));return {image_ok:true,visible_text:'Question '+slug,issues:[]};}if(schema.properties.questions){calls.push('write');return fakeMaterial();}if(schema.properties.question){calls.push('write');return {...fakeDraft(slug),question:'Question '+slug,answer:'Private '+slug,solution:'Solution '+slug,teaching_point:'Point'};}if(schema.properties.solutions){calls.push('solve');assert.ok(!prompt.includes('Private '));return fakeSolve(slug==='material'?3:1);}if(schema.properties.passed){calls.push('review');return {...review,source_checks:fakeDraft(slug).sources.map(s=>({url:s.url,verified:true,reason:'Verified test source'}))};}calls.push('write');return fakeDraft(slug);},renderOutput:fakeRender});
  for(const s of ['material','quote','mistake','challenge','method','curiosity','recap','achievement','enrollment','class_story','mindup']){
    slug=s;assert.ok(fields[s].length);let plan=week.items.find(p=>p.type_id===type(store,s).id);
    if(!plan)plan=newPlan(store,s,{facts:'Confirmed test facts',consent:true,media:s==='enrollment'?'poster':'photo'});
    if(s==='material')plan=store.savePlan({id:plan.id,updated_at:plan.updated_at,material_spec:{grade:'9',count:3,duration:15}});
    if(['achievement','class_story','mindup'].includes(s)){store.attach(plan.id,'photo.png','image/png',photo);store.attach(plan.id,'photo2.png','image/png',photo);}
    const job=engine.enqueue({plan_id:plan.id});await wait(store,job.id);const post=store.get('posts',job.id);assert.equal(post.status,'draft',s);assert.equal(post.review_score,98,s);if(s==='method'){assert.equal(post.image_file,undefined);assert.ok(post.content.includes(fakeDraft(s).explanation));assert.ok(post.content.includes(fakeDraft(s).application));assert.ok(post.content.includes(fakeDraft(s).benefit));}else assert.ok(post.image_file,s);
    if(['mistake','challenge'].includes(s)){assert.equal(post.answer,'Private '+s);assert.ok(!post.content.includes(post.answer));assert.equal(post.image_review.image_ok,true);assert.ok(post.image_file.endsWith('.png'));}
    if(['method','curiosity'].includes(s))assert.ok(post.content.endsWith('https://example.com/article'));
    if(s==='curiosity'){assert.ok(post.content.includes(fakeDraft(s).connection));assert.ok(post.content.includes('Ảnh minh họa AI.'));assert.equal(post.image_review.image_ok,true);assert.ok(post.image_file.endsWith('.png'));}
    if(['achievement','class_story','mindup'].includes(s))assert.equal(post.image_files.length,2);
    if(s==='material')assert.ok(post.pdf_file&&post.docx_file);
  }
  assert.equal(store.all('posts').length,11);assert.equal(calls.filter(c=>c==='solve').length,3);await close(store);
});

test('missing consent, missing photo and cancelled plans cannot start a job',async()=>{
  const {root,store}=fixture(),engine=createJobs(store,root,{invoke:async()=>{throw Error('Must not invoke');}});
  const p=newPlan(store,'achievement',{facts:'Test',consent:false});assert.throws(()=>engine.enqueue({plan_id:p.id}),/ảnh thật/);store.attach(p.id,'photo.png','image/png',photo);assert.throws(()=>engine.enqueue({plan_id:p.id}),/được phép công khai/);
  const q=newPlan(store,'quote');store.savePlan({id:q.id,updated_at:q.updated_at,status:'cancelled'});assert.throws(()=>engine.enqueue({plan_id:q.id}),/đã hủy/);assert.equal(store.all('jobs').length,0);await close(store);
});

test('edited AI post has stale review, must be reapproved and cannot use a stale version',async()=>{
  const {store}=fixture();const p=store.savePost({title:'Draft',content:'Initial',status:'draft'});store.put('posts',{...p,review_score:98,review_rounds:2});
  const approved=store.savePost({id:p.id,updated_at:p.updated_at,status:'approved'});assert.throws(()=>store.savePost({id:p.id,updated_at:approved.updated_at,title:'Changed title',status:'approved'}),/lưu nháp/);
  const edited=store.savePost({id:p.id,updated_at:approved.updated_at,content:'Edited',status:'draft'});assert.equal(edited.review_stale,true);assert.throws(()=>store.savePost({id:p.id,updated_at:approved.updated_at,status:'approved'}),/đã thay đổi/);
  const approvedAgain=store.savePost({id:p.id,updated_at:edited.updated_at,status:'approved'});assert.equal(approvedAgain.status,'approved');assert.throws(()=>store.savePost({id:p.id,updated_at:approvedAgain.updated_at,status:'published',published_url:'https://facebook.com/'}),/link bài viết/);await close(store);
});

test('plan edit revokes old approval, file retries are idempotent, and cancellation keeps old draft from publishing',async()=>{
  const {store}=fixture(),p=newPlan(store,'quote');const post=store.savePost({title:'Draft',content:'Caption',status:'draft'});store.put('posts',{...post,plan_id:p.id,status:'approved'});
  const updated=store.savePlan({id:p.id,updated_at:p.updated_at,instruction:'New request'});let old=store.get('posts',post.id);assert.equal(old.plan_stale,true);assert.equal(old.status,'draft');assert.throws(()=>store.savePost({id:old.id,updated_at:old.updated_at,status:'approved'}),/Yêu cầu trong lịch đã thay đổi/);
  const a=store.attach(p.id,'test.txt','text/plain',Buffer.from('test'));const retry=store.attach(p.id,'test.txt','text/plain',Buffer.from('test'));assert.equal(a.id,retry.id);assert.equal(store.all('attachments').length,1);store.removeAttachment(a.id);assert.ok(!fs.existsSync(path.join(store.files,a.id)));
  store.savePlan({id:p.id,updated_at:updated.updated_at,status:'cancelled'});assert.equal(store.get('posts',post.id).status,'cancelled');await close(store);
});

test('network failure retries and malformed AI output enters the correction loop',async()=>{
  const {root,store}=fixture();let attempts=0;const p=newPlan(store,'quote',{mode:'original'});
  const engine=createJobs(store,root,{invoke:async({schema})=>{if(schema.properties.passed)return review;attempts++;if(attempts===1)throw Error('Simulated network lost');if(attempts===2)return {...fakeDraft('quote'),quote:''};return fakeDraft('quote');},renderOutput:fakeRender});
  const job=engine.enqueue({plan_id:p.id});await wait(store,job.id,'error');assert.match(store.get('jobs',job.id).error,/network lost/);engine.action({id:job.id,action:'retry'});const done=await wait(store,job.id);assert.equal(done.cycle,2);assert.equal(attempts,3);await close(store);
});

test('new request supersedes in-flight old version without producing two posts',async()=>{
  const {root,store}=fixture(),p=newPlan(store,'quote',{mode:'original'});let release,started;const first=new Promise(resolve=>{release=resolve;});const began=new Promise(resolve=>{started=resolve;});let calls=0;
  const engine=createJobs(store,root,{invoke:async({schema})=>{if(schema.properties.passed)return review;if(++calls===1){started();await first;}return fakeDraft('quote');},renderOutput:fakeRender});
  const old=engine.enqueue({plan_id:p.id});await began;store.savePlan({id:p.id,updated_at:p.updated_at,instruction:'Updated request'});const newer=engine.enqueue({plan_id:p.id});assert.notEqual(old.id,newer.id);assert.equal(store.get('jobs',old.id).status,'cancelled');release();await wait(store,newer.id);assert.equal(store.all('posts').length,1);assert.equal(store.get('jobs',old.id).status,'cancelled');await close(store);
});

test('same math question is detected in history and rejected even with a different caption',async()=>{
  const {root,store}=fixture(),week=store.ensureWeek('2026-12-21');store.saveScope({id:week.scope.id,topic:'Căn thức',grade:'9'});const tue=week.items.find(p=>p.type_id===type(store,'material').id),wed=week.items.find(p=>p.type_id===type(store,'mistake').id);
  store.put('posts',{id:'existing',plan_id:tue.id,status:'draft',content:'Other caption',material_source:{questions:[{question_text:'Tính $x+1$'}]}});
  const draft={...fakeDraft('mistake'),question:'Tính $x+1$',answer:'Private',solution:'Solution',teaching_point:'Point'};
  const engine=createJobs(store,root,{invoke:async({schema})=>schema.properties.solutions?fakeSolve(1):schema.properties.passed?review:draft,renderOutput:fakeRender});
  const job=engine.enqueue({plan_id:wed.id});await wait(store,job.id,'needs_review');assert.equal(store.all('posts').length,1);assert.equal(store.get('jobs',job.id).cycle,3);await close(store);
});

test('persisted in-progress job recovers after restart; scheduler queues at most once',async()=>{
  const {root,store}=fixture(),p=newPlan(store,'quote',{mode:'original'},today());const engine=createJobs(store,root,{invoke:async()=>{throw Error('Not running yet');}});
  const queued=engine.enqueue({plan_id:p.id,provider:'web'});store.put('jobs',{...queued,provider:'codex',status:'running'});await close(store);
  const restored=createStore(root),next=createJobs(restored,root,{invoke:async({schema})=>schema.properties.passed?review:fakeDraft('quote'),renderOutput:fakeRender});assert.equal(restored.get('jobs',queued.id).status,'queued');void next.pump();await wait(restored,queued.id);
  restored.put('plans',{...restored.get('plans',p.id),slot_id:'test-slot'});next.setConfig({enabled:true,hour:'00:00',start_date:today()});next.schedule();next.schedule();assert.equal(restored.all('jobs').length,1);await close(restored);
});

test('a high review score cannot approve a draft with an unverified source',async()=>{
  const {root,store}=fixture(),p=newPlan(store,'method');let checks=0;
  const engine=createJobs(store,root,{invoke:async({schema})=>{if(!schema.properties.passed)return {...fakeDraft('method'),missing_facts:['Cần kiểm tra trực tiếp nguồn']};checks++;return {...review,source_checks:[{url:'https://example.com/article',verified:checks>1,reason:checks>1?'Verified':'Unavailable'}]};},renderOutput:fakeRender});
  const job=engine.enqueue({plan_id:p.id});const completed=await wait(store,job.id);assert.equal(completed.cycle,2);assert.equal(store.get('posts',job.id).source_checks[0].verified,true);await close(store);
});

test('curiosity captions reject raw LaTeX before review and approval',async()=>{
  const {root,store}=fixture(),p=newPlan(store,'curiosity');
  store.ensureWeek(monday(p.plan_date));store.saveScope({id:monday(p.plan_date),topic:'Đồng dạng',grade:'9'});
  const raw=store.savePost({title:'Old curiosity',category:'Kiến thức thú vị',content:'Công thức $\\frac{1}{x}$',status:'draft'});
  assert.throws(()=>store.savePost({id:raw.id,updated_at:raw.updated_at,status:'approved'}),/LaTeX/);
  let writes=0,reviews=0;
  const engine=createJobs(store,root,{generateImage:fakeImage,invoke:async({schema,prompt})=>{
    if(schema.properties.image_ok)return {image_ok:true,visible_text:'',issues:[]};
    if(schema.properties.passed){reviews++;return {...review,source_checks:[{url:'https://example.com/article',verified:true,reason:'Verified'}]};}
    const draft=fakeDraft('curiosity');assert.match(prompt,/Facebook không hiển thị LaTeX/);
    if(++writes===1)return {...draft,explanation:draft.explanation+' Công thức $\\frac{1}{x}$.'};
    assert.match(prompt,/Caption Facebook chứa mã LaTeX/);return {...draft,explanation:draft.explanation+' Ký hiệu 1/x dễ đọc.'};
  },renderOutput:fakeRender});
  const job=await wait(store,engine.enqueue({plan_id:p.id}).id),post=store.get('posts',job.id);
  assert.equal(writes,2);assert.equal(reviews,1);assert.match(post.content,/1\/x/);assert.doesNotMatch(post.content,/\$|\\frac/);await close(store);
});

test('weekly editing waits for confirmation, queues material before dependent articles and skips unchanged jobs',async()=>{
  const {root,store}=fixture(),week=store.ensureWeek(monday(today())),calls=[];
  const engine=createJobs(store,root,{generateImage:fakeImage,invoke:async({schema,prompt})=>{
    if(schema.properties.image_ok)return {image_ok:true,visible_text:'Weekly unique question',issues:[]};
    if(schema.properties.questions){calls.push('material');return fakeMaterial();}
    if(schema.properties.question){calls.push('mistake');assert.match(prompt,/Material question 1/);return {...fakeDraft('mistake'),question:'Weekly unique question',answer:'Private answer',solution:'Solution',teaching_point:'Point'};}
    if(schema.properties.solutions)return fakeSolve(prompt.includes('Material question')?3:1);
    if(schema.properties.passed)return review;
    throw Error('Unexpected AI invocation');
  },renderOutput:fakeRender});
  engine.setConfig({enabled:true,hour:'00:00',start_date:today()});engine.schedule();await sleep(10);assert.equal(calls.length,0);
  function request(){const current=store.ensureWeek(week.scope.id);return {id:current.scope.id,previous_topic:current.scope.topic,previous_grade:current.scope.grade,grade:'9',topic:'Căn thức',plans:current.items.map(p=>{const slug=store.get('types',p.type_id).slug;return {id:p.id,updated_at:p.updated_at,selected:['material','mistake'].includes(slug),publish_time:p.publish_time,instruction:'Test weekly',editorial_details:{},material_spec:slug==='material'?{count:3,duration:15}:undefined};})};}
  const invalid=request();invalid.plans[invalid.plans.length-1].updated_at='invalid';assert.throws(()=>store.saveWeekly(invalid),/đã thay đổi/);assert.equal(store.get('weeks',week.scope.id).topic,week.scope.topic);assert.equal(store.all('plans').filter(p=>p.weekly_pending).length,0);
  store.saveWeekly(request());assert.equal(calls.length,0);assert.equal(store.all('plans').filter(p=>p.weekly_pending).length,2);void engine.pump();
  for(let i=0;i<400&&store.all('jobs').filter(j=>j.status==='done').length<2;i++)await sleep(5);
  assert.deepEqual(calls,['material','mistake']);assert.equal(store.all('jobs').filter(j=>j.status==='done').length,2);assert.equal(store.all('jobs').find(j=>j.material).details.focus,'topic');
  store.saveWeekly(request());void engine.pump();await sleep(20);assert.equal(store.all('jobs').length,2);assert.equal(store.all('plans').filter(p=>p.weekly_pending).length,0);
  const changed=request(),mistake=changed.plans.find(p=>store.get('types',store.get('plans',p.id).type_id).slug==='mistake');mistake.instruction='Chỉ thay yêu cầu bài thứ Tư';store.saveWeekly(changed);void engine.pump();
  for(let i=0;i<400&&store.all('jobs').length<3;i++)await sleep(5);
  const latest=store.all('jobs').filter(j=>j.plan_id===mistake.id).sort((a,b)=>b.created_at.localeCompare(a.created_at))[0];await wait(store,latest.id);assert.equal(store.all('jobs').filter(j=>j.material).length,1);assert.deepEqual(calls,['material','mistake','mistake']);await close(store);
});
