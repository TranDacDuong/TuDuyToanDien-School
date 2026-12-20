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
  const calls=[];const engine=createJobs(store,root,{invoke:async({schema,prompt})=>{
    if(schema.properties.question){calls.push('write');assert.ok(prompt.includes('Nhầm dấu'));return draft;}
    if(schema.properties.solutions){calls.push('solve');assert.ok(!prompt.includes('PRIVATE_ANSWER'));return {solutions:[{index:1,answer:'3',solution:'Lời giải độc lập',valid:true,issue:''}],scope_valid:true,scope_issues:''};}
    calls.push('review');return {passed:true,score:98,feedback:'OK',issues:[],missing_facts:[],duplicate:false,source_checks:[]};
  },renderOutput:async(job,dir)=>{fs.mkdirSync(dir,{recursive:true});const file=path.join(dir,'image.test');fs.writeFileSync(file,'image');return {image:file};}});
  const job=engine.enqueue({plan_id:plan.id});for(let i=0;i<200&&store.get('jobs',job.id).status!=='done';i++)await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(store.get('jobs',job.id).status,'done');assert.deepEqual(calls,['write','solve','review']);const post=store.get('posts',job.id);assert.equal(post.answer,'PRIVATE_ANSWER');assert.equal(post.solution,'PRIVATE_SOLUTION');assert.ok(!post.content.includes('PRIVATE_ANSWER'));await new Promise(resolve=>setImmediate(resolve));store.db.close();
});
