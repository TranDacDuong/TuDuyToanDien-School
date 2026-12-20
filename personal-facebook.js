"use strict";
// Authenticate through MindUp, then exchange encrypted requests with the central laptop.
(async()=>{
  const status=document.getElementById('message');
  try{
    const {data,error}=await sb.auth.getUser();if(error||!data.user)throw Error('Vui lòng đăng nhập MindUp.');
    const profile=await sb.from('users').select('role').eq('id',data.user.id).single();if(profile.error||profile.data.role!=='admin')throw Error('Chỉ quản trị viên được truy cập.');
    status.textContent='Đang kết nối laptop trung tâm…';
    const api=window.createFacebookRemoteApi(sb);await api('ping');window.facebookLocal=api;
    window.dispatchEvent(new Event('facebook-ready'));
  }catch(e){status.textContent=e.message;status.className='error';const b=document.createElement('button');b.textContent='Kết nối lại';b.onclick=()=>location.reload();status.after(b);}
})();
