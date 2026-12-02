'use strict';
const path=require('node:path');
async function checkBackend({url,token,request=fetch}){
 if(!url||!token)throw Error('Thiếu cấu hình Zalo gateway trên máy.');
 const response=await request(url,{method:'POST',headers:{'Content-Type':'application/json','x-zalo-gateway-token':token},
  body:JSON.stringify({action:'senderState'}),signal:AbortSignal.timeout(15000)});
 const data=await response.json().catch(()=>null);
 if(!response.ok||data?.state?.protocol!==1)throw Error('Supabase/gateway chưa có bản điều hành gửi tin mới. Bot hiện tại chưa bị dừng; cần áp dụng SQL và triển khai gateway trước.');
 return data.state;
}
module.exports={checkBackend};
if(require.main===module){
 require('dotenv').config({path:path.join(__dirname,'.env'),quiet:true});
 checkBackend({url:process.env.ZALO_GATEWAY_URL,token:process.env.ZALO_GATEWAY_TOKEN})
 .then(s=>console.log('Recovery backend ready; state='+s.state+'; revision='+s.revision))
 .catch(e=>{console.error(e.message);process.exitCode=1;});
}
