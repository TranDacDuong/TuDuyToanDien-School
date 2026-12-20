"use strict";
const http=require('node:http');
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {createStore,today,monday}=require('./store');
const root=process.env.PERSONAL_FB_DATA||path.join(process.env.LOCALAPPDATA,'MindUp','FacebookStudio','local-editorial');
const studio=path.dirname(root);
const store=createStore(root);store.seed();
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
function html(){let content=fs.readFileSync(path.join(repo,'personal-facebook.html'),'utf8');content=content.replace(/<script[^>]*><\/script>/g,'').replace('</head>',`<meta name="local-token" content="${token}"><script src="/personal-facebook-planner.js" defer></script><script src="/local-ui.js" defer></script></head>`);
  content=content.replace('Codex soạn nội dung trên laptop trung tâm. Bạn có thể xem, chỉnh sửa và duyệt từ điện thoại hoặc bất kỳ thiết bị đã đăng nhập MindUp. Sau khi duyệt, mở Facebook để đăng hoặc trả lời và xác nhận bằng liên kết.','Lịch, yêu cầu, lịch sử và tệp được lưu trên laptop trung tâm.');
  const start=content.indexOf('<section id="draftWorkspace"'),end=content.indexOf('</main>');
  return content.slice(0,start)+'<section class="card" id="draftWorkspace" hidden><h2>Lịch sử bài viết trên laptop</h2><p id="historyStatus"></p><div id="localHistory"></div></section></section>'+content.slice(end);
}
let lessonCache=[],cachedAt=0;
async function lessons(){if(Date.now()-cachedAt>60000){lessonCache=await rpc('personal_facebook_recent_math_lessons',{p_days:30,p_limit:150});cachedAt=Date.now();}return lessonCache;}
const server=http.createServer(async(req,res)=>{
  if(req.headers.host!==`127.0.0.1:${port}`||req.headers.origin&&req.headers.origin!==origin)return send(res,403,{error:'Nguồn truy cập không hợp lệ'});
  try{
    const u=new URL(req.url,origin);
    if(req.method==='GET'&&u.pathname==='/health')return send(res,200,{app:'MindUp Facebook Local',storage:'SQLite'});
    if(req.method==='GET'&&u.pathname==='/')return send(res,200,html(),'text/html; charset=utf-8');
    if(req.method==='GET'&&['/personal-facebook-planner.js','/local-ui.js'].includes(u.pathname))return send(res,200,fs.readFileSync(u.pathname.includes('planner')?path.join(repo,'personal-facebook-planner.js'):path.join(__dirname,'local-ui.js')),'text/javascript; charset=utf-8');
    if(req.headers['x-local-token']!==token)return send(res,403,{error:'Phiên không hợp lệ, hãy tải lại trang'});
    if(req.method==='GET'&&u.pathname==='/api/week'){
      const day=u.searchParams.get('week');let recent=[],warning='';try{recent=await lessons();}catch(e){warning=e.message;}
      return send(res,200,{...store.ensureWeek(day,recent),warning});
    }
    if(req.method==='GET'&&u.pathname==='/api/history')return send(res,200,store.all('posts'));
    if(req.method==='GET'&&u.pathname==='/api/context')return send(res,200,store.history(store.get('plans',u.searchParams.get('id'))));
    if(req.method==='GET'&&u.pathname==='/api/file'){
      const a=store.get('attachments',u.searchParams.get('id'));if(!a)throw Error('Không tìm thấy tài liệu');return send(res,200,fs.readFileSync(path.join(store.files,a.id)),'application/octet-stream');
    }
    if(req.method==='GET'&&u.pathname==='/api/post-file'){
      const p=store.get('posts',u.searchParams.get('id')),kind=u.searchParams.get('kind');if(!p||!['image','pdf'].includes(kind)||!p[kind+'_file'])throw Error('Không có tệp');return send(res,200,fs.readFileSync(path.join(store.files,p[kind+'_file'])),'application/octet-stream');
    }
    if(req.method!=='POST')return send(res,404,{error:'Không tìm thấy'});
    if(u.pathname==='/api/upload')return send(res,200,store.attach(u.searchParams.get('plan'),u.searchParams.get('name'),req.headers['content-type'],await body(req,20*1024*1024)));
    const input=JSON.parse((await body(req)).toString());
    if(u.pathname==='/api/plan')return send(res,200,store.savePlan(input));
    if(u.pathname==='/api/type')return send(res,200,store.saveType(input));
    if(u.pathname==='/api/slots')return send(res,200,store.saveSlots(input));
    if(u.pathname==='/api/scope')return send(res,200,store.saveScope(input));
    if(u.pathname==='/api/post')return send(res,200,store.savePost(input));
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
});
