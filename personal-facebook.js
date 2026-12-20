"use strict";
// The public dashboard is only an entry point. The editorial service runs on the central laptop.
(async()=>{
 const status=document.getElementById('message');
 try{
  const {data,error}=await sb.auth.getUser();if(error||!data.user)throw Error('Vui lòng đăng nhập MindUp.');
  const profile=await sb.from('users').select('role').eq('id',data.user.id).single();if(profile.error||profile.data.role!=='admin')throw Error('Chỉ quản trị viên được truy cập.');
  status.textContent='Facebook cá nhân đã chuyển sang kho dữ liệu trên laptop trung tâm.';
  const link=document.createElement('a');link.className='button';link.href='http://127.0.0.1:17390/';link.target='_blank';link.rel='noopener noreferrer';link.textContent='Mở Facebook Studio trên laptop trung tâm';
  status.after(link);const note=document.createElement('p');note.className='muted';note.textContent='Trong giai đoạn 1–2, mở liên kết trên chính laptop trung tâm. Giao diện điều khiển từ xa sẽ được kết nối ở giai đoạn sau.';link.after(note);
 }catch(e){status.textContent=e.message;status.className='error';}
})();
