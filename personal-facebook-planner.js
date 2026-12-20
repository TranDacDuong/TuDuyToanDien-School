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
 renderWeeklyEditor();renderWeek();renderTypes();renderTemplate();weeklyDirty=false;status("Đã tải kế hoạch tuần.");
}
function field(parent,label,tag,value='',attrs={}){const wrapper=n('label',label),input=n(tag);Object.assign(input,attrs);input.value=value;wrapper.append(input);parent.append(wrapper);return input;}
function weeklyStatus(){const count=$('weeklyEditor').querySelectorAll('.weekly-select:checked:not(:disabled)').length;$('weeklySelection').textContent=count+' bài được chọn · AI chỉ bắt đầu khi lưu.';}
function renderWeeklyEditor(){
 const box=$('weeklyEditor');box.replaceChildren();
 for(const p of items.filter(p=>p.slot_id).sort((a,b)=>a.plan_date.localeCompare(b.plan_date))){
  const type=getType(p.type_id),published=p.post_status==='published',row=n('article','','weekly-row');row.dataset.id=p.id;
  const header=n('div','','weekly-heading'),title=n('div');title.append(n('h3',days[(new Date(p.plan_date+'T12:00:00Z').getUTCDay()+6)%7]+' · '+type.name),n('span',p.weekly_pending?'Đang chờ tạo bài':planLabel(p),'badge'));
  const checked=n('input');checked.type='checkbox';checked.className='weekly-select';checked.checked=!published&&p.status!=='cancelled'&&p.weekly_selected!==false;checked.disabled=published||!type.active;const selectLabel=n('label','','planner-check');selectLabel.append(checked,n('span','Tạo bài'));header.append(title,selectLabel);row.append(header);
  row.append(n('p',type.generation_prompt),n('p',type.output_format,'muted'));
  if(type.slug==='material')row.append(n('p',({topic:'Tài liệu chuyên đề',practice:'Đề luyện tập',review:'Đề ôn tập'}[p.editorial_details?.focus]||'Tài liệu chuyên đề')+' · '+(p.material_spec?.count??6)+' câu · '+(p.material_spec?.duration??45)+' phút','muted'));
  if(p.weekly_error||p.ai_error&&p.ai_status!=='cancelled')row.append(n('p',p.weekly_error||p.ai_error,'error'));
  if(p.post_id)button(row,'Xem bài đã tạo',()=>window.openFacebookPost(p.post_id,p.post_status));
  if(!published&&type.active){
   const details=n('details');details.append(n('summary','Chỉnh sửa yêu cầu & tài liệu'));
   field(details,'Giờ đăng dự kiến','input',p.publish_time.slice(0,5),{type:'time',className:'weekly-time',required:true});
   if(!sharedSlugs.has(type.slug))field(details,'Chủ đề riêng (nếu có)','input',p.topic||'',{className:'weekly-topic'});
   field(details,'Yêu cầu bổ sung','textarea',p.instruction||'',{className:'weekly-instruction',rows:3,placeholder:'Thêm yêu cầu cụ thể cho bài này'});
   field(details,'Nguồn / liên kết tham khảo','textarea',p.reference_links||'',{className:'weekly-links',rows:2});
   appendWorkflow(details,type,p.editorial_details||{});
   if(type.slug==='material'){
    const spec=p.material_spec||{},grid=n('div','','planner-form-grid');
    field(grid,'Số câu','input',spec.count??6,{type:'number',min:'3',max:'20',required:true,className:'weekly-count'});
    field(grid,'Thời lượng (phút)','input',spec.duration??45,{type:'number',min:'15',max:'180',required:true,className:'weekly-duration'});details.append(grid);
    field(details,'Bộ sách / chương trình','input',spec.series||'',{className:'weekly-series'});
    field(details,'Độ khó','input',spec.level||'Nhận biết, thông hiểu, vận dụng và vận dụng cao',{className:'weekly-level'});
   }
   field(details,'Tài liệu kèm theo','input','',{type:'file',multiple:true,accept:'.pdf,.doc,.docx,.jpg,.jpeg,.png,.webp,.txt',className:'weekly-files'});
   const existing=n('div');for(const a of attachments.filter(a=>a.plan_id===p.id)){const line=n('div','','planner-attachment');line.append(n('span',a.file_name));button(line,'Tải xuống',()=>downloadFile(a));const remove=n('input');remove.type='checkbox';remove.dataset.removeAttachment=a.id;const removeLabel=n('label','','planner-check');removeLabel.append(remove,n('span','Gỡ khi lưu'));line.append(removeLabel);existing.append(line);}details.append(existing);
   row.append(details);
  }
  box.append(row);
 }
 weeklyStatus();
}
async function saveWeekly(){
 const grade=$('weeklyGrade').value,topic=$('weeklyTopic').value.trim();if(!grade||!topic)throw Error('Cần chọn khối và nhập chuyên đề.');
 const rows=[...$('weeklyEditor').querySelectorAll('.weekly-row')].filter(row=>row.querySelector('.weekly-instruction'));
 const updates=rows.map(row=>{const p=items.find(item=>item.id===row.dataset.id),get=selector=>row.querySelector(selector)?.value||'',files=[...row.querySelector('.weekly-files').files];
  for(const f of files)if(!mime(f)||f.size<=0||f.size>20*1024*1024)throw Error('Tệp không hợp lệ hoặc vượt 20 MB: '+f.name);
  const material_spec=row.querySelector('.weekly-count')?{grade,count:Number(get('.weekly-count')),duration:Number(get('.weekly-duration')),series:get('.weekly-series'),level:get('.weekly-level')}:undefined;
  return {p,files,remove:[...row.querySelectorAll('[data-remove-attachment]:checked')].map(input=>input.dataset.removeAttachment),change:{id:p.id,updated_at:p.updated_at,selected:row.querySelector('.weekly-select').checked,topic:get('.weekly-topic'),instruction:get('.weekly-instruction'),reference_links:get('.weekly-links'),publish_time:get('.weekly-time'),editorial_details:readWorkflow(row),material_spec}};
 });
 const controls=[...$('weeklyForm').querySelectorAll('input,select,textarea,button')].filter(el=>!el.disabled);controls.forEach(el=>el.disabled=true);
 try{
  status('Đang lưu yêu cầu và tài liệu trên laptop...');$('weeklySelection').textContent='Đang lưu, vui lòng chờ...';
  for(const entry of updates){for(const id of entry.remove){await api('remove-file',{id});attachments=attachments.filter(a=>a.id!==id);$('weeklyEditor').querySelector('[data-remove-attachment="'+id+'"]')?.closest('.planner-attachment')?.remove();}await uploadFiles(entry.p,entry.files);}
  await api('weekly-plan',{id:week,grade,topic,previous_topic:scope.topic,previous_grade:scope.grade,plans:updates.map(entry=>entry.change)});
  await loadWeek();status('Đã lưu kế hoạch. AI sẽ tạo các bài đã chọn lần lượt.');$('weeklySelection').textContent='Đã lưu. Xem tiến độ trong mục AI & tài liệu.';
 }catch(e){$('weeklySelection').textContent=e.message;throw e;}finally{controls.forEach(el=>el.disabled=false);}
}
function renderWeek(){
 const calendar=$("plannerCalendar");calendar.replaceChildren();$('weeklyExtra').hidden=!items.some(p=>!p.slot_id);
 for(let i=0;i<7;i++){
  const date=addDays(week,i),cell=n("div","","planner-day"+(date===todayKey()?" today":""));
  cell.append(n("h3",days[i]+" · "+humanDate(date).slice(0,5)));
  const rows=items.filter(p=>p.plan_date===date&&!p.slot_id);if(!rows.length)continue;
  for(const p of rows){
   const type=getType(p.type_id),card=n("article","","planner-card "+p.status);
   card.style.borderLeftColor=type?.color||"#185ba9";
   card.append(n("div",(p.publish_time||"").slice(0,5)+" · "+(type?.name||"Loại bài"),"muted"),
    n("h4",p.topic||(["material","mistake","challenge","recap"].includes(type?.slug)?scope?.topic:"")||type?.description||"Chưa chọn chủ đề"),
    n("span",planLabel(p),"badge"));
   const count=attachments.filter(a=>a.plan_id===p.id).length;
   if(count)card.append(n("p",count+" tài liệu kèm theo"));
   if(p.instruction)card.append(n("p","Có yêu cầu bổ sung","planner-brief"));
   if(p.ai_error&&p.ai_status!=='cancelled')card.append(n('p',p.ai_error,'error'));
   if(p.post_id)button(card,'Xem bài',()=>window.openFacebookPost(p.post_id,p.post_status));
   button(card,p.status==="cancelled"?"Xem / khôi phục":"Mở yêu cầu",()=>openPlan(p));
   cell.append(card);
  }
  button(cell,"+ Thêm",()=>openPlan(null,date));
  calendar.append(cell);
 }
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
function openPlan(item,date){
 editingPlan=item;
 $("planDialogTitle").textContent=item?"Yêu cầu cho "+humanDate(item.plan_date):"Thêm bài phát sinh";
 fillTypes($("planType"),item?.type_id||types.find(t=>t.slug==="mindup")?.id);
 $("planDate").value=item?.plan_date||date||todayKey();
 $("planDate").disabled=!!item?.slot_id;
 $("planTime").value=(item?.publish_time||"20:30").slice(0,5);
 $("planTopic").value=item?.topic||"";$("planInstruction").value=item?.instruction||"";$("planLinks").value=item?.reference_links||"";
 workflowValues=item?.editorial_details||{};renderWorkflow();
 $("planFiles").value="";$("planPromptPreview").hidden=true;$("planPromptPreview").value="";$("cancelPlanTask").hidden=!item;
 $("cancelPlanTask").textContent=item?.status==="cancelled"?"Khôi phục bài":"Hủy bài trong lịch";
 renderAttachments();status("",false,"planDialogStatus");$("planDialog").showModal();
}
function renderWorkflow(){const box=$("planWorkflowFields");box.replaceChildren();appendWorkflow(box,getType($("planType").value),workflowValues);}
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
 $('weeklyForm').addEventListener('invalid',e=>{const details=e.target.closest('details');if(details)details.open=true;},true);
 $('weeklyForm').addEventListener('submit',e=>{e.preventDefault();void perform(saveWeekly);});
 const changeWeek=async(next)=>{if(weeklyDirty&&!confirm('Bạn có thay đổi chưa lưu. Chuyển tuần và bỏ thay đổi?')){$('plannerWeek').value=week;return;}week=next;await loadWeek();};
 $("plannerTab").addEventListener("click",()=>{switchView("planner");if(!weeklyDirty)void perform(loadWeek);});
 $("typeTab").addEventListener("click",()=>switchView("types"));
 $("draftTab").addEventListener("click",()=>switchView("draft"));
 $("jobTab").addEventListener("click",()=>switchView("jobs"));
 $("enqueuePlan").addEventListener("click",()=>perform(async()=>{const saved=await savePlan();const type=getType(saved.type_id);if(type.slug==='material'){await window.openMaterialJob(saved,scope);return;}const job=await api('job',{plan_id:saved.id});status('Đã xếp hàng AI. Theo dõi trong mục AI & tài liệu.',false,'planDialogStatus');},'planDialogStatus'));
 $("plannerPrev").addEventListener("click",()=>perform(()=>changeWeek(addDays(week,-7))));
 $("plannerNext").addEventListener("click",()=>perform(()=>changeWeek(addDays(week,7))));
 $("plannerToday").addEventListener("click",()=>perform(()=>changeWeek(monday(todayKey()))));
 $('plannerRefresh').addEventListener('click',()=>perform(()=>changeWeek(week)));
 $("plannerWeek").addEventListener("change",()=>perform(async()=>{if($("plannerWeek").value)await changeWeek(monday($("plannerWeek").value));}));
 $("plannerAdd").addEventListener("click",()=>openPlan(null,week===monday(todayKey())?todayKey():week));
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
window.PersonalFacebookPlanner={async init(userId){owner=userId;week=monday(todayKey());bind();switchView("planner");await perform(loadWeek);}};
})();
