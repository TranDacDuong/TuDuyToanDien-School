'use strict';
(()=>{
 const start=()=>{
  const api=window.facebookLocal;
  if(!api||document.getElementById('pd-panel'))return;
  const panel=document.createElement('details');
  panel.id='pd-panel';
  panel.innerHTML=`<summary>PostDesk · Tương tác bằng điện thoại</summary>
  <p>Chọn hồ sơ trên laptop. Mỗi lần chạm chỉ thực hiện bước ghi trên nút.</p>
  <div data-form><label>Link bài viết Facebook<input type="url" placeholder="https://www.facebook.com/…" autocomplete="off"></label>
  <div class="pd-line"><button data-all>Chọn tất cả</button><span data-count></span></div><div data-list></div>
  <button class="pd-primary" data-open>Mở hồ sơ đầu tiên</button></div>
  <div data-card hidden><strong data-name></strong><p data-title></p><a data-link target="_blank" rel="noopener noreferrer">Xem bài trên Facebook</a>
  <label data-draft>Bình luận<textarea maxlength="2000" rows="3"></textarea></label>
  <div data-preview></div></div>
  <p data-status role="status" aria-live="polite"></p>
  <div data-actions></div><button data-refresh>Tải lại trạng thái</button>`;
  document.querySelector('#message').after(panel);
  const style=document.createElement('style');
  style.textContent=`
  #pd-panel{margin:14px 0;padding:15px;border:1px solid #b9d4ea;border-radius:16px;background:#f6fbff;color:#163452;overflow-wrap:anywhere;min-width:0;text-align:left}
  #pd-panel *{box-sizing:border-box;max-width:100%}#pd-panel [hidden]{display:none!important}
  #pd-panel summary{cursor:pointer;font-weight:750;font-size:17px;padding:6px 0}
  #pd-panel label{display:block;margin:10px 0;font-weight:600}
  #pd-panel input[type=url],#pd-panel textarea{width:100%;font:16px/1.4 system-ui;padding:12px;border-radius:10px;border:1px solid #91afc6;background:white;color:#123;display:block;margin-top:5px}
  #pd-panel button{border:0;min-height:48px;border-radius:12px;background:#e0edf9;color:#14375d;font-size:16px;font-weight:650;padding:10px 14px;margin:5px 0;width:100%;white-space:normal;cursor:pointer}
  #pd-panel button:disabled{opacity:.55}#pd-panel .pd-primary{background:#1358bc;color:white}
  #pd-panel .pd-line,#pd-panel [data-list] label{display:flex;align-items:center;gap:12px}#pd-panel .pd-line button{width:auto}
  #pd-panel [data-list] label{min-height:50px;background:white;padding:9px;border-radius:10px;margin:6px 0}
  #pd-panel input[type=checkbox]{width:22px;height:22px;flex:none}#pd-panel small{display:block;font-weight:400;color:#48637a}
  #pd-panel [data-preview]{white-space:pre-line;background:white;border-radius:10px;padding:12px;margin-top:10px}#pd-panel [data-preview]:empty{display:none}
  #pd-panel [data-name]{font-size:19px}#pd-panel [data-card]{margin:15px 0}#pd-panel [data-status]{font-weight:600}
  `;
  document.head.append(style);
  const el=k=>panel.querySelector('[data-'+k+']'),input=panel.querySelector('input'),draft=panel.querySelector('textarea');
  let profiles=[],state,selected=new Set(),remaining=[],busy=false,timer,advance=false,changed=false;
  const text=(k,v)=>el(k).textContent=v||'';
  function count(){text('count',selected.size+' / '+profiles.length+' hồ sơ');text('all',selected.size===profiles.length?'Bỏ chọn tất cả':'Chọn tất cả');}
  function list(){
   el('list').replaceChildren();
   for(const p of profiles){
    const label=document.createElement('label'),box=document.createElement('input'),span=document.createElement('span'),small=document.createElement('small');
    box.type='checkbox';box.checked=selected.has(p.id);box.onchange=()=>{if(box.checked)selected.add(p.id);else selected.delete(p.id);count()};
    span.textContent=p.name;small.textContent=p.text||'Chưa có mẫu';span.append(small);label.append(box,span);el('list').append(label);
   }
   count();
  }
  function button(title,action,primary=false){
   const b=document.createElement('button');b.textContent=title;if(primary)b.className='pd-primary';
   const nonce=state.nonce;
   b.onclick=()=>{
    if(busy||nonce!==state.nonce)return;
    if(action==='comment'&&!draft.value.trim()){draft.focus();return;}
    advance=action==='next';
    if(action==='close')remaining=[];
    request({action:advance?'close':action,nonce,text:action==='comment'?draft.value:undefined});
   };
   el('actions').append(b);
   if(primary){b.disabled=true;setTimeout(()=>{if(!busy&&nonce===state.nonce)b.disabled=false},750)}
  }
  function render(){
   const s=state,stage=s.stage;
   el('actions').replaceChildren();el('form').hidden=stage!=='idle';el('card').hidden=stage==='idle';
   text('status',s.message);text('name',s.name);text('title',s.title);text('preview',s.preview);
   el('link').hidden=!s.link;if(s.link)el('link').href=s.link;
   el('draft').hidden=stage!=='comment';
   if(stage==='idle'){list();return}
   if(stage==='waiting')return;
   if(stage==='comment'){if(changed)draft.value=s.text||'';button('Gửi bình luận','comment',true)}
   if(stage==='like')button('Thích bài viết','like',true);
   if(stage==='share')button('Xem tùy chọn chia sẻ','share',true);
   if(stage==='confirm')button('Chia sẻ ngay','confirm',true);
   if(['comment','like','share','confirm'].includes(stage))button('Bỏ qua bước này','skip');
   if(remaining.length)button('Đóng và mở hồ sơ tiếp theo ('+remaining.length+')','next');
   button('Đóng hồ sơ và dừng','close');
  }
  async function request(payload){
   if(busy)return;
   busy=true;clearTimeout(timer);el('refresh').disabled=true;el('open').disabled=true;
   el('actions').replaceChildren();text('status','Đang liên hệ laptop…');
   try{
    const result=await api('postdesk',payload);
    if(result.profiles)profiles=result.profiles;
    changed=state?.nonce!==result.state.nonce;state=result.state;
    if(state.stage==='idle'&&advance&&remaining.length){advance=false;timer=setTimeout(openNext,20);return}
    render();
    if(state.stage==='waiting')timer=setTimeout(()=>request(),1200);
   }catch(e){advance=false;text('status',e.message+' • Tải lại trạng thái trước khi thử tiếp.');el('form').hidden=true}
   finally{busy=false;el('refresh').disabled=false;el('open').disabled=false}
  }
  function openNext(){if(!busy&&state.stage==='idle'&&remaining.length)request({action:'open',id:remaining.shift(),link:input.value.trim(),nonce:state.nonce})}
  el('open').onclick=()=>{
   if(!selected.size||!/^https:\/\/(www\.|web\.|m\.)?facebook\.com\//i.test(input.value.trim()))return text('status','Dán link Facebook và chọn ít nhất một hồ sơ.');
   remaining=profiles.filter(p=>selected.has(p.id)).map(p=>p.id);openNext();
  };
  el('all').onclick=()=>{selected=selected.size===profiles.length?new Set():new Set(profiles.map(p=>p.id));list()};
  el('refresh').onclick=()=>request();
  panel.ontoggle=()=>{if(panel.open)request()};
 };
 if(window.facebookLocal)start();else window.addEventListener('facebook-ready',start,{once:true});
})();
