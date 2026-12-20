(function(){
"use strict";
const $=id=>document.getElementById(id);
const days=["Thứ 2","Thứ 3","Thứ 4","Thứ 5","Thứ 6","Thứ 7","Chủ nhật"];
const labels={planned:"Chưa chuẩn bị",prepared:"Đã chuẩn bị yêu cầu",cancelled:"Đã hủy"};
const bucket="personal-fb-briefs";
let owner,week,types=[],slots=[],items=[],attachments=[],editingPlan=null,editingType=null,busy=false;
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
 dataResult(await sb.rpc("personal_fb_ensure_plan",{p_week:week}));
 const responses=await Promise.all([
  sb.from("personal_fb_content_types").select("*").order("name"),
  sb.from("personal_fb_weekly_slots").select("*").order("weekday"),
  sb.from("personal_fb_plan_items").select("*").gte("plan_date",week).lte("plan_date",addDays(week,6)).order("publish_time")
 ]);
 [types,slots,items]=responses.map(dataResult);
 attachments=items.length?dataResult(await sb.from("personal_fb_plan_attachments").select("*").in("plan_id",items.map(p=>p.id)).order("created_at")):[];
 $("plannerWeekTitle").textContent=humanDate(week)+" – "+humanDate(addDays(week,6));
 renderWeek();renderTypes();renderTemplate();status("Đã tải kế hoạch tuần.");
}
function renderWeek(){
 const calendar=$("plannerCalendar");calendar.replaceChildren();
 for(let i=0;i<7;i++){
  const date=addDays(week,i),cell=n("div","","planner-day"+(date===todayKey()?" today":""));
  cell.append(n("h3",days[i]+" · "+humanDate(date).slice(0,5)));
  const rows=items.filter(p=>p.plan_date===date);
  if(!rows.length)cell.append(n("p","Chưa có bài","muted"));
  for(const p of rows){
   const type=getType(p.type_id),card=n("article","","planner-card "+p.status);
   card.style.borderLeftColor=type?.color||"#185ba9";
   card.append(n("div",(p.publish_time||"").slice(0,5)+" · "+(type?.name||"Loại bài"),"muted"),
    n("h4",p.topic||type?.description||"Chưa chọn chủ đề"),
    n("span",labels[p.status]||p.status,"badge"));
   const count=attachments.filter(a=>a.plan_id===p.id).length;
   if(count)card.append(n("p",count+" tài liệu kèm theo"));
   if(p.instruction)card.append(n("p","Có yêu cầu bổ sung","planner-brief"));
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
 for(const [name,id,tab] of [["planner","plannerWorkspace","plannerTab"],["types","typesWorkspace","typeTab"],["draft","draftWorkspace","draftTab"]]){
  $(id).hidden=key!==name;$(tab).classList.toggle("active",key===name);
 }
}
function openPlan(item,date){
 editingPlan=item;
 $("planDialogTitle").textContent=item?"Yêu cầu cho "+humanDate(item.plan_date):"Thêm bài phát sinh";
 fillTypes($("planType"),item?.type_id||types.find(t=>t.slug==="mindup")?.id);
 $("planDate").value=item?.plan_date||date||todayKey();
 $("planDate").disabled=!!item?.slot_id;
 $("planTime").value=(item?.publish_time||"19:30").slice(0,5);
 $("planTopic").value=item?.topic||"";$("planInstruction").value=item?.instruction||"";$("planLinks").value=item?.reference_links||"";
 $("planFiles").value="";$("planPromptPreview").hidden=true;$("planPromptPreview").value="";$("cancelPlanTask").hidden=!item;
 $("cancelPlanTask").textContent=item?.status==="cancelled"?"Khôi phục bài":"Hủy bài trong lịch";
 renderAttachments();status("",false,"planDialogStatus");$("planDialog").showModal();
}
function renderAttachments(){
 const box=$("planAttachmentList");box.replaceChildren();
 for(const a of attachments.filter(a=>a.plan_id===editingPlan?.id)){
  const row=n("div","","planner-attachment");row.append(n("span",a.file_name+" · "+Math.ceil(a.file_size/1024)+" KB"));
  button(row,"Tải xuống",()=>downloadFile(a));
  button(row,"Gỡ",async()=>{
    if(!confirm("Gỡ tài liệu "+a.file_name+" khỏi yêu cầu này?"))return;
    dataResult(await sb.storage.from(bucket).remove([a.storage_path]));
    dataResult(await sb.from("personal_fb_plan_attachments").delete().eq("id",a.id));
    attachments=attachments.filter(x=>x.id!==a.id);renderAttachments();
  });box.append(row);
 }
}
async function downloadFile(a){
 const blob=dataResult(await sb.storage.from(bucket).download(a.storage_path));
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
  const storagePath=owner+"/"+item.id+"/"+crypto.randomUUID()+"."+file.name.split(".").pop().toLowerCase();
  dataResult(await sb.storage.from(bucket).upload(storagePath,file,{contentType:type,upsert:false}));
  const result=await sb.from("personal_fb_plan_attachments").insert({plan_id:item.id,storage_path:storagePath,file_name:file.name,mime_type:type,file_size:file.size}).select().single();
  if(result.error){await sb.storage.from(bucket).remove([storagePath]);throw result.error;}
  attachments.push(result.data);
 }
}
async function savePlan(){
 const fields={type_id:$("planType").value,plan_date:$("planDate").value,publish_time:$("planTime").value,topic:$("planTopic").value.trim(),instruction:$("planInstruction").value.trim(),reference_links:$("planLinks").value.trim(),status:editingPlan?.status==="cancelled"?"cancelled":"planned",updated_at:new Date().toISOString()};
 if(!fields.type_id||!fields.plan_date||!fields.publish_time)throw Error("Cần loại bài, ngày và giờ.");
 const files=[...$("planFiles").files];
 // Validate all files before changing the plan.
 for(const f of files)if(!mime(f)||f.size<=0||f.size>20*1024*1024)throw Error("Tệp không hợp lệ: "+f.name);
 const result=editingPlan?await sb.from("personal_fb_plan_items").update(fields).eq("id",editingPlan.id).eq("updated_at",editingPlan.updated_at).select().maybeSingle():await sb.from("personal_fb_plan_items").insert(fields).select().single();
 const saved=dataResult(result);
 if(!saved)throw Error("Kế hoạch đã được cập nhật trên máy khác. Hãy mở lại.");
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
 const prompt=["NHIỆM VỤ CHATGPT – Facebook cá nhân thầy Trần Đắc Dương, MindUp",
  "Ngày dự kiến: "+humanDate(saved.plan_date)+" "+saved.publish_time.slice(0,5)+" (giờ Việt Nam)",
  "Loại bài: "+type.name,"Sản phẩm: "+type.output_format,"Nguồn: "+type.source_guide,
  "Chủ đề: "+(saved.topic||"Tự đề xuất phù hợp tiến độ học, cần giải thích căn cứ"),
  "Yêu cầu riêng: "+(saved.instruction||"Không có"),"Liên kết: "+(saved.reference_links||"Không có"),
  "Tài liệu phải được người dùng đính kèm trong ChatGPT: "+(files.map(a=>a.file_name).join(", ")||"Không có"),
  "Vòng tạo nội dung: "+type.generation_prompt,
  "Vòng phản biện độc lập và chỉnh sửa: "+type.review_prompt,
  "Nguyên tắc chân thực: xác minh nguồn và dữ kiện; không tự dựng chuyện, lời nhận xét, thành tích hay ảnh thật. Khi thiếu dữ kiện, hỏi lại. ChatGPT tự nghiên cứu, tạo sản phẩm, phản biện và chỉnh sửa tới khi đạt yêu cầu. Trả bản hoàn chỉnh cùng nguồn và các điểm cần giáo viên xác nhận; tuyệt đối không đăng trước khi được duyệt."
 ].join("\n\n");
 $("planPromptPreview").value=prompt;$("planPromptPreview").hidden=false;
 let copied=false;try{await navigator.clipboard.writeText(prompt);copied=true;}catch{}
 const response=await sb.from("personal_fb_plan_items").update({status:"prepared",updated_at:new Date().toISOString()}).eq("id",saved.id).eq("updated_at",saved.updated_at).select().single();
 editingPlan=dataResult(response);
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
 dataResult(editingType?await sb.from("personal_fb_content_types").update(fields).eq("id",editingType.id):await sb.from("personal_fb_content_types").insert({...fields,slug:crypto.randomUUID()}));
 $("typeDialog").close();await loadWeek();status("Đã lưu loại bài.");
}
async function saveTemplate(){
 for(const row of $("weeklyTemplate").querySelectorAll(".template-row")){
  const fields={type_id:row.querySelector("select").value,publish_time:row.querySelector("input[type=time]").value,enabled:row.querySelector("input[type=checkbox]").checked};
  dataResult(await sb.from("personal_fb_weekly_slots").update(fields).eq("id",row.dataset.id));
 }
 await loadWeek();status("Đã lưu lịch mẫu cho các tuần mới.");
}
function bind(){
 $("plannerTab").addEventListener("click",()=>switchView("planner"));
 $("typeTab").addEventListener("click",()=>switchView("types"));
 $("draftTab").addEventListener("click",()=>switchView("draft"));
 $("plannerPrev").addEventListener("click",()=>perform(async()=>{week=addDays(week,-7);await loadWeek();}));
 $("plannerNext").addEventListener("click",()=>perform(async()=>{week=addDays(week,7);await loadWeek();}));
 $("plannerToday").addEventListener("click",()=>perform(async()=>{week=monday(todayKey());await loadWeek();}));
 $("plannerWeek").addEventListener("change",()=>perform(async()=>{if(!$("plannerWeek").value)return;week=monday($("plannerWeek").value);await loadWeek();}));
 $("plannerAdd").addEventListener("click",()=>openPlan(null,week));
 $("closePlanDialog").addEventListener("click",()=>{$("planDialog").close();void perform(loadWeek);});
 $("planForm").addEventListener("submit",e=>{e.preventDefault();void perform(savePlan,"planDialogStatus");});
 $("preparePlanPrompt").addEventListener("click",()=>perform(preparePrompt,"planDialogStatus"));
 $("cancelPlanTask").addEventListener("click",()=>perform(async()=>{
  if(!editingPlan)return;
  const next=editingPlan.status==="cancelled"?"planned":"cancelled";
  const r=await sb.from("personal_fb_plan_items").update({status:next,updated_at:new Date().toISOString()}).eq("id",editingPlan.id).eq("updated_at",editingPlan.updated_at).select().single();
  editingPlan=dataResult(r);$("planDialog").close();await loadWeek();
 },"planDialogStatus"));
 $("newContentType").addEventListener("click",()=>openType(null));
 $("closeTypeDialog").addEventListener("click",()=>$("typeDialog").close());
 $("typeForm").addEventListener("submit",e=>{e.preventDefault();void perform(saveType,"typeDialogStatus");});
 $("saveWeeklyTemplate").addEventListener("click",()=>perform(saveTemplate));
}
window.PersonalFacebookPlanner={async init(userId){owner=userId;week=monday(todayKey());bind();switchView("planner");await perform(loadWeek);}};
})();
