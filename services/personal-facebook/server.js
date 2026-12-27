"use strict";
const http=require('node:http');
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {createStore,today,monday}=require('./store');
const {createJobs}=require('./ai-jobs');
const postdesk=require('./postdesk').controller();
const {createRemote}=require('./remote');
const root=process.env.PERSONAL_FB_DATA||path.join(process.env.LOCALAPPDATA,'MindUp','FacebookStudio','local-editorial');
const studio=path.dirname(root);
const store=createStore(root);store.seed();
const jobs=createJobs(store,root);
const repo=path.resolve(__dirname,'../..');
const port=17390, origin=`http://127.0.0.1:${port}`, token=crypto.randomBytes(32).toString('hex');
const remote=createRemote({studio,origin,token});
async function rpc(name,fields={}){
  const cfg=JSON.parse(fs.readFileSync(path.join(studio,'remote-config.json'),'utf8'));
  const bridge=fs.readFileSync(path.join(studio,'data','bridge-token.txt'),'utf8').trim();
  const res=await fetch(cfg.url+'/rest/v1/rpc/'+name,{method:'POST',headers:{apikey:cfg.key,Authorization:'Bearer '+cfg.key,'Content-Type':'application/json'},body:JSON.stringify({p_token:bridge,...fields}),signal:AbortSignal.timeout(15000)});
  const data=await res.json();if(!res.ok)throw Error(data.message||'Không đọc được dữ liệu MindUp');return data;
}
async function body(req,max=1024*1024){const chunks=[];let size=0;for await(const c of req){size+=c.length;if(size>max)throw Error('Dữ liệu quá lớn');chunks.push(c);}return Buffer.concat(chunks);}
function send(res,status,data,type='application/json; charset=utf-8'){res.writeHead(status,{'Content-Type':type,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','Referrer-Policy':'no-referrer'});res.end(type.startsWith('application/json')?JSON.stringify(data):data);}
function html(){return fs.readFileSync(path.join(repo,'personal-facebook.html'),'utf8').replace(/<script[^>]*><\/script>/g,'').replace('</head>',`<meta name="local-token" content="${token}"><script src="/personal-facebook-workflows.js" defer></script><script src="/personal-facebook-planner.js" defer></script><script src="/local-ui.js" defer></script><script src="/jobs-ui.js" defer></script><script src="/personal-facebook-postdesk.js" defer></script></head>`);}
let lessonCache=[],cachedAt=0;
async function lessons(){if(Date.now()-cachedAt>60000){lessonCache=await rpc('personal_facebook_recent_math_lessons',{p_days:30,p_limit:150});cachedAt=Date.now();}return lessonCache;}
const server=http.createServer(async(req,res)=>{
  if(req.headers.host!==`127.0.0.1:${port}`||req.headers.origin&&req.headers.origin!==origin)return send(res,403,{error:'Nguồn truy cập không hợp lệ'});
  try{
    const u=new URL(req.url,origin);
    if(req.method==='GET'&&u.pathname==='/health')return send(res,200,{app:'MindUp Facebook Local',storage:'SQLite',remote:remote.status()});
    if(req.method==='GET'&&u.pathname==='/')return send(res,200,html(),'text/html; charset=utf-8');
    if(req.method==='GET'&&['/personal-facebook-postdesk.js','/personal-facebook-workflows.js','/personal-facebook-planner.js','/local-ui.js','/jobs-ui.js'].includes(u.pathname))return send(res,200,fs.readFileSync(u.pathname.startsWith('/personal-facebook-')?path.join(repo,u.pathname.slice(1)):path.join(__dirname,u.pathname.slice(1))),'text/javascript; charset=utf-8');
    if(req.headers['x-local-token']!==token)return send(res,403,{error:'Phiên không hợp lệ, hãy tải lại trang'});
    if(u.pathname==='/api/postdesk'){
      if(req.method==='GET')return send(res,200,postdesk.read());
      if(req.method==='POST')return send(res,200,postdesk.submit(JSON.parse((await body(req,16384)).toString())));
    }
    if(req.method==='GET'&&u.pathname==='/api/ping')return send(res,200,{ok:true,storage:'SQLite',remote:remote.status().status});
    if(req.method==='GET'&&u.pathname==='/api/week'){
      const day=u.searchParams.get('week');let recent=[],warning='';try{recent=await lessons();}catch(e){warning=e.message;}
      const week=store.ensureWeek(day,recent),list=jobs.list();return send(res,200,{...week,items:week.items.map(p=>{const job=list.find(j=>j.plan_id===p.id);return {...p,ai_status:job?.status,post_id:job?.post_id,post_status:job?.post_status,plan_stale:job?.plan_stale,ai_error:job?.error};}),warning});
    }
    if(req.method==='GET'&&u.pathname==='/api/history'){
      const posts=store.all('posts'),filter=u.searchParams.get('status');if(!filter)return send(res,200,posts);
      if(!['draft','approved','published','cancelled','all'].includes(filter))throw Error('Trạng thái không hợp lệ');
      const focus=u.searchParams.get('post_id'),list=posts.filter(p=>filter==='all'||p.status===filter).sort((a,b)=>Number(b.id===focus)-Number(a.id===focus)||String(b.created_at).localeCompare(String(a.created_at))),limit=Math.min(100,Math.max(1,Number(u.searchParams.get('limit'))||20)),offset=Math.max(0,Math.floor(Number(u.searchParams.get('offset'))||0));
      return send(res,200,{posts:list.slice(offset,offset+limit).map(({material_source,...p})=>p),total:list.length,total_all:posts.length});
    }
    if(req.method==='GET'&&u.pathname==='/api/jobs')return send(res,200,{jobs:jobs.list(),weeklyWaiting:store.all('plans').filter(p=>p.weekly_pending||p.weekly_error).map(p=>({date:p.plan_date,type:store.get('types',p.type_id)?.name,error:p.weekly_error,pending:p.weekly_pending})),settings:jobs.config(),warnings:jobs.warnings()});
    if(req.method==='GET'&&u.pathname==='/api/lessons')return send(res,200,await lessons());
    if(req.method==='GET'&&u.pathname==='/api/web-prompt')return send(res,200,jobs.webPrompt(u.searchParams.get('id')));
    if(req.method==='GET'&&u.pathname==='/api/context')return send(res,200,store.history(store.get('plans',u.searchParams.get('id'))));
    if(req.method==='GET'&&u.pathname==='/api/file'){
      const a=store.get('attachments',u.searchParams.get('id'));if(!a)throw Error('Không tìm thấy tài liệu');return send(res,200,fs.readFileSync(path.join(store.files,a.id)),'application/octet-stream');
    }
    if(req.method==='GET'&&u.pathname==='/api/post-file'){
      const p=store.get('posts',u.searchParams.get('id')),kind=u.searchParams.get('kind');if(!p||!['image','pdf','docx'].includes(kind)||!p[kind+'_file'])throw Error('Không có tệp');const index=Number(u.searchParams.get('index')||0),file=kind==='image'&&p.image_files?p.image_files[index]:p[kind+'_file'];if(!file)throw Error('Không có tệp');return send(res,200,fs.readFileSync(path.join(store.files,file)),'application/octet-stream');
    }
    if(req.method!=='POST')return send(res,404,{error:'Không tìm thấy'});
    if(u.pathname==='/api/upload')return send(res,200,store.attach(u.searchParams.get('plan'),u.searchParams.get('name'),req.headers['content-type'],await body(req,20*1024*1024)));
    const input=JSON.parse((await body(req)).toString());
    if(u.pathname==='/api/plan')return send(res,200,store.savePlan(input));
    if(u.pathname==='/api/type')return send(res,200,store.saveType(input));
    if(u.pathname==='/api/slots')return send(res,200,store.saveSlots(input));
    if(u.pathname==='/api/scope')return send(res,200,store.saveScope(input));
    if(u.pathname==='/api/weekly-plan'){const result=store.saveWeekly(input);void jobs.pump();return send(res,200,result);}
    if(u.pathname==='/api/post')return send(res,200,store.savePost(input));
    if(u.pathname==='/api/drive-export'){
      const p=store.get('posts',input.id);if(!p||!['approved','published'].includes(p.status)||!p.pdf_file)throw Error('Cần duyệt tài liệu PDF trước khi xuất lên Drive.');
      const drive=process.env.PERSONAL_FB_DRIVE||'G:/My Drive';if(!fs.existsSync(drive))throw Error('Google Drive trên laptop chưa kết nối.');
      const folder=path.join(drive,'MindUp - Tài liệu Facebook');fs.mkdirSync(folder,{recursive:true});
      const stem=p.title.replace(/[<>:"/\\|?*\x00-\x1F]/g,'-').trim().slice(0,100).replace(/[. ]+$/g,'')||'MindUp';const filename=stem+' - '+p.id.slice(0,8)+'.pdf',dest=path.join(folder,filename),source=path.join(store.files,p.pdf_file);
      const bytes=fs.readFileSync(source);if(fs.existsSync(dest)){if(!fs.readFileSync(dest).equals(bytes))throw Error('Đã có tệp cùng tên nhưng nội dung khác.');}else fs.writeFileSync(dest,bytes,{flag:'wx'});
      store.put('posts',{...p,drive_file:filename,updated_at:new Date().toISOString()});return send(res,200,{filename,folder});
    }
    if(u.pathname==='/api/drive-link'){
      const p=store.get('posts',input.id);if(!p||!['approved','published'].includes(p.status)||!p.drive_file)throw Error('Chưa xuất tài liệu đã duyệt.');
      const link=new URL(input.url);if(link.protocol!=='https:'||link.hostname!=='drive.google.com'||!/^\/(file\/d\/[^/]+|open)$/.test(link.pathname.replace(/\/view\/?$/,'')) )throw Error('Cần liên kết tệp Google Drive.');
      store.put('posts',{...p,drive_url:link.href,updated_at:new Date().toISOString()});return send(res,200,{url:link.href});
    }
    if(u.pathname==='/api/job')return send(res,200,jobs.enqueue(input));
    if(u.pathname==='/api/job-action')return send(res,200,jobs.action(input));
    if(u.pathname==='/api/job-web-result')return send(res,200,await jobs.webResult(input));
    if(u.pathname==='/api/ai-settings')return send(res,200,jobs.setConfig(input));
    if(u.pathname==='/api/remove-file'){store.removeAttachment(input.id);return send(res,200,{ok:true});}
    return send(res,404,{error:'Không tìm thấy'});
  }catch(e){return send(res,400,{error:e.message});}
});
async function refreshCurrentWeek(){
  try{store.ensureWeek(monday(today()),await lessons());}
  catch(error){console.error('Không cập nhật được chuyên đề tuần: '+error.message);}
}
server.listen(port,'127.0.0.1',()=>{
  console.log('MindUp Facebook Local '+origin);
  void refreshCurrentWeek();
  setInterval(refreshCurrentWeek,60*60*1000).unref();
  void jobs.pump();jobs.schedule();setInterval(jobs.schedule,60000).unref();
  void remote.connect();setInterval(remote.connect,60000).unref();
});
