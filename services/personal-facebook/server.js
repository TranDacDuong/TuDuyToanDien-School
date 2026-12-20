"use strict";
const http=require('node:http');
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {createStore,today,monday}=require('./store');
const {createJobs}=require('./ai-jobs');
const root=process.env.PERSONAL_FB_DATA||path.join(process.env.LOCALAPPDATA,'MindUp','FacebookStudio','local-editorial');
const studio=path.dirname(root);
const store=createStore(root);store.seed();
const jobs=createJobs(store,root);
const repo=path.resolve(__dirname,'../..');
const port=17390, origin=`http://127.0.0.1:${port}`, token=crypto.randomBytes(32).toString('hex');
async function rpc(name,fields={}){
  const cfg=JSON.parse(fs.readFileSync(path.join(studio,'remote-config.json'),'utf8'));
  const bridge=fs.readFileSync(path.join(studio,'data','bridge-token.txt'),'utf8').trim();
  const res=await fetch(cfg.url+'/rest/v1/rpc/'+name,{method:'POST',headers:{apikey:cfg.key,Authorization:'Bearer '+cfg.key,'Content-Type':'application/json'},body:JSON.stringify({p_token:bridge,...fields}),signal:AbortSignal.timeout(15000)});
  const data=await res.json();if(!res.ok)throw Error(data.message||'Không đọc được dữ liệu MindUp');return data;
}
async function body(req,max=1024*1024){const chunks=[];let size=0;for await(const c of req){size+=c.length;if(size>max)throw Error('Dữ liệu quá lớn');chunks.push(c);}return Buffer.concat(chunks);}
function send(res,status,data,type='application/json; charset=utf-8'){res.writeHead(status,{'Content-Type':type,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','Referrer-Policy':'no-referrer'});res.end(type.startsWith('application/json')?JSON.stringify(data):data);}
function html(){let content=fs.readFileSync(path.join(repo,'personal-facebook.html'),'utf8');content=content.replace(/<script[^>]*><\/script>/g,'').replace('</head>',`<meta name="local-token" content="${token}"><script src="/personal-facebook-planner.js" defer></script><script src="/local-ui.js" defer></script><script src="/jobs-ui.js" defer></script></head>`);
  content=content.replace('Codex soạn nội dung trên laptop trung tâm. Bạn có thể xem, chỉnh sửa và duyệt từ điện thoại hoặc bất kỳ thiết bị đã đăng nhập MindUp. Sau khi duyệt, mở Facebook để đăng hoặc trả lời và xác nhận bằng liên kết.','Lịch, yêu cầu, lịch sử và tệp được lưu trên laptop trung tâm.');
  const start=content.indexOf('<section id="draftWorkspace"'),end=content.indexOf('</main>');
  return content.slice(0,start)+'<section class="card" id="draftWorkspace" hidden><h2>Lịch sử bài viết trên laptop</h2><p id="historyStatus"></p><div id="localHistory"></div></section>'+fs.readFileSync(path.join(__dirname,'jobs.html'),'utf8')+'</section>'+content.slice(end);
}
let lessonCache=[],cachedAt=0;
async function lessons(){if(Date.now()-cachedAt>60000){lessonCache=await rpc('personal_facebook_recent_math_lessons',{p_days:30,p_limit:150});cachedAt=Date.now();}return lessonCache;}
const server=http.createServer(async(req,res)=>{
  if(req.headers.host!==`127.0.0.1:${port}`||req.headers.origin&&req.headers.origin!==origin)return send(res,403,{error:'Nguồn truy cập không hợp lệ'});
  try{
    const u=new URL(req.url,origin);
    if(req.method==='GET'&&u.pathname==='/health')return send(res,200,{app:'MindUp Facebook Local',storage:'SQLite'});
    if(req.method==='GET'&&u.pathname==='/')return send(res,200,html(),'text/html; charset=utf-8');
    if(req.method==='GET'&&['/personal-facebook-planner.js','/local-ui.js','/jobs-ui.js'].includes(u.pathname))return send(res,200,fs.readFileSync(u.pathname.includes('planner')?path.join(repo,'personal-facebook-planner.js'):path.join(__dirname,u.pathname.slice(1))),'text/javascript; charset=utf-8');
    if(req.headers['x-local-token']!==token)return send(res,403,{error:'Phiên không hợp lệ, hãy tải lại trang'});
    if(req.method==='GET'&&u.pathname==='/api/week'){
      const day=u.searchParams.get('week');let recent=[],warning='';try{recent=await lessons();}catch(e){warning=e.message;}
      return send(res,200,{...store.ensureWeek(day,recent),warning});
    }
    if(req.method==='GET'&&u.pathname==='/api/history')return send(res,200,store.all('posts'));
    if(req.method==='GET'&&u.pathname==='/api/jobs')return send(res,200,{jobs:jobs.list(),settings:jobs.config(),warnings:jobs.warnings()});
    if(req.method==='GET'&&u.pathname==='/api/lessons')return send(res,200,await lessons());
    if(req.method==='GET'&&u.pathname==='/api/web-prompt')return send(res,200,jobs.webPrompt(u.searchParams.get('id')));
    if(req.method==='GET'&&u.pathname==='/api/context')return send(res,200,store.history(store.get('plans',u.searchParams.get('id'))));
    if(req.method==='GET'&&u.pathname==='/api/file'){
      const a=store.get('attachments',u.searchParams.get('id'));if(!a)throw Error('Không tìm thấy tài liệu');return send(res,200,fs.readFileSync(path.join(store.files,a.id)),'application/octet-stream');
    }
    if(req.method==='GET'&&u.pathname==='/api/post-file'){
      const p=store.get('posts',u.searchParams.get('id')),kind=u.searchParams.get('kind');if(!p||!['image','pdf','docx'].includes(kind)||!p[kind+'_file'])throw Error('Không có tệp');return send(res,200,fs.readFileSync(path.join(store.files,p[kind+'_file'])),'application/octet-stream');
    }
    if(req.method!=='POST')return send(res,404,{error:'Không tìm thấy'});
    if(u.pathname==='/api/upload')return send(res,200,store.attach(u.searchParams.get('plan'),u.searchParams.get('name'),req.headers['content-type'],await body(req,20*1024*1024)));
    const input=JSON.parse((await body(req)).toString());
    if(u.pathname==='/api/plan')return send(res,200,store.savePlan(input));
    if(u.pathname==='/api/type')return send(res,200,store.saveType(input));
    if(u.pathname==='/api/slots')return send(res,200,store.saveSlots(input));
    if(u.pathname==='/api/scope')return send(res,200,store.saveScope(input));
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
    if(u.pathname==='/api/remove-file'){const a=store.get('attachments',input.id);if(!a)throw Error('Không tìm thấy tài liệu');store.remove('attachments',a.id);return send(res,200,{ok:true});}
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
});
