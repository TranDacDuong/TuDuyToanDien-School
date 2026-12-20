"use strict";
(function(){
const T=window.FacebookTransport;
function createRemoteApi(sb){
  let connection=null,opening=null;
  async function close(){const old=connection;connection=null;if(old)await sb.removeChannel(old.channel);}
  async function connect(){
    if(connection?.ready)return connection;if(opening)return opening;
    opening=(async()=>{await close();const {data,error}=await sb.rpc('personal_fb_remote_config');if(error)throw error;if(!data?.topic)throw Error('Laptop chưa đăng ký kết nối');
      const pair=await T.keyPair(),key=await T.secret(pair.privateKey,data.public_key),session=crypto.randomUUID(),waiting=new Map();
      const c={session,publicKey:pair.publicKey,key,waiting,ready:false};
      c.channel=sb.channel(data.topic,{config:{broadcast:{ack:true,self:false}}}).on('broadcast',{event:'response'},({payload:f})=>{
        if(!T.valid(f,'response')||f.session!==session||f.publicKey!==c.publicKey)return;const p=waiting.get(f.id);if(!p)return;
        void T.decrypt(f,key).then(bytes=>{if(!p.assembly)p.assembly=T.assembly(f.total);if(p.assembly.total!==f.total)return;const value=T.add(p.assembly,f.index,bytes);if(value)p.resolve(value);}).catch(()=>{});
      });connection=c;
      await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Laptop chưa kết nối kênh điều khiển')),12000);c.channel.subscribe(status=>{c.ready=status==='SUBSCRIBED';if(c.ready){clearTimeout(timer);resolve();}else if(['CHANNEL_ERROR','TIMED_OUT','CLOSED'].includes(status)){clearTimeout(timer);reject(Error('Không kết nối được kênh điều khiển'));}});});return c;
    })().finally(()=>{opening=null;});return opening;
  }
  async function call(endpoint,input,blob,reconnected=false){
    const method=input===undefined?'GET':'POST',c=await connect();const {data,error}=await sb.auth.getSession();if(error||!data.session)throw Error('Phiên đăng nhập hết hạn');
    const raw=method==='POST'?(blob?new Uint8Array(await input.arrayBuffer()):new TextEncoder().encode(JSON.stringify(input))):new Uint8Array();
    const id=crypto.randomUUID(),request={endpoint,method,jwt:data.session.access_token,body:T.b64(raw),contentType:blob?input.type:'application/json',sent_at:Date.now()};
    let resolve;const response=new Promise(r=>resolve=r),state={resolve};c.waiting.set(id,state);
    async function transmit(){for await(const frame of T.frames(request,c.key,{session:c.session,id,direction:'request',publicKey:c.publicKey})){const result=await c.channel.send({type:'broadcast',event:'request',payload:frame});if(result!=='ok')throw Error('Kết nối gửi yêu cầu bị gián đoạn');}}
    async function awaitResponse(ms){let timer;try{return await Promise.race([response,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Laptop trung tâm chưa phản hồi.')),ms);})]);}finally{clearTimeout(timer);}}
    try{
      await transmit();let result;const long=raw.length>1024*1024||/^(file|post-file)\?/.test(endpoint),timeout=long?180000:15000;try{result=await awaitResponse(timeout);}catch(e){if(!c.ready)throw e;if(method==='GET')throw e;await transmit();result=await awaitResponse(timeout);}
      const bytes=T.unb64(result.body);if(result.status>=400){let message;try{message=JSON.parse(new TextDecoder().decode(bytes)).error;}catch{}throw Error(message||'Laptop báo lỗi '+result.status);}
      return result.contentType.startsWith('application/json')?JSON.parse(new TextDecoder().decode(bytes)):new Blob([bytes],{type:result.contentType});
    }catch(error){if(/chưa phản hồi|gián đoạn/.test(error.message)){await close();if(method==='GET'&&!reconnected)return call(endpoint,input,blob,true);throw Error(method==='POST'?'Chưa xác nhận được kết quả. Hãy tải lại dữ liệu trước khi thử lại.':'Laptop trung tâm chưa phản hồi. Hãy kiểm tra kết nối và tải lại.');}throw error;}
    finally{c.waiting.delete(id);}
  }
  return call;
}
window.createFacebookRemoteApi=createRemoteApi;
})();
