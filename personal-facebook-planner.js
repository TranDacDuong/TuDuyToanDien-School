(function(){
"use strict";
const $=id=>document.getElementById(id);
const days=["Thứ 2","Thứ 3","Thứ 4","Thứ 5","Thứ 6","Thứ 7","Chủ nhật"];
const labels={planned:"Chưa chuẩn bị",prepared:"Đã chuẩn bị yêu cầu",cancelled:"Đã hủy"};
const aiLabels={queued:'Đang xếp hàng',running:'AI đang xử lý',waiting_web:'Chờ kết quả',error:'Lỗi AI',needs_review:'Chưa đạt kiểm duyệt',cancelled:'Đã hủy tác vụ',done:'Chờ duyệt'};
function planLabel(p){if(p.status==='cancelled')return labels.cancelled;if(p.plan_stale)return 'Yêu cầu đã đổi · cần tạo lại';if(p.ai_status==='done')return {draft:'Chờ duyệt',approved:'Đã duyệt',published:'Đã đăng',cancelled:'Đã hủy bài'}[p.post_status]||'Đã tạo';return aiLabels[p.ai_status]||labels[p.status]||p.status;}
const api=(...args)=>window.facebookLocal(...args);
let scope;
let owner,week,types=[],slots=[],items=[],attachments=[],editingPlan=null,editingType=null,busy=false;
let workflowValues={};
let weeklyDirty=false;
const sharedSlugs=new Set(['material','mistake','challenge','curiosity','recap']);
function n(tag,text="",cls=""){const e=document.createElement(tag);e.textContent=text;if(cls)e.className=cls;return e;}
function button(parent,label,fn,cls="secondary"){const el=n("button",label,cls);el.type="button";el.addEventListener("click",()=>perform(fn));parent.append(el);return el;}
function status(message,error=false,id="plannerStatus"){const box=$(id);box.textContent=message;box.className=error?"error":"muted";}
async function perform(fn,id="plannerStatus"){if(busy)return;busy=true;try{await fn();}catch(e){status(e.message||String(e),true,id);}finally{busy=false;}}
function dataResult(response){if(response.error)throw response.error;return response.data;}
function todayKey(){return new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Ho_Chi_Minh",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());}
function addDays(value,count){const d=new Date(value+"T12:00:00Z");d.setUTCDate(d.getUTCDate()+count);return d.toISOString().slice(0,10);}
function monday(value){const d=new Date(value+"T12:00:00Z");return addDays(value,-((d.getUTCDay()+6)%7));}
function humanDate(value){return value.split("-").reverse().join("/");}
function getType(id){return types.find(t=>t.id===id);}
function fillTypes(select,selected,includeInactive=false){
 select.replaceChildren();
 for(const t of types.filter(t=>t.active||t.id===selected||includeInactive)){
  const o=n("option",t.name+(t.active?"":" (đã tắt)"));o.value=t.id;select.append(o);
 }
 if(selected)select.value=selected;
}
async function loadWeek(){
 $("plannerWeek").value=week;
 status("Đang tải kế hoạch...");
 const response=await api("week?week="+encodeURIComponent(week));
 ({types,slots,items,attachments,scope}=response);
 $("weeklyTopic").value=scope.topic;$("weeklyGrade").value=scope.grade;
 $("weeklySource").textContent=scope.lesson_date?"Bài đã ghi nhận ngày "+humanDate(scope.lesson_date):"Chưa có bài Toán mới phù hợp. Có thể nhập tay.";
 if(response.warning)$("weeklySource").textContent+=" · "+response.warning;
 $("plannerWeekTitle").textContent=humanDate(week)+" – "+humanDate(addDays(week,6));
 renderWeeklyEditor();renderTypes();renderTemplate();weeklyDirty=false;status("");
}
function field(parent,label,tag,value='',attrs={}){const wrapper=n('label',label),input=n(tag);Object.assign(input,attrs);input.value=value;wrapper.append(input);parent.append(wrapper);return input;}
function weeklyStatus(){const count=$('weeklyEditor').querySelectorAll('.weekly-select:checked:not(:disabled)').length;$('weeklySelection').textContent=count+' bài được chọn · AI chỉ bắt đầu khi lưu.';}
function scheduleStatus(p,selected=true){
 if(!selected&&p.post_status!=='published')return {label:'Bỏ qua',state:'skipped'};
 if(p.weekly_error||p.ai_status==='error'||p.ai_status==='needs_review')return {label:p.weekly_pending?'Đang chờ tài liệu':'Cần kiểm tra',state:'error'};
 if(p.weekly_pending)return {label:'Đang chờ AI',state:'queued'};
 return {label:planLabel(p),state:p.post_status||p.ai_status||p.status};
}
function scheduleButton(p,type){
 const card=n('button','','schedule-post');card.type='button';card.style.setProperty('--post-color',type?.color||'#185aa5');
 const name=n('span',type?.name||'Bài đăng','schedule-name'),time=n('span',p.publish_time.slice(0,5),'schedule-time'),label=n('span','','schedule-status');card.append(name,time,label);
 function refresh(selected=true,value=p.publish_time){const state=scheduleStatus(p,selected);label.textContent=state.label;card.dataset.state=state.state;time.textContent=value.slice(0,5);}
 refresh(p.weekly_selected!==false);return {card,refresh};
}
function renderWeeklyEditor(){
 const box=$('weeklyEditor');box.replaceChildren();
 for(let i=0;i<7;i++){
  const date=addDays(week,i),day=n('section','','week-day'+(date===todayKey()?' today':'')),heading=n('div','','week-day-heading'),rows=n('div','','week-day-posts');
  heading.append(n('span',days[i],'week-day-title'),n('span',humanDate(date).slice(0,5)));day.append(heading,rows);
  const plans=items.filter(p=>p.plan_date===date).sort((a,b)=>a.publish_time.localeCompare(b.publish_time));
  if(!plans.length)rows.append(n('span','—','schedule-empty'));
  for(const p of plans){const type=getType(p.type_id);if(p.slot_id)rows.append(renderWeeklyPost(p,type));else{const {card}=scheduleButton(p,type);card.onclick=()=>openExtra(p);rows.append(card);}}
  box.append(day);
 }
 weeklyStatus();
}
function renderWeeklyPost(p,type){
 const published=p.post_status==='published',row=n('article','','weekly-row');row.dataset.id=p.id;
 const {card,refresh}=scheduleButton(p,type);row.append(card);
 const dialog=n('dialog','','planner-dialog weekly-detail');const head=n('div','','detail-head'),heading=n('div');heading.append(n('h2',type.name),n('p',humanDate(p.plan_date)+' · '+p.publish_time.slice(0,5),'muted'));head.append(heading);button(head,'Đóng',()=>dialog.close());dialog.append(head);
 const content=n('div','','detail-content'),switches=n('div','','detail-switch'),request=n('div'),result=n('div');let resultLoaded=false;
 const requestTab=n('button','Yêu cầu');requestTab.type='button';const postTab=n('button','Bài đã tạo');postTab.type='button';switches.append(requestTab,postTab);content.append(switches,request,result);dialog.append(content);
 function selectTab(showResult){request.hidden=showResult;result.hidden=!showResult;const footer=dialog.querySelector('.detail-footer');if(footer)footer.hidden=showResult||p.post_status==='published';requestTab.classList.toggle('active',!showResult);postTab.classList.toggle('active',showResult);requestTab.setAttribute('aria-pressed',String(!showResult));postTab.setAttribute('aria-pressed',String(showResult));if(showResult&&!resultLoaded){resultLoaded=true;if(p.post_id)void window.showFacebookPostDetail(result,p.post_id);else result.replaceChildren(n('p',p.weekly_pending?'Bài đang chờ AI xử lý.':'Chưa có nội dung được tạo.','muted'));}}
 requestTab.onclick=()=>selectTab(false);postTab.onclick=()=>selectTab(true);
 const checked=n('input');checked.type='checkbox';checked.className='weekly-select';checked.checked=!published&&p.status!=='cancelled'&&p.weekly_selected!==false;checked.disabled=published||!type.active;const selectLabel=n('label','','planner-check');selectLabel.append(checked,n('span','Tạo bài trong tuần này'));if(!published&&type.active)request.append(selectLabel);
 if(!['material','mistake','challenge','method'].includes(type.slug)){const defaults=n('div','','default-request');defaults.append(n('strong','Yêu cầu mặc định'),n('p',type.generation_prompt),n('p',type.output_format,'muted'));request.append(defaults);}
 if(p.weekly_error||p.ai_error&&p.ai_status!=='cancelled')request.append(n('p',p.weekly_error||p.ai_error,'error'));
 if(published||!type.active){if(p.instruction)request.append(n('h3','Yêu cầu đã lưu'),n('p',p.instruction));if(p.reference_links)request.append(n('h3','Nguồn tham khảo'),n('p',p.reference_links));for(const [key,label] of window.FacebookWorkflows.fields[type.slug]||[]){if(p.editorial_details?.[key])request.append(n('p',label+': '+p.editorial_details[key]));}}
 if(!published&&type.active){
  const fields=n('div');
  if(type.slug==='material'){
   field(fields,'Yêu cầu tài liệu','textarea',window.FacebookWorkflows.materialRequest(p),{className:'weekly-instruction',rows:3,placeholder:window.FacebookWorkflows.materialDefault,maxLength:12000});
   fields.append(n('p','AI tự chọn cấu trúc, dạng bài, số câu và độ khó. Có thể nhập chuyên đề hoặc đề luyện tập khác ngay tại đây.','muted'));
  }else if(type.slug==='mistake'){
   field(fields,'Yêu cầu','textarea',window.FacebookWorkflows.mistakeRequest(p),{className:'weekly-instruction',rows:3,placeholder:window.FacebookWorkflows.mistakeDefault,maxLength:12000});
  }else if(type.slug==='challenge'){
   field(fields,'Yêu cầu','textarea',window.FacebookWorkflows.challengeRequest(p),{className:'weekly-instruction',rows:3,placeholder:window.FacebookWorkflows.challengeDefault,maxLength:12000});
  }else if(type.slug==='method'){
   field(fields,'Yêu cầu','textarea',window.FacebookWorkflows.methodRequest(p),{className:'weekly-instruction',rows:3,placeholder:window.FacebookWorkflows.methodDefault,maxLength:12000});
  }else{
   field(fields,'Giờ đăng dự kiến','input',p.publish_time.slice(0,5),{type:'time',className:'weekly-time',required:true});
   if(!sharedSlugs.has(type.slug))field(fields,'Chủ đề riêng (nếu có)','input',p.topic||'',{className:'weekly-topic'});
   field(fields,'Yêu cầu bổ sung','textarea',p.instruction||'',{className:'weekly-instruction',rows:3,placeholder:'Thêm yêu cầu cụ thể cho bài này'});
   field(fields,'Nguồn / liên kết tham khảo','textarea',p.reference_links||'',{className:'weekly-links',rows:2});
   appendWorkflow(fields,type,p.editorial_details||{});
  }
  field(fields,'Tài liệu kèm theo','input','',{type:'file',multiple:true,accept:'.pdf,.doc,.docx,.jpg,.jpeg,.png,.webp,.txt',className:'weekly-files'});
  const existing=n('div');for(const a of attachments.filter(a=>a.plan_id===p.id)){const line=n('div','','planner-attachment');line.append(n('span',a.file_name));button(line,'Tải xuống',()=>downloadFile(a));const remove=n('input');remove.type='checkbox';remove.dataset.removeAttachment=a.id;const removeLabel=n('label','','planner-check');removeLabel.append(remove,n('span','Gỡ khi lưu'));line.append(removeLabel);existing.append(line);}fields.append(existing);request.append(fields);
  const footer=n('div','','detail-footer');footer.append(n('p','Yêu cầu được lưu khi bạn nhấn nút tạo bài ở lịch tuần.','muted'));const done=n('button','Xong');done.type='button';done.onclick=()=>dialog.close();footer.append(done);dialog.append(footer);
  request.addEventListener('input',()=>refresh(checked.checked,fields.querySelector('.weekly-time')?.value||p.publish_time));
  result.addEventListener('facebook-post-status',event=>{p.post_status=event.detail.status;refresh(checked.checked);if(p.post_status==='published'){row.dataset.locked='true';checked.checked=false;checked.disabled=true;fields.hidden=true;selectLabel.hidden=true;footer.hidden=true;weeklyStatus();}});
 }
 card.onclick=()=>{dialog.showModal();resultLoaded=false;selectTab(Boolean(p.post_id));};
 row.openRequest=()=>{if(!dialog.open)dialog.showModal();selectTab(false);};
 row.append(dialog);refresh(published||checked.checked);return row;
}
async function saveWeekly(){
 const grade=$('weeklyGrade').value,topic=$('weeklyTopic').value.trim();if(!grade||!topic){(grade?$('weeklyTopic'):$('weeklyGrade')).focus();throw Error('Cần chọn khối và nhập chuyên đề.');}
 const rows=[...$('weeklyEditor').querySelectorAll('.weekly-row')].filter(row=>row.dataset.locked!=='true'&&row.querySelector('.weekly-instruction'));
 for(const row of rows){const invalid=[...row.querySelectorAll('input,select,textarea')].find(input=>!input.checkValidity());if(invalid){row.openRequest();invalid.reportValidity();return;}}
 const updates=rows.map(row=>{const p=items.find(item=>item.id===row.dataset.id),get=selector=>row.querySelector(selector)?.value||'',files=[...row.querySelector('.weekly-files').files];
  for(const f of files)if(!mime(f)||f.size<=0||f.size>20*1024*1024)throw Error('Tệp không hợp lệ hoặc vượt 20 MB: '+f.name);
  const slug=getType(p.type_id)?.slug,material=slug==='material',simple=['mistake','challenge','method'].includes(slug),instruction=get('.weekly-instruction').trim();
  const keepLegacy=material&&p.material_spec&&p.material_spec.mode!=='natural'&&p.ai_status&&instruction===window.FacebookWorkflows.materialRequest(p);
  const material_spec=material?(keepLegacy?p.material_spec:{mode:'natural'}):undefined;
  const request=material?(keepLegacy?p.instruction:instruction||window.FacebookWorkflows.materialDefault):simple?instruction||window.FacebookWorkflows[slug+'Default']:instruction;
  return {p,files,remove:[...row.querySelectorAll('[data-remove-attachment]:checked')].map(input=>input.dataset.removeAttachment),change:{id:p.id,updated_at:p.updated_at,selected:row.querySelector('.weekly-select').checked,topic:get('.weekly-topic'),instruction:request,reference_links:material||simple?p.reference_links||'':get('.weekly-links'),publish_time:get('.weekly-time')||p.publish_time.slice(0,5),editorial_details:keepLegacy?p.editorial_details:readWorkflow(row),material_spec}};
 });
 const controls=[...$('weeklyForm').querySelectorAll('input,select,textarea,button')].filter(el=>!el.disabled);controls.forEach(el=>el.disabled=true);
 try{
  status('Đang lưu yêu cầu và tài liệu trên laptop...');$('weeklySelection').textContent='Đang lưu, vui lòng chờ...';
  for(const entry of updates){for(const id of entry.remove){await api('remove-file',{id});attachments=attachments.filter(a=>a.id!==id);$('weeklyEditor').querySelector('[data-remove-attachment="'+id+'"]')?.closest('.planner-attachment')?.remove();}await uploadFiles(entry.p,entry.files);}
  await api('weekly-plan',{id:week,grade,topic,previous_topic:scope.topic,previous_grade:scope.grade,plans:updates.map(entry=>entry.change)});
  await loadWeek();status('Đã lưu kế hoạch. AI sẽ tạo các bài đã chọn lần lượt.');$('weeklySelection').textContent='Đã lưu. Xem tiến độ trong mục AI & tài liệu.';
 }catch(e){$('weeklySelection').textContent=e.message;throw e;}finally{controls.forEach(el=>el.disabled=false);}
}
function renderTypes(){
 const box=$("contentTypeList");box.replaceChildren();
 for(const t of types){
  const card=n("article","","content-type-card");card.style.borderLeftColor=t.color;
  card.append(n("h3",t.name),n("p",t.description),n("p","Sản phẩm: "+t.output_format,"muted"),n("p",t.active?"Đang sử dụng":"Đã tắt","muted"));
  button(card,"Chỉnh sửa loại bài",()=>openType(t));box.append(card);
 }
}
function renderTemplate(){
 const box=$("weeklyTemplate");box.replaceChildren();
 for(const slot of slots){
  const row=n("div","","template-row");row.dataset.id=slot.id;
  const select=n("select","","type-select");fillTypes(select,slot.type_id);
  const time=n("input");time.type="time";time.value=slot.publish_time.slice(0,5);time.required=true;
  const checkbox=n("input");checkbox.type="checkbox";checkbox.checked=slot.enabled;
  const label=n("label","Bật");label.append(checkbox);
  row.append(n("strong",days[slot.weekday-1]),select,time,label);box.append(row);
 }
}
function switchView(key){
 for(const [name,id,tab] of [["planner","plannerWorkspace","plannerTab"],["types","typesWorkspace","typeTab"],["draft","draftWorkspace","draftTab"],["jobs","jobsWorkspace","jobTab"]]){
  $(id).hidden=key!==name;$(tab).classList.toggle("active",key===name);
 }
}
function openExtra(item,date){
 if(weeklyDirty){if(!confirm('Bạn có thay đổi yêu cầu tuần chưa lưu. Bỏ thay đổi để mở bài phát sinh?'))return;void perform(async()=>{await loadWeek();openPlan(item?items.find(p=>p.id===item.id):null,date);});return;}
 openPlan(item,date);
}
function openPlan(item,date){
 editingPlan=item;
 $("extraPostDetail").hidden=true;$("extraPostDetail").replaceChildren();$("showExtraPost").hidden=!item?.post_id;
 $("planDialogTitle").textContent=item?"Yêu cầu cho "+humanDate(item.plan_date):"Thêm bài phát sinh";
 fillTypes($("planType"),item?.type_id||types.find(t=>t.slug==="mindup")?.id);
 $("planDate").value=item?.plan_date||date||todayKey();
 $("planDate").disabled=!!item?.slot_id;
 $("planTime").value=(item?.publish_time||"20:30").slice(0,5);
 $("planTopic").value=item?.topic||"";$("planInstruction").value=item?.instruction||"";$("planLinks").value=item?.reference_links||"";
 workflowValues=item?.editorial_details||{};renderWorkflow();
 if(getType($("planType").value)?.slug==='material')$("planInstruction").value=window.FacebookWorkflows.materialRequest(item||{});
 if(getType($("planType").value)?.slug==='mistake')$("planInstruction").value=window.FacebookWorkflows.mistakeRequest(item||{});
 if(getType($("planType").value)?.slug==='challenge')$("planInstruction").value=window.FacebookWorkflows.challengeRequest(item||{});
 if(getType($("planType").value)?.slug==='method')$("planInstruction").value=window.FacebookWorkflows.methodRequest(item||{});
 $("planFiles").value="";$("planPromptPreview").hidden=true;$("planPromptPreview").value="";$("cancelPlanTask").hidden=!item;
 $("cancelPlanTask").textContent=item?.status==="cancelled"?"Khôi phục bài":"Hủy bài trong lịch";
 renderAttachments();status("",false,"planDialogStatus");$("planDialog").showModal();
}
function renderWorkflow(){const box=$("planWorkflowFields"),type=getType($("planType").value),material=type?.slug==='material',simple=['mistake','challenge','method'].includes(type?.slug);box.replaceChildren();
 for(const id of ['planTopic','planLinks']){$(id).hidden=material||simple;document.querySelector('label[for="'+id+'"]').hidden=material||simple;}
 $('planInstructionLabel').textContent=material?'Yêu cầu tài liệu':simple?'Yêu cầu':'Yêu cầu bổ sung cho hôm đó';
 if(material||simple){if(!$('planInstruction').value.trim())$('planInstruction').value=window.FacebookWorkflows[type.slug+'Default'];}
 else appendWorkflow(box,type,workflowValues);
}
function appendWorkflow(box,type,values){
 const definitions=window.FacebookWorkflows.fields[type?.slug]||[];
 for(const [key,label,kind,options] of definitions){const wrapper=n('label',label),input=n(kind==='textarea'?'textarea':kind==='select'?'select':'input');input.dataset.workflowKey=key;
  if(kind==='select'){for(const [value,text] of options){const option=n('option',text);option.value=value;input.append(option);}input.value=values[key]||options[0][0];}
  else if(kind==='checkbox'){input.type='checkbox';input.checked=values[key]===true;wrapper.className='planner-check';}
  else{if(kind==='text')input.type='text';else input.rows=3;input.value=values[key]||'';}
  wrapper.append(input);box.append(wrapper);
 }
}
function readWorkflow(box=$('planWorkflowFields')){return Object.fromEntries([...box.querySelectorAll('[data-workflow-key]')].map(input=>[input.dataset.workflowKey,input.type==='checkbox'?input.checked:input.value]));}
function renderAttachments(){
 const box=$("planAttachmentList");box.replaceChildren();
 for(const a of attachments.filter(a=>a.plan_id===editingPlan?.id)){
  const row=n("div","","planner-attachment");row.append(n("span",a.file_name+" · "+Math.ceil(a.file_size/1024)+" KB"));
  button(row,"Tải xuống",()=>downloadFile(a));
  button(row,"Gỡ",async()=>{
    if(!confirm("Gỡ tài liệu "+a.file_name+" khỏi yêu cầu này?"))return;
    await api("remove-file",{id:a.id});
    attachments=attachments.filter(x=>x.id!==a.id);renderAttachments();
  });box.append(row);
 }
}
async function downloadFile(a){
 const blob=await api("file?id="+encodeURIComponent(a.id));
 const url=URL.createObjectURL(blob),link=n("a");link.href=url;link.download=a.file_name;link.click();setTimeout(()=>URL.revokeObjectURL(url),10000);
}
function mime(file){
 const ext=file.name.split(".").pop().toLowerCase();
 return ({pdf:"application/pdf",doc:"application/msword",docx:"application/vnd.openxmlformats-officedocument.wordprocessingml.document",jpg:"image/jpeg",jpeg:"image/jpeg",png:"image/png",webp:"image/webp",txt:"text/plain"})[ext]||"";
}
async function uploadFiles(item,files){
 for(const file of files){
  const type=mime(file);
  if(!type||file.size<=0||file.size>20*1024*1024)throw Error("Tệp không hợp lệ hoặc vượt 20 MB: "+file.name);
  const attachment=await api("upload?plan="+encodeURIComponent(item.id)+"&name="+encodeURIComponent(file.name),new Blob([file],{type}),true);
  attachments.push(attachment);
 }
}
async function savePlan(){
 const fields={type_id:$("planType").value,plan_date:$("planDate").value,publish_time:$("planTime").value,topic:$("planTopic").value.trim(),instruction:$("planInstruction").value.trim(),reference_links:$("planLinks").value.trim(),editorial_details:readWorkflow(),status:editingPlan?.status==="cancelled"?"cancelled":"planned",updated_at:new Date().toISOString()};
 if(getType(fields.type_id)?.slug==='material'){fields.material_spec={mode:'natural'};fields.instruction=fields.instruction||window.FacebookWorkflows.materialDefault;}
 if(getType(fields.type_id)?.slug==='mistake')fields.instruction=fields.instruction||window.FacebookWorkflows.mistakeDefault;
 if(getType(fields.type_id)?.slug==='challenge')fields.instruction=fields.instruction||window.FacebookWorkflows.challengeDefault;
 if(getType(fields.type_id)?.slug==='method')fields.instruction=fields.instruction||window.FacebookWorkflows.methodDefault;
 if(!fields.type_id||!fields.plan_date||!fields.publish_time)throw Error("Cần loại bài, ngày và giờ.");
 const files=[...$("planFiles").files];
 // Validate all files before changing the plan.
 for(const f of files)if(!mime(f)||f.size<=0||f.size>20*1024*1024)throw Error("Tệp không hợp lệ: "+f.name);
 const saved=await api("plan",{...fields,id:editingPlan?.id,updated_at:editingPlan?.updated_at});
 editingPlan=saved;
 await uploadFiles(saved,files);
 $("planFiles").value="";renderAttachments();
 status("Đã lưu yêu cầu và tài liệu.",false,"planDialogStatus");
 return saved;
}
async function preparePrompt(){
 const saved=await savePlan();
 if(saved.status==="cancelled")throw Error("Khôi phục bài trước khi chuẩn bị yêu cầu.");
 const type=getType(saved.type_id);
 const files=attachments.filter(a=>a.plan_id===saved.id);
 const context=await api("context?id="+encodeURIComponent(saved.id));
 const prompt=["NHIỆM VỤ CHATGPT – Facebook cá nhân thầy Trần Đắc Dương, MindUp",
  "Ngày dự kiến: "+humanDate(saved.plan_date)+" "+saved.publish_time.slice(0,5)+" (giờ Việt Nam)",
  "Loại bài: "+type.name,"Sản phẩm: "+type.output_format,"Nguồn: "+type.source_guide,
  "Chủ đề: "+(saved.topic||context.scope?.topic||"Tự đề xuất phù hợp tiến độ học, cần giải thích căn cứ"),
  "Chuyên đề tuần: "+(scope?.grade||"")+" "+(scope?.topic||"Chưa xác định"),
  "Lịch sử bài và chủ đề để kiểm tra trùng lặp (câu chữ, ý nghĩa, chủ đề, tác giả, nguồn và ảnh): "+JSON.stringify(context),
  "Yêu cầu riêng: "+(saved.instruction||"Không có"),"Liên kết: "+(saved.reference_links||"Không có"),
  "Chi tiết theo loại bài: "+JSON.stringify(saved.editorial_details||{}),
  "Tài liệu phải được người dùng đính kèm trong ChatGPT: "+(files.map(a=>a.file_name).join(", ")||"Không có"),
  "Vòng tạo nội dung: "+type.generation_prompt,
  "Vòng phản biện độc lập và chỉnh sửa: "+type.review_prompt,
  "Nguyên tắc chân thực: xác minh nguồn và dữ kiện; không tự dựng chuyện, lời nhận xét, thành tích hay ảnh thật. Khi thiếu dữ kiện, hỏi lại. ChatGPT tự nghiên cứu, tạo sản phẩm, phản biện và chỉnh sửa tới khi đạt yêu cầu. Trả bản hoàn chỉnh cùng nguồn và các điểm cần giáo viên xác nhận; tuyệt đối không đăng trước khi được duyệt."
 ].join("\n\n");
 $("planPromptPreview").value=prompt;$("planPromptPreview").hidden=false;
 let copied=false;try{await navigator.clipboard.writeText(prompt);copied=true;}catch{}
 editingPlan=await api("plan",{id:saved.id,status:"prepared",updated_at:saved.updated_at});
 status(copied?"Đã sao chép yêu cầu. Mở ChatGPT Web và đính kèm các tệp đã chọn để gửi.":"Yêu cầu đã chuẩn bị bên dưới. Chọn và sao chép khi cần.",false,"planDialogStatus");
 await loadWeek();
}
function openType(t){
 editingType=t;$("typeDialogTitle").textContent=t?"Chỉnh sửa loại bài":"Thêm loại bài";
 for(const [id,key] of [["typeName","name"],["typeDescription","description"],["typeFormat","output_format"],["typeSource","source_guide"],["typeGenerate","generation_prompt"],["typeReview","review_prompt"]])$(id).value=t?.[key]||"";
 $("typeColor").value=t?.color||"#185ba9";$("typeActive").checked=t?.active??true;
 status("",false,"typeDialogStatus");$("typeDialog").showModal();
}
async function saveType(){
 const fields={name:$("typeName").value.trim(),description:$("typeDescription").value.trim(),output_format:$("typeFormat").value.trim(),source_guide:$("typeSource").value.trim(),generation_prompt:$("typeGenerate").value.trim(),review_prompt:$("typeReview").value.trim(),color:$("typeColor").value,active:$("typeActive").checked};
 if(!fields.name)throw Error("Cần tên loại bài.");
 await api("type",{...fields,id:editingType?.id});
 $("typeDialog").close();await loadWeek();status("Đã lưu loại bài.");
}
async function saveTemplate(){
 const list=[...$("weeklyTemplate").querySelectorAll(".template-row")].map(row=>({id:row.dataset.id,type_id:row.querySelector("select").value,publish_time:row.querySelector("input[type=time]").value,enabled:row.querySelector("input[type=checkbox]").checked}));
 await api("slots",list);
 await loadWeek();status("Đã lưu lịch mẫu cho các tuần mới.");
}
function bind(){
 $("planType").addEventListener("change",()=>{workflowValues={};renderWorkflow();});
 $('weeklyForm').addEventListener('input',()=>{weeklyDirty=true;weeklyStatus();});
  $('weeklyForm').addEventListener('submit',e=>{e.preventDefault();void perform(saveWeekly);});
 const changeWeek=async(next)=>{if(weeklyDirty&&!confirm('Bạn có thay đổi chưa lưu. Chuyển tuần và bỏ thay đổi?')){$('plannerWeek').value=week;return;}week=next;await loadWeek();};
 $("plannerTab").addEventListener("click",()=>{switchView("planner");if(!weeklyDirty)void perform(loadWeek);});
 $("typeTab").addEventListener("click",()=>{if(weeklyDirty&&!confirm('Bạn có thay đổi yêu cầu tuần chưa lưu. Bỏ thay đổi để mở cài đặt?'))return;weeklyDirty=false;switchView("types");});
 $("draftTab").addEventListener("click",()=>switchView("draft"));
 $("jobTab").addEventListener("click",()=>switchView("jobs"));
 $("enqueuePlan").addEventListener("click",()=>perform(async()=>{const saved=await savePlan();const type=getType(saved.type_id);if(type.slug==='material'){await window.openMaterialJob(saved,scope);return;}const job=await api('job',{plan_id:saved.id});status('Đã xếp hàng AI. Theo dõi trong mục AI & tài liệu.',false,'planDialogStatus');},'planDialogStatus'));
 $("plannerPrev").addEventListener("click",()=>perform(()=>changeWeek(addDays(week,-7))));
 $("plannerNext").addEventListener("click",()=>perform(()=>changeWeek(addDays(week,7))));
 $("plannerToday").addEventListener("click",()=>perform(()=>changeWeek(monday(todayKey()))));
 $('plannerRefresh').addEventListener('click',()=>perform(()=>changeWeek(week)));
 $("plannerWeek").addEventListener("change",()=>perform(async()=>{if($("plannerWeek").value)await changeWeek(monday($("plannerWeek").value));}));
 $("plannerAdd").addEventListener("click",()=>openExtra(null,week===monday(todayKey())?todayKey():week));
 $("showExtraPost").addEventListener("click",()=>{const container=$("extraPostDetail");container.hidden=false;void window.showFacebookPostDetail(container,editingPlan.post_id);});
 $("closePlanDialog").addEventListener("click",()=>{$("planDialog").close();void perform(loadWeek);});
 $("planForm").addEventListener("submit",e=>{e.preventDefault();void perform(savePlan,"planDialogStatus");});
 $("preparePlanPrompt").addEventListener("click",()=>perform(preparePrompt,"planDialogStatus"));
 $("cancelPlanTask").addEventListener("click",()=>perform(async()=>{
  if(!editingPlan)return;
  const next=editingPlan.status==="cancelled"?"planned":"cancelled";
  editingPlan=await api("plan",{id:editingPlan.id,status:next,updated_at:editingPlan.updated_at});$("planDialog").close();await loadWeek();
 },"planDialogStatus"));
 $("newContentType").addEventListener("click",()=>openType(null));
 $("closeTypeDialog").addEventListener("click",()=>$("typeDialog").close());
 $("typeForm").addEventListener("submit",e=>{e.preventDefault();void perform(saveType,"typeDialogStatus");});
 $("saveWeeklyTemplate").addEventListener("click",()=>perform(saveTemplate));
}
window.PersonalFacebookPlanner={materialContext(){return {grade:$('weeklyGrade').value,topic:$('weeklyTopic').value.trim()};},async init(userId){owner=userId;week=monday(todayKey());bind();switchView("planner");await perform(loadWeek);}};
})();
