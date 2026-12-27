"use strict";
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {RealtimeClient}=require('@supabase/realtime-js');
const T=require('../../personal-facebook-transport');
const allowedGet=new Set(['postdesk','ping','week','history','jobs','lessons','web-prompt','context','file','post-file']);
const allowedPost=new Set(['postdesk','plan','type','slots','scope','weekly-plan','post','drive-export','drive-link','job','job-action','job-web-result','ai-settings','upload','remove-file']);
const TTL=10*60*1000;

function createRemote({studio,origin,token}){
  let client,channel,route,keys,connecting=false,status='offline',lastError='',owner,offlineSince=Date.now();
  const sessions=new Map(),pending=new Map(),inflight=new Set(),completed=new Map(),seen=new Map(),authCache=new Map();
  const cfg=JSON.parse(fs.readFileSync(path.join(studio,'remote-config.json'),'utf8'));
  const bridge=fs.readFileSync(path.join(studio,'data','bridge-token.txt'),'utf8').trim();
  async function rpc(name,body,bearer=cfg.key){const r=await fetch(cfg.url+'/rest/v1/rpc/'+name,{method:'POST',headers:{apikey:cfg.key,Authorization:'Bearer '+bearer,'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(15000)});const data=await r.json();if(!r.ok)throw Error(data.message||'Không xác thực được MindUp');return data;}
  async function authorize(jwt){if(typeof jwt!=='string'||jwt.length>10000)throw Error('Phiên đăng nhập không hợp lệ');const hash=crypto.createHash('sha256').update(jwt).digest('hex'),cached=authCache.get(hash);if(cached>Date.now())return;const config=await rpc('personal_fb_remote_config',{},jwt);if(config.owner_id!==owner||config.topic!==route.topic||config.public_key!==keys.publicKey)throw Error('Tài khoản không có quyền điều khiển laptop này');authCache.set(hash,Date.now()+30000);}
  function cleanup(){const now=Date.now();for(const [id,p] of pending)if(now-p.created>TTL)pending.delete(id);for(const [id,p] of completed)if(now-p.at>TTL)completed.delete(id);for(const [id,at] of seen)if(now-at>TTL)seen.delete(id);for(const [id,p] of sessions)if(now-p.at>30*60*1000)sessions.delete(id);for(const [id,expires] of authCache)if(expires<now)authCache.delete(id);}
  async function forward(request){
    if(!Number.isFinite(request.sent_at)||Math.abs(Date.now()-request.sent_at)>TTL)throw Error('Yêu cầu đã hết hạn, vui lòng tải lại');
    await authorize(request.jwt);
    if(typeof request.endpoint!=='string'||request.endpoint.length>3000||request.endpoint.includes('#'))throw Error('Yêu cầu không hợp lệ');
    const u=new URL('/api/'+request.endpoint,origin),name=u.pathname.slice(5),method=request.method;
    if(u.origin!==origin||!((method==='GET'&&allowedGet.has(name))||(method==='POST'&&allowedPost.has(name))))throw Error('Thao tác không được phép');
    const options={method,headers:{'X-Local-Token':token},signal:AbortSignal.timeout(60000)};
    if(method==='POST'){const bytes=T.unb64(request.body||'');if(bytes.length>(name==='upload'?20*1024*1024:1024*1024))throw Error('Tệp hoặc yêu cầu quá lớn');options.body=bytes;options.headers['Content-Type']=name==='upload'?String(request.contentType||'application/octet-stream').slice(0,200):'application/json';}
    const r=await fetch(u,options),data=new Uint8Array(await r.arrayBuffer());return {status:r.status,contentType:r.headers.get('content-type')||'application/octet-stream',body:T.b64(data)};
  }
  async function transmit(result,frame,key){for await(const packet of T.frames(result,key,{session:frame.session,id:frame.id,direction:'response',publicKey:frame.publicKey})){const result=await channel.send({type:'broadcast',event:'response',payload:packet});if(result!=='ok')throw Error('Kết nối phản hồi bị gián đoạn');}}
  async function receive(frame){
    if(!T.valid(frame,'request'))return;cleanup();const id=frame.session+':'+frame.id;
    let session=sessions.get(frame.session);if(!session){if(sessions.size>=24)return;session={publicKey:frame.publicKey,key:T.secret(keys.privateKey,frame.publicKey),at:Date.now()};sessions.set(frame.session,session);}if(session.publicKey!==frame.publicKey)return;session.at=Date.now();
    let key,bytes;try{key=await session.key;bytes=await T.decrypt(frame,key);}catch{return;}
    if(seen.has(id)){if(frame.index===0&&!inflight.has(id)){inflight.add(id);try{const previous=completed.get(id)?.result||{status:409,contentType:'application/json',body:T.b64(new TextEncoder().encode(JSON.stringify({error:'Yêu cầu đã xử lý. Hãy tải lại dữ liệu.'})))};await transmit(previous,frame,key);}finally{inflight.delete(id);}}return;}
    if(inflight.has(id))return;
    let p=pending.get(id);if(!p){if(pending.size>=6)return;p=T.assembly(frame.total);pending.set(id,p);}if(p.total!==frame.total)return;
    let request;try{request=T.add(p,frame.index,bytes);}catch{pending.delete(id);return;}if(!request)return;
    pending.delete(id);inflight.add(id);
    try{
      let result;try{result=await forward(request);}catch(error){result={status:403,contentType:'application/json',body:T.b64(new TextEncoder().encode(JSON.stringify({error:error.message})))}};
      seen.set(id,Date.now());while(completed.size&&(completed.size>=20||[...completed.values()].reduce((sum,item)=>sum+item.result.body.length,0)+result.body.length>48*1024*1024))completed.delete(completed.keys().next().value);completed.set(id,{result,at:Date.now()});await transmit(result,frame,key);
    }finally{inflight.delete(id);}
  }
  async function connect(){
    if(connecting)return;if(client){if(status==='SUBSCRIBED'||Date.now()-offlineSince<90000)return;client.disconnect();client=null;channel=null;sessions.clear();pending.clear();completed.clear();seen.clear();authCache.clear();}connecting=true;
    try{keys=await T.keyPair();route={topic:'personal-fb:'+crypto.randomBytes(32).toString('hex')};owner=await rpc('personal_fb_remote_register',{p_token:bridge,p_topic:route.topic,p_public_key:keys.publicKey});
      client=new RealtimeClient(cfg.url+'/realtime/v1',{params:{apikey:cfg.key}});
      channel=client.channel(route.topic,{config:{broadcast:{ack:true,self:false}}}).on('broadcast',{event:'request'},({payload})=>{void receive(payload).catch(()=>{});});
      channel.subscribe(value=>{if(value==='SUBSCRIBED')offlineSince=0;else if(!offlineSince)offlineSince=Date.now();status=value;lastError=value==='SUBSCRIBED'?'':'Kết nối từ xa: '+value;});
    }catch(e){lastError=e.message;status='offline';if(client)client.disconnect();client=null;}finally{connecting=false;}
  }
  return {connect,status:()=>({status,error:lastError}),stop:()=>{client?.disconnect();client=null;}};
}
module.exports={createRemote};
