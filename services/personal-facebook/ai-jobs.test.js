"use strict";
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createStore}=require('./store');
const {createJobs}=require('./ai-jobs');

test('AI material is solved independently, revised, reviewed and saved as draft',async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'mindup-editorial-test-'));
  const store=createStore(root);store.seed();
  const draft={title:'Test',content:'Caption test',scope_note:'Scope',sources:[],questions:[1,2,3].map(i=>({question_text:`Question ${i}`,difficulty:i,answer:`Answer ${i}`,answer_text:`Solution ${i}`}))};
  const calls=[];let reviews=0;
  const engine=createJobs(store,root,{
    invoke:async({schema,prompt})=>{
      if(schema.properties.questions){calls.push('write');return draft;}
      if(schema.properties.solutions){calls.push('solve');assert.ok(!prompt.includes('answer_text'));return {solutions:[1,2,3].map(i=>({index:i,answer:`Answer ${i}`,solution:`Solution ${i}`,valid:true,issue:''})),scope_valid:true,scope_issues:'All questions fit the scope.'};}
      calls.push('review');reviews++;return {passed:reviews>1,score:reviews>1?98:70,feedback:'Test feedback',issues:reviews>1?[]:['Revise'],missing_facts:[],duplicate:false,source_checks:[]};
    },
    renderOutput:async(job,dir)=>{fs.mkdirSync(dir,{recursive:true});const result={};for(const kind of ['pdf','docx','image']){const filename=path.join(dir,kind+'.test');fs.writeFileSync(filename,'test bytes');result[kind]=filename;}return result;}
  });
  const job=engine.enqueue({grade:'9',topic:'Test scope',count:3,duration:15});
  for(let i=0;i<200&&store.get('jobs',job.id).status!=='done';i++)await new Promise(resolve=>setTimeout(resolve,10));
  const saved=store.get('jobs',job.id);assert.equal(saved.status,'done',saved.error);assert.deepEqual(calls,['write','solve','review','write','solve','review']);
  const post=store.get('posts',job.id);assert.equal(post.status,'draft');assert.equal(post.review_rounds,6);assert.equal(post.material_source.questions.length,3);
  for(const kind of ['pdf','docx','image'])assert.equal(fs.readFileSync(path.join(store.files,post[kind+'_file']),'utf8'),'test bytes');
  await new Promise(resolve=>setImmediate(resolve));
  store.db.close();
});

test('question workflow checks the Tuesday material and keeps answer private',async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'mindup-question-test-'));const store=createStore(root);store.seed();
  const week=store.ensureWeek('2026-12-21');store.saveScope({id:'2026-12-21',topic:'Căn thức',grade:'9'});
  const tue=week.items.find(p=>p.plan_date==='2026-12-22'),wed=week.items.find(p=>p.plan_date==='2026-12-23');
  store.put('posts',{id:'test-material',plan_id:tue.id,status:'draft',material_source:{questions:[{question_text:'Tham khảo'}]}});
  const plan=store.savePlan({id:wed.id,updated_at:wed.updated_at,editorial_details:{question:'Câu hỏi kiểm thử',misconception:'Nhầm dấu'}});
  const draft={title:'Test question',content:'Caption không có đáp án',author:'',quote:'',sources:[],image_title:'Câu hỏi',image_lines:[],image_note:'',missing_facts:[],question:'Tính căn của số 9',answer:'PRIVATE_ANSWER',solution:'PRIVATE_SOLUTION',teaching_point:'Kiểm thử dấu'};
  let imageAttempts=0;const calls=[];const engine=createJobs(store,root,{generateImage:async({question,workDir,feedback})=>{assert.equal(question,draft.question);if(++imageAttempts===2)assert.match(feedback,/Sai ký hiệu/);fs.mkdirSync(workDir,{recursive:true});const file=path.join(workDir,'image.png');fs.writeFileSync(file,'AI-image');return file;},invoke:async({schema,prompt,images})=>{
    if(schema.properties.image_ok){calls.push('image-review');assert.equal(images.length,1);return imageAttempts===1?{image_ok:false,visible_text:'Sai',issues:['Sai ký hiệu']}:{image_ok:true,visible_text:draft.question,issues:[]};}
    if(schema.properties.question){calls.push('write');assert.ok(prompt.includes('Nhầm dấu'));return draft;}
    if(schema.properties.solutions){calls.push('solve');assert.ok(!prompt.includes('PRIVATE_ANSWER'));return {solutions:[{index:1,answer:'3',solution:'Lời giải độc lập',valid:true,issue:''}],scope_valid:true,scope_issues:''};}
    calls.push('review');return {passed:true,score:98,feedback:'OK',issues:[],missing_facts:[],duplicate:false,source_checks:[]};
  },renderOutput:async()=>{throw Error('Sai lầm thường gặp không được dựng ảnh bằng mã');}});
  const job=engine.enqueue({plan_id:plan.id});for(let i=0;i<200&&store.get('jobs',job.id).status!=='done';i++)await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(store.get('jobs',job.id).status,'done');assert.deepEqual(calls,['write','solve','review','image-review','image-review']);const post=store.get('posts',job.id);assert.equal(post.image_review.image_ok,true);assert.equal(imageAttempts,2);assert.equal(fs.readFileSync(path.join(store.files,post.image_file),'utf8'),'AI-image');assert.equal(post.answer,'PRIVATE_ANSWER');assert.equal(post.solution,'PRIVATE_SOLUTION');assert.ok(!post.content.includes('PRIVATE_ANSWER'));await new Promise(resolve=>setImmediate(resolve));store.db.close();
});

test('natural material requests determine format, scope and length without fixed numbers',async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'mindup-natural-material-'));const store=createStore(root);store.seed();
  const week=store.ensureWeek('2026-12-21');store.saveScope({id:week.scope.id,topic:'Căn thức',grade:'9'});
  const plan=week.items.find(p=>store.get('types',p.type_id).slug==='material');
  const saved=store.saveWeekly({id:week.scope.id,previous_topic:'Căn thức',previous_grade:'9',topic:'Căn thức',grade:'9',plans:[{id:plan.id,updated_at:plan.updated_at,publish_time:plan.publish_time,selected:true,instruction:'Tài liệu học tập có đầy đủ lý thuyết, ví dụ và bài tập tự luyện',material_spec:{mode:'natural'}}]}).plans[0];
  store.attach(saved.id,'tham-khao.txt','text/plain',Buffer.from('Tài liệu tham khảo kiểm thử'));
  let format='study';const calls=[];const source={title:'Mẫu đề kiểm thử',url:'https://example.com/practice',claim:'Cấu trúc đề'};
  const engine=createJobs(store,root,{invoke:async({schema,prompt})=>{
    if(schema.properties.theory){calls.push('write');assert.match(prompt,/Ưu tiên yêu cầu tự nhiên/);assert.doesNotMatch(prompt,/Tạo đúng số câu trong spec.count/);
      if(format==='study'){assert.match(prompt,/tham-khao.txt/);return {title:'Tài liệu căn thức',content:'Caption tài liệu căn thức',scope_note:'Phạm vi căn thức',grade:'9',topic:'Căn thức',format,duration:0,sources:[],missing_facts:[],theory:[{title:'Lý thuyết',text:'Kiến thức trọng tâm'}],examples:[{question_text:'Ví dụ 1',difficulty:1,answer:'A',answer_text:'Lời giải'}],questions:[1,2,3,4].map(i=>({section:'Dạng '+i,question_text:'Tự luyện '+i,difficulty:i,answer:'A',answer_text:'Lời giải'}))};}
      assert.match(prompt,/Đề luyện tập chương 1 Toán 12/);return {title:'Đề luyện tập chương 1',content:'Caption đề luyện tập khác',scope_note:'Bộ sách xác định',grade:'12',topic:'Ứng dụng đạo hàm',format,duration:90,sources:[source],missing_facts:[],theory:[],examples:[],questions:[1,2,3].map(i=>({section:'Phần I',question_text:'Đề luyện tập '+i,difficulty:i,answer:'B',answer_text:'Lời giải'}))};}
    if(schema.properties.solutions){calls.push('solve');const count=format==='study'?5:3;assert.match(prompt,format==='study'?/Ví dụ 1/:/Ứng dụng đạo hàm/);return {solutions:Array.from({length:count},(_,i)=>({index:i+1,answer:'Đáp án',solution:'Giải độc lập',valid:true,issue:''})),scope_valid:true,scope_issues:''};}
    calls.push('review');return {passed:true,score:98,feedback:'OK',issues:[],missing_facts:[],duplicate:false,source_checks:format==='study'?[]:[{url:source.url,verified:true,reason:'Đã đối chiếu'}]};
  },renderOutput:async(job,dir)=>{assert.equal(job.spec.grade,format==='study'?'9':'12');assert.equal(job.spec.count,format==='study'?4:3);assert.equal(job.spec.duration,format==='study'?0:90);fs.mkdirSync(dir,{recursive:true});const output={};for(const kind of ['pdf','docx','image']){const file=path.join(dir,kind+'.test');fs.writeFileSync(file,'test');output[kind]=file;}return output;}});
  async function done(id){for(let i=0;i<200;i++){const job=store.get('jobs',id);if(job.status==='done')return store.get('posts',id);if(['error','needs_review'].includes(job.status))throw Error(job.error);await new Promise(r=>setTimeout(r,10));}throw Error('Timed out');}
  const study=await done(engine.enqueue({plan_id:saved.id}).id);assert.equal(study.material_source.theory.length,1);assert.equal(study.material_source.examples.length,1);
  format='practice';const exam=await done(engine.enqueue({mode:'natural',grade:'9',topic:'Căn thức',instruction:'Đề luyện tập chương 1 Toán 12'}).id);assert.equal(exam.material_source.grade,'12');assert.equal(exam.material_source.topic,'Ứng dụng đạo hàm');assert.deepEqual(calls,['write','solve','review','write','solve','review']);await new Promise(r=>setImmediate(r));store.db.close();
});
