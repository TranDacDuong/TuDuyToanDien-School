"use strict";
const localToken=document.querySelector('meta[name="local-token"]').content;
window.facebookLocal=async function(endpoint,input,blob){
  const headers={'X-Local-Token':localToken};
  let method='GET',body;
  if(input!==undefined){method='POST';body=blob?input:JSON.stringify(input);headers['Content-Type']=blob?input.type||'application/octet-stream':'application/json';}
  const response=await fetch('/api/'+endpoint,{method,headers,body,cache:'no-store'});
  if(!response.ok)throw Error((await response.json()).error);
  return endpoint.startsWith('file?')||endpoint.startsWith('post-file?')?response.blob():response.json();
};
const $=id=>document.getElementById(id);
function postEditor(post={}){
  const dialog=document.createElement('dialog');dialog.className='planner-dialog';const form=document.createElement('form');dialog.append(form);
  const title=document.createElement('h2');title.textContent=post.id?'Chỉnh sửa bài lưu':'Lưu bài vào lịch sử';form.append(title);
  const inputs={};
  for(const [key,label] of [['title','Tiêu đề'],['category','Loại bài'],['content','Nội dung'],['author','Tác giả / người được trích dẫn'],['reference_links','Nguồn tham khảo'],['image_note','Mô tả hình ảnh'],['published_url','Link bài đã đăng']]){
    const field=document.createElement('label');field.textContent=label;const input=document.createElement(['content','reference_links','image_note'].includes(key)?'textarea':'input');input.value=post[key]||'';input.required=['title','content'].includes(key);field.append(input);form.append(field);inputs[key]=input;
  }
  const select=document.createElement('select');for(const [value,label] of [['draft','Nháp'],['approved','Đã duyệt'],['published','Đã đăng'],['cancelled','Đã hủy']]){const o=document.createElement('option');o.value=value;o.textContent=label;select.append(o);}select.value=post.status||'draft';form.append(select);
  const save=document.createElement('button');save.textContent='Lưu';const close=document.createElement('button');close.type='button';close.textContent='Đóng';close.onclick=()=>dialog.close();const feedback=document.createElement('p');form.append(save,close,feedback);
  form.onsubmit=async e=>{e.preventDefault();save.disabled=true;try{await facebookLocal('post',{id:post.id,updated_at:post.updated_at,status:select.value,...Object.fromEntries(Object.entries(inputs).map(([k,v])=>[k,v.value.trim()]))});dialog.close();await history();}catch(error){feedback.textContent=error.message;}finally{save.disabled=false;}};
  dialog.addEventListener('close',()=>dialog.remove());document.body.append(dialog);dialog.showModal();
}
async function history(){
  try{
    const posts=await facebookLocal('history');$('localHistory').replaceChildren();
    $('historyStatus').textContent=posts.length+' bài và bình luận đã lưu';
    const add=document.createElement('button');add.textContent='+ Lưu bài';add.onclick=()=>postEditor();$('localHistory').append(add);
    for(const post of posts.sort((a,b)=>String(b.created_at).localeCompare(String(a.created_at)))){
      const article=document.createElement('article');article.className='post';
      for(const [tag,value] of [['h3',post.title],['div',post.status+' · '+(post.category||'')],['p',post.content||'']]){const el=document.createElement(tag);el.textContent=value;article.append(el);}
      if(post.status!=='published'){const edit=document.createElement('button');edit.textContent='Chỉnh sửa / duyệt';edit.onclick=()=>postEditor(post);article.append(edit);}
      if(post.review_score){const p=document.createElement('p');p.className='quality';p.textContent=`AI kiểm duyệt ${post.review_score}/100 · ${post.review_rounds} lượt · ${post.review_note||''}`;article.append(p);}
      if(post.image_file){const preview=document.createElement('button');preview.type='button';preview.textContent='Xem ảnh';preview.onclick=async()=>{try{const image=await facebookLocal('post-file?id='+encodeURIComponent(post.id)+'&kind=image');const url=URL.createObjectURL(image);const holder=document.createElement('dialog');holder.className='planner-dialog';const picture=document.createElement('img');picture.src=url;picture.alt=post.title;picture.style.cssText='width:100%;height:auto';const close=document.createElement('button');close.textContent='Đóng';close.onclick=()=>holder.close();holder.append(close,picture);holder.addEventListener('close',()=>{URL.revokeObjectURL(url);holder.remove()});document.body.append(holder);holder.showModal();}catch(e){$('historyStatus').textContent=e.message;}};article.append(preview);}
      for(const kind of ['image','pdf','docx'])if(post[kind+'_file']){const b=document.createElement('button');b.type='button';b.textContent=kind==='pdf'?'Tải PDF':kind==='docx'?'Tải Word':'Tải ảnh';b.onclick=async()=>{try{const file=await facebookLocal('post-file?id='+encodeURIComponent(post.id)+'&kind='+kind);const url=URL.createObjectURL(file);const a=document.createElement('a');a.href=url;a.download=post.id+(kind==='pdf'?'.pdf':kind==='docx'?'.docx':'.jpg');a.click();setTimeout(()=>URL.revokeObjectURL(url),10000);}catch(e){$('historyStatus').textContent=e.message;}};article.append(b);}
      if(post.pdf_file&&['approved','published'].includes(post.status)){
        const drive=document.createElement('button');drive.textContent=post.drive_file?'Kiểm tra bản PDF trên Drive':'Xuất PDF đã duyệt lên Drive';drive.onclick=async()=>{try{const out=await facebookLocal('drive-export',{id:post.id});$('historyStatus').textContent='Đã chép '+out.filename+' vào thư mục đồng bộ Google Drive.';await history();}catch(e){$('historyStatus').textContent=e.message;}};article.append(drive);
        if(post.drive_file){const link=document.createElement('a');link.href='https://drive.google.com/drive/my-drive';link.target='_blank';link.rel='noopener';link.className='button secondary';link.textContent='Mở Drive để lấy link';article.append(link);const b=document.createElement('button');b.textContent='Lưu link chia sẻ';b.onclick=async()=>{const url=prompt('Link Google Drive của PDF đã chia sẻ',post.drive_url||'');if(!url)return;try{await facebookLocal('drive-link',{id:post.id,url});await history();}catch(e){$('historyStatus').textContent=e.message;}};article.append(b);}
        if(post.drive_url){const link=document.createElement('a');link.href=post.drive_url;link.textContent='Xem PDF chia sẻ';link.target='_blank';link.rel='noopener';article.append(link);}
      }
      if(post.status==='approved'){const b=document.createElement('button');b.textContent='Sao chép caption';b.onclick=()=>navigator.clipboard.writeText(post.content+(post.drive_url?'\n\nTải tài liệu: '+post.drive_url:''));article.append(b);}
      $('localHistory').append(article);
    }
  }catch(e){$('historyStatus').textContent=e.message;}
}
$('workspace').hidden=false;$('message').textContent='Kho dữ liệu trên laptop đã kết nối.';
$('draftTab').addEventListener('click',history);
window.PersonalFacebookPlanner.init('local');
