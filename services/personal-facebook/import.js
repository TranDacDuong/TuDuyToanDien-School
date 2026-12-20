"use strict";
const fs=require('node:fs');
const path=require('node:path');
const {createStore}=require('./store');
const studio=path.join(process.env.LOCALAPPDATA,'MindUp','FacebookStudio');
const root=path.join(studio,'local-editorial');
const cfg=JSON.parse(fs.readFileSync(path.join(studio,'remote-config.json'),'utf8'));
const token=fs.readFileSync(path.join(studio,'data','bridge-token.txt'),'utf8').trim();
async function rpc(fields){const res=await fetch(cfg.url+'/rest/v1/rpc/personal_fb_local_export',{method:'POST',headers:{apikey:cfg.key,Authorization:'Bearer '+cfg.key,'Content-Type':'application/json'},body:JSON.stringify({p_token:token,...fields}),signal:AbortSignal.timeout(30000)});const data=await res.json();if(!res.ok)throw Error(data.message);return data;}
(async()=>{
  const data=await rpc({});
  console.log('Cloud records',Object.fromEntries(Object.entries(data).map(([k,v])=>[k,v.length])));
  const store=createStore(root);
  if(store.all('posts').length||store.all('plans').length)throw Error('Kho không còn trống; tránh nhập đè.');
  if(data.attachments.length)throw Error('Cần tải tài liệu kế hoạch từ Storage trước khi chuyển.');
  const oldState=JSON.parse(fs.readFileSync(path.join(studio,'data','studio.json'),'utf8'));
  const stamp=new Date().toISOString().replace(/[:.]/g,'-');
  const backup=path.join(root,'migration-'+stamp+'.json');fs.writeFileSync(backup,JSON.stringify({data,oldState}));
  for(const p of data.posts){
    const media=await rpc({p_post:p.id});
    for(const kind of ['image','pdf'])if(media[kind]){
      const match=media[kind].match(/^data:[^;]+;base64,(.+)$/s);if(!match)throw Error('Định dạng tệp không hợp lệ');
      const bytes=Buffer.from(match[1],'base64');const name=p.id+(kind==='pdf'?'.pdf':'.jpg');fs.writeFileSync(path.join(store.files,name),bytes);p[kind+'_file']=name;
    }
  }
  for(const item of oldState.items)if(!data.posts.some(p=>p.id===item.id))data.posts.push({id:item.id,kind:item.type,title:item.title,category:item.category,content:item.content,image_note:item.image,source_text:item.source,target_url:item.target,scheduled_at:item.scheduled,status:item.status,created_at:item.created,updated_at:item.updated,published_url:item.resultUrl,material_source:item.materialSource});
  for(const p of data.posts){for(const [kind,names] of [['image',[p.id+'.jpg',p.id+'-worksheet.jpg']],['pdf',[p.id+'.pdf']]]){if(p[kind+'_file'])continue;const name=names.find(n=>fs.existsSync(path.join(studio,'data',n)));if(name){fs.copyFileSync(path.join(studio,'data',name),path.join(store.files,name));p[kind+'_file']=name;}}}
  store.migrate(data);
  for(const key of ['types','slots','plans','posts'])if(data[key].some(p=>!store.get(key,p.id)))throw Error('Thiếu bản ghi '+key);
  console.log('Local records',Object.fromEntries(['types','slots','plans','posts','attachments'].map(k=>[k,store.all(k).length])),'Files',fs.readdirSync(store.files).length);
  console.log('Integrity',store.db.prepare('PRAGMA integrity_check').get().integrity_check);
})().catch(e=>{console.error(e.message);process.exitCode=1;});
