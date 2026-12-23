"use strict";
const localToken=document.querySelector('meta[name="local-token"]')?.content;
if(localToken)window.facebookLocal=async function(endpoint,input,blob){
  const headers={'X-Local-Token':localToken};
  let method='GET',body;
  if(input!==undefined){method='POST';body=blob?input:JSON.stringify(input);headers['Content-Type']=blob?input.type||'application/octet-stream':'application/json';}
  const response=await fetch('/api/'+endpoint,{method,headers,body,cache:'no-store'});
  if(!response.ok)throw Error((await response.json()).error);
  return endpoint.startsWith('file?')||endpoint.startsWith('post-file?')?response.blob():response.json();
};
const $=id=>document.getElementById(id);
function postEditor(post={},refresh=history){
  const dialog=document.createElement('dialog');dialog.className='planner-dialog';const form=document.createElement('form');dialog.append(form);
  const title=document.createElement('h2');title.textContent=post.id?'Chỉnh sửa bài lưu':'Lưu bài vào lịch sử';form.append(title);
  const inputs={};
  for(const [key,label] of [['title','Tiêu đề'],['category','Loại bài'],['content','Nội dung'],['author','Tác giả / người được trích dẫn'],['reference_links','Nguồn tham khảo'],['image_note','Mô tả hình ảnh'],['published_url','Link bài đã đăng']]){
    const field=document.createElement('label');field.textContent=label;const input=document.createElement(['content','reference_links','image_note'].includes(key)?'textarea':'input');input.value=post[key]||'';input.required=['title','content'].includes(key);field.append(input);form.append(field);inputs[key]=input;
  }
  const select=document.createElement('select');for(const [value,label] of [['draft','Nháp'],['approved','Đã duyệt'],['published','Đã đăng'],['cancelled','Đã hủy']]){const o=document.createElement('option');o.value=value;o.textContent=label;select.append(o);}select.value=post.status||'draft';form.append(select);
  const save=document.createElement('button');save.textContent='Lưu';const close=document.createElement('button');close.type='button';close.textContent='Đóng';close.onclick=()=>dialog.close();const feedback=document.createElement('p');form.append(save,close,feedback);
  form.onsubmit=async e=>{e.preventDefault();save.disabled=true;try{const values=Object.fromEntries(Object.entries(inputs).map(([k,v])=>[k,v.value.trim()]));const changed=post.id&&['title','category','content','reference_links','author','image_note'].some(key=>String(post[key]||'')!==values[key]);const target=changed&&['approved','published'].includes(select.value)?'draft':select.value;await facebookLocal('post',{id:post.id,updated_at:post.updated_at,status:target,...values});dialog.close();if(target==='draft'){$('historyFilter').value='draft';historyOffset=0;}await refresh();if(target!==select.value)$('historyStatus').textContent='Đã lưu bản chỉnh sửa về nháp, cần duyệt lại.';}catch(error){feedback.textContent=error.message;}finally{save.disabled=false;}};
  dialog.addEventListener('close',()=>dialog.remove());document.body.append(dialog);dialog.showModal();
}
let historyGeneration=0,historyOffset=0,historyFocus='';
window.openFacebookPost=function(id,status){$('historyFilter').value=status||'all';historyOffset=0;historyFocus=id||'';$('draftTab').click();};
function renderPost(post,refresh,feedback){
  const article=document.createElement('article');article.className='post';
  for(const [tag,value] of [['h3',post.title],['div',post.status+' · '+(post.category||'')],['p',post.content||'']]){const el=document.createElement(tag);el.textContent=value;article.append(el);}
  if(post.status!=='published'){const edit=document.createElement('button');edit.textContent=post.plan_stale?'Xem / chỉnh sửa':'Chỉnh sửa / duyệt';edit.onclick=()=>postEditor(post,refresh);article.append(edit);}
  if(post.plan_stale){const p=document.createElement('p');p.className='error';p.textContent='Yêu cầu trong lịch đã thay đổi. Cần tạo bài mới trước khi duyệt.';article.append(p);}
  if(!post.plan_stale&&(post.status==='draft'||post.status==='approved')){const approve=document.createElement('button');approve.textContent=post.status==='draft'?'Duyệt bài':'Thu hồi duyệt';approve.onclick=async()=>{approve.disabled=true;try{await facebookLocal('post',{id:post.id,updated_at:post.updated_at,status:post.status==='draft'?'approved':'draft'});await refresh();}catch(e){feedback(e.message);}finally{approve.disabled=false;}};article.append(approve);}
  if(post.review_score){const p=document.createElement('p');p.className='quality';p.textContent=post.review_stale?`Bản đã chỉnh sửa sau kiểm duyệt AI. Điểm ${post.review_score}/100 thuộc bản trước. Vui lòng kiểm tra bản hiện tại khi duyệt.`:`AI kiểm duyệt ${post.review_score}/100 · ${post.review_rounds} lượt · ${post.review_note||''}`;article.append(p);}
  if(post.source_checks?.length){const box=document.createElement('details');const heading=document.createElement('summary');heading.textContent='Kiểm chứng nguồn tham khảo';box.append(heading);for(const item of post.source_checks){const p=document.createElement('p');p.textContent=(item.verified?'Đã kiểm chứng · ':'Chưa kiểm chứng · ')+item.reason+' ';const a=document.createElement('a');a.href=item.url;a.textContent='Mở nguồn';a.target='_blank';a.rel='noopener';p.append(a);box.append(p);}article.append(box);}
  if(post.question){const details=document.createElement('details');const heading=document.createElement('summary');heading.textContent='Câu hỏi và lời giải riêng (không nằm trong caption)';details.append(heading);for(const [label,value] of [['Đề bài',post.question],['Đáp án',post.answer],['Lời giải',post.solution],['Kiến thức cần lưu ý',post.teaching_point]]){const p=document.createElement('p');p.textContent=label+' · '+value;details.append(p);}const copy=document.createElement('button');copy.textContent='Sao chép lời giải';copy.onclick=()=>navigator.clipboard.writeText([post.answer,post.solution,post.teaching_point].filter(Boolean).join('\n\n'));details.append(copy);article.append(details);}
  if(post.image_review?.image_ok){const note=document.createElement('p');note.className='muted';note.textContent=post.image_note||'Ảnh ChatGPT đã qua kiểm tra nội dung.';article.append(note);}
  if(post.image_file){const preview=document.createElement('button');preview.type='button';preview.textContent='Xem ảnh';preview.onclick=async()=>{try{const image=await facebookLocal('post-file?id='+encodeURIComponent(post.id)+'&kind=image');const url=URL.createObjectURL(image);const holder=document.createElement('dialog');holder.className='planner-dialog';const picture=document.createElement('img');picture.src=url;picture.alt=post.title;picture.style.cssText='width:100%;height:auto';const close=document.createElement('button');close.textContent='Đóng';close.onclick=()=>holder.close();holder.append(close,picture);holder.addEventListener('close',()=>{URL.revokeObjectURL(url);holder.remove()});document.body.append(holder);holder.showModal();}catch(e){feedback(e.message);}};article.append(preview);}
  if(post.image_files?.length>1){for(let i=1;i<post.image_files.length;i++){const b=document.createElement('button');b.textContent='Tải ảnh '+(i+1);b.onclick=async()=>{try{const file=await facebookLocal('post-file?id='+encodeURIComponent(post.id)+'&kind=image&index='+i);const url=URL.createObjectURL(file),a=document.createElement('a');a.href=url;a.download=post.image_files[i];a.click();setTimeout(()=>URL.revokeObjectURL(url),10000);}catch(e){feedback(e.message);}};article.append(b);}}
  for(const kind of ['image','pdf','docx'])if(post[kind+'_file']){const b=document.createElement('button');b.type='button';b.textContent=kind==='pdf'?'Tải PDF':kind==='docx'?'Tải Word':'Tải ảnh';b.onclick=async()=>{try{const file=await facebookLocal('post-file?id='+encodeURIComponent(post.id)+'&kind='+kind);const url=URL.createObjectURL(file);const a=document.createElement('a');a.href=url;a.download=post[kind+'_file']||post.id+(kind==='pdf'?'.pdf':kind==='docx'?'.docx':'.jpg');a.click();setTimeout(()=>URL.revokeObjectURL(url),10000);}catch(e){feedback(e.message);}};article.append(b);}
  if(post.pdf_file&&['approved','published'].includes(post.status)){
    const drive=document.createElement('button');drive.textContent=post.drive_file?'Kiểm tra bản PDF trên Drive':'Xuất PDF đã duyệt lên Drive';drive.onclick=async()=>{try{const out=await facebookLocal('drive-export',{id:post.id});feedback('Đã chép '+out.filename+' vào thư mục đồng bộ Google Drive.');await refresh();}catch(e){feedback(e.message);}};article.append(drive);
    if(post.drive_file){const link=document.createElement('a');link.href='https://drive.google.com/drive/my-drive';link.target='_blank';link.rel='noopener';link.className='button secondary';link.textContent='Mở Drive để lấy link';article.append(link);const b=document.createElement('button');b.textContent='Lưu link chia sẻ';b.onclick=async()=>{const url=prompt('Link Google Drive của PDF đã chia sẻ',post.drive_url||'');if(!url)return;try{await facebookLocal('drive-link',{id:post.id,url});await refresh();}catch(e){feedback(e.message);}};article.append(b);}
    if(post.drive_url){const link=document.createElement('a');link.href=post.drive_url;link.textContent='Xem PDF chia sẻ';link.target='_blank';link.rel='noopener';article.append(link);}
  }
  if(post.status==='approved'){const b=document.createElement('button');b.textContent='Sao chép caption';b.onclick=()=>navigator.clipboard.writeText(post.content+(post.drive_url?'\n\nTải tài liệu: '+post.drive_url:''));article.append(b);}
  if(post.status==='approved'){const link=document.createElement('a');link.href='https://www.facebook.com/';link.target='_blank';link.rel='noopener';link.className='button secondary';link.textContent='Mở Facebook';article.append(link);const posted=document.createElement('button');posted.textContent='Xác nhận đã đăng';posted.onclick=async()=>{const url=prompt('Dán đường dẫn bài đã đăng trên Facebook');if(!url)return;try{await facebookLocal('post',{id:post.id,updated_at:post.updated_at,status:'published',published_url:url});await refresh();}catch(e){feedback(e.message);}};article.append(posted);}
  if(post.published_url&&/^https:\/\/(www\.|m\.|web\.)?facebook\.com\//i.test(post.published_url)){const link=document.createElement('a');link.href=post.published_url;link.target='_blank';link.rel='noopener';link.textContent='Xem bài đã đăng';article.append(link);}
  for(const button of article.querySelectorAll('button'))button.type='button';
  return article;
}
window.showFacebookPostDetail=async function(container,id){
  const message=document.createElement('p');message.className='muted';message.setAttribute('role','status');
  const body=document.createElement('div');container.replaceChildren(message,body);
  let generation=0;
  async function refresh(){
    const request=++generation;message.textContent='Đang tải bài đã tạo…';
    try{const data=await facebookLocal('history?status=all&limit=1&post_id='+encodeURIComponent(id));if(request!==generation)return;
      const post=data.posts.find(p=>p.id===id);if(!post)throw Error('Không tìm thấy bài đã tạo.');
      body.replaceChildren(renderPost(post,refresh,text=>{message.textContent=text;}));message.textContent='';
      container.dispatchEvent(new CustomEvent('facebook-post-status',{bubbles:true,detail:{status:post.status}}));
    }catch(e){if(request===generation)message.textContent=e.message;}
  }
  await refresh();
};
async function history(){
  const generation=++historyGeneration,filter=$('historyFilter').value;
  try{
    $('historyStatus').textContent='Đang tải bài trên laptop…';const data=await facebookLocal('history?status='+filter+'&limit=20&offset='+historyOffset+'&post_id='+encodeURIComponent(historyFocus));if(generation!==historyGeneration)return;if(historyOffset&&historyOffset>=data.total){historyOffset=Math.max(0,Math.floor((data.total-1)/20)*20);return history();}
    $('localHistory').replaceChildren();$('historyStatus').textContent=data.total+' bài · '+data.total_all+' bản ghi đã lưu trên laptop';
    const add=document.createElement('button');add.textContent='+ Lưu bài';add.onclick=()=>postEditor();$('localHistory').append(add);
    for(const post of data.posts){
      const article=renderPost(post,history,message=>{$('historyStatus').textContent=message;});
      $('localHistory').append(article);
    }
    if(historyOffset){const back=document.createElement('button');back.textContent='Trang trước';back.onclick=()=>{historyOffset=Math.max(0,historyOffset-20);void history();};$('localHistory').append(back);}
    if(data.total>historyOffset+data.posts.length){const more=document.createElement('button');more.textContent='Trang sau';more.onclick=()=>{historyOffset+=20;void history();};$('localHistory').append(more);}
  }catch(e){if(generation===historyGeneration)$('historyStatus').textContent=e.message;}
}
function start(){
  $('workspace').hidden=false;$('message').textContent=localToken?'Kho dữ liệu trên laptop đã kết nối.':'Đã kết nối an toàn tới laptop trung tâm.';
  $('draftTab').addEventListener('click',history);$('historyFilter').addEventListener('change',()=>{historyOffset=0;historyFocus='';void history();});$('refreshHistory').addEventListener('click',history);
  window.PersonalFacebookPlanner.init('local');
}
if(localToken)start();else window.addEventListener('facebook-ready',start,{once:true});
