"use strict";
const el = id => document.getElementById(id);
const labels = { draft: "Chờ duyệt", approved: "Đã duyệt", published: "Đã đăng", cancelled: "Đã hủy" };
let posts = [], editing = null, busy = false;
const mediaCache = new Map();
function message(text, error = false) {
  el("message").textContent = text;
  el("message").className = error ? "error" : "";
}
function localTime(value) {
  if (!value) return "";
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
function reset() {
  editing = null;
  HTMLFormElement.prototype.reset.call(el("editor"));
  el("scheduled").value = localTime(Date.now() + 3600000);
  el("editorTitle").textContent = "Soạn bài mới";
  el("kind").disabled = false;
  updateKind();
}
function updateKind() {
  const comment = el("kind").value === "comment";
  el("commentFields").hidden = !comment;
  el("sourceText").required = comment;
}
function node(tag, text, className) {
  const item = document.createElement(tag);
  item.textContent = text;
  if (className) item.className = className;
  return item;
}
function action(parent, label, handler, secondary = true) {
  const button = node("button", label, secondary ? "secondary" : "");
  button.type = "button";
  button.addEventListener("click", () => run(handler));
  parent.append(button);
}
async function run(handler) {
  if (busy) return;
  busy = true;
  try { await handler(); }
  catch (error) { message(error.message || String(error), true); }
  finally { busy = false; }
}
async function load() {
  const { data, error } = await sb.from("personal_facebook_posts").select("*").order("scheduled_at", { ascending: true });
  if (error) throw error;
  posts = [...data].sort((a,b)=>Number(Boolean(b.material_source))-Number(Boolean(a.material_source)));
  render();
  message("Đã cập nhật lịch nội dung.");
}
async function change(post, fields) {
  const { data, error } = await sb.from("personal_facebook_posts").update(fields).eq("id", post.id).eq("updated_at", post.updated_at).select("id");
  if (error) throw error;
  if (!data.length) throw new Error("Bài đã thay đổi trên thiết bị khác. Hãy làm mới.");
  await load();
}
function edit(post) {
  editing = post;
  el("title").value = post.title;
  el("category").value = post.category || "Chia sẻ cá nhân";
  el("kind").value = post.kind || "post";
  el("kind").disabled = true;
  el("sourceText").value = post.source_text || "";
  el("targetUrl").value = post.target_url || "";
  updateKind();
  el("scheduled").value = localTime(post.scheduled_at);
  el("content").value = post.content;
  el("imageNote").value = post.image_note;
  el("editorTitle").textContent = "Sửa bài – lưu lại để duyệt lại";
  el("editor").scrollIntoView({ behavior: "smooth" });
}
async function fetchMedia(post, destination) {
  try {
    const cached = mediaCache.get(post.id);
    let url = cached?.version === post.updated_at ? cached.url : "";
    if (!url) {
      const {data,error} = await sb.from("personal_facebook_media").select("data_url").eq("post_id",post.id).single();
      if (error) throw error;
      url = data.data_url;
      mediaCache.set(post.id,{version:post.updated_at,url});
    }
    if (!/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(url)) throw Error("Ảnh không hợp lệ");
    const img = node("img", "", "post-image");
    img.src = url;
    img.alt = post.image_kind === "photo" ? "Ảnh thật do quản trị viên cung cấp" : "Ảnh minh họa";
    img.loading = "lazy";
    const link = node("a","Tải ảnh","button secondary");
    link.href = url;
    link.download = "mindup-" + post.id.slice(0,8) + ".jpg";
    destination.replaceChildren(node("div",post.image_kind === "photo" ? "Ảnh thật đã tải lên" : "Ảnh minh họa · có thể tải xuống hoặc thay bằng ảnh thật","muted"), img, link);
  } catch (error) { destination.textContent = "Không tải được ảnh: " + error.message; }
}
async function uploadPhoto(post, file) {
  if (!file || !file.type.startsWith("image/")) throw Error("Hãy chọn một tệp ảnh.");
  const bitmap = await createImageBitmap(file);
  const ratio = Math.min(1, 1440 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * ratio);
  canvas.height = Math.round(bitmap.height * ratio);
  canvas.getContext("2d").fillStyle = "#fff";
  canvas.getContext("2d").fillRect(0,0,canvas.width,canvas.height);
  canvas.getContext("2d").drawImage(bitmap,0,0,canvas.width,canvas.height);
  bitmap.close();
  let jpg = canvas.toDataURL("image/jpeg",0.83);
  if (jpg.length > 900000) jpg = canvas.toDataURL("image/jpeg",0.6);
  if (jpg.length > 900000) throw Error("Ảnh quá lớn. Hãy chọn ảnh nhỏ hơn.");
  const {error} = await sb.rpc("personal_facebook_attach_image",{p_id:post.id,p_expected:post.updated_at,p_image_data:jpg,p_kind:"photo"});
  if (error) throw error;
  mediaCache.delete(post.id);
  await load();
}
function imageControls(post, item) {
  const holder = node("div", post.image_kind ? "Đang tải ảnh..." : "Chưa có ảnh. Có thể yêu cầu Codex tạo minh họa hoặc tải ảnh thật.", "image-placeholder");
  item.append(holder);
  if (post.image_kind) void fetchMedia(post, holder);
  if (post.status !== "published") {
    const input = node("input","");
    input.type = "file";
    input.accept = "image/*";
    input.hidden = true;
    input.addEventListener("change", () => run(() => uploadPhoto(post,input.files[0])));
    const buttons = node("div","","actions");
    action(buttons,"Tải ảnh thật",() => input.click());
    buttons.append(input);
    item.append(buttons);
  }
}
async function requestRewrite(post) {
  const value = prompt("Bạn muốn AI sửa nội dung theo hướng nào? Có thể cung cấp sự kiện, ảnh, chi tiết thực tế. Nếu để trống, Codex sẽ tự rà soát và viết lại.");
  if (value === null) return;
  await change(post,{status:"draft",revision_status:"queued",revision_instruction:value.trim(),review_note:"Đang chờ Codex viết và kiểm duyệt"});
}
let recentLessons=[];
async function loadRecentLessons(){
 const {data,error}=await sb.rpc("personal_facebook_recent_math_lessons",{p_token:null,p_days:30,p_limit:100});
 if(error)throw error;
 recentLessons=data||[];
 const select=el("recentMathLessons");
 const selected=new Set([...select.selectedOptions].map(o=>o.value));
 select.replaceChildren();
 for(const lesson of recentLessons){
  const option=node("option",lesson.session_date+" · Khối "+lesson.grade+" · "+lesson.lesson_name+" ("+lesson.class_name+")");
  option.value=lesson.session_id;option.selected=selected.has(option.value);select.append(option);
 }
 if(!recentLessons.length)message("Chưa thấy tên bài Toán trong các buổi gần đây; bạn có thể nhập phạm vi thủ công.",true);
}
function pickLessonScope(){
 const selected=[...el("recentMathLessons").selectedOptions].map(o=>recentLessons.find(l=>l.session_id===o.value)).filter(Boolean);
 if(!selected.length)return;
 if(new Set(selected.map(l=>l.grade)).size>1){message("Chỉ chọn các bài cùng khối.",true);return;}
 const grade=String(selected[0].grade).match(/\d+/)?.[0];
 if(grade)el("materialGrade").value=grade;
 el("materialSubject").value=selected[0].subject;
 el("materialTopic").value=[...new Set(selected.map(l=>l.lesson_name))].join("; ");
}
el("recentMathLessons").addEventListener("change",pickLessonScope);
el("refreshLessons").addEventListener("click",()=>run(loadRecentLessons));
el("chooseLatest").addEventListener("click",()=>{
 const latest=recentLessons[0];
 if(!latest)return;
 const chosen=new Set([latest.session_id]);
 if(/^(ôn|kiểm tra).*kỳ/i.test(latest.lesson_name)){
   const names=new Set();
   for(const lesson of recentLessons){
     if(chosen.size>=3)break;
     if(lesson.grade===latest.grade&&!/^(ôn|kiểm tra).*kỳ/i.test(lesson.lesson_name)&&!names.has(lesson.lesson_name)){
       names.add(lesson.lesson_name);chosen.add(lesson.session_id);
     }
   }
 }
 for(const option of el("recentMathLessons").options)option.selected=chosen.has(option.value);
 pickLessonScope();
});
function materialSpec(){
  return {lesson_ids:[...el("recentMathLessons").selectedOptions].map(o=>o.value),grade:el("materialGrade").value,subject:el("materialSubject").value.trim(),topic:el("materialTopic").value.trim(),series:el("materialSeries").value.trim(),level:el("materialLevel").value,count:Number(el("materialCount").value),duration:Number(el("materialDuration").value),instruction:el("materialInstruction").value.trim(),reference:el("materialReference").value.trim(),lessons:[...el("recentMathLessons").selectedOptions].map(o=>recentLessons.find(l=>l.session_id===o.value)).filter(Boolean).map(l=>({grade:l.grade,lesson_name:l.lesson_name,session_date:l.session_date}))};
}
el("materialChatPrompt").addEventListener("click",()=>run(async()=>{
 const spec=materialSpec();
 if(!spec.topic)throw Error("Nhập chuyên đề trước.");
 const prompt="Hãy tạo MỚI bộ đề luyện tập sát chương trình Việt Nam theo yêu cầu JSON sau. Nêu rõ phạm vi, tạo đúng số câu, đáp án và lời giải từng câu, kiểm tra độc lập bằng cách giải lại, sửa lỗi trước khi trả kết quả. Không bịa nguồn, không dùng đề có bản quyền nguyên văn, tránh bài quá dễ/sáo rỗng. Trình bày đề và lời giải tách riêng, công thức LaTeX. Nếu người dùng không cung cấp bộ sách, bám đúng phạm vi họ nhập và ghi rõ cần xác minh chương trình.\n"+JSON.stringify(spec,null,2);
 await navigator.clipboard.writeText(prompt);
 message("Đã sao chép yêu cầu. Mở ChatGPT Web, dán để tạo đề; sau đó dán kết quả vào ô nội dung ChatGPT.");
}));
el("materialForm").addEventListener("submit",event=>{
 event.preventDefault();
 run(async()=>{
 const {error}=await sb.rpc("personal_facebook_ai_material_request",{p_token:null,p_spec:materialSpec(),p_scheduled:el("materialSchedule").value?new Date(el("materialSchedule").value).toISOString():null});
 if(error)throw error;
 await load();message("Đã gửi yêu cầu tạo đề mới cho Codex. AI sẽ kiểm tra và xuất PDF.");
 });
});
async function downloadMaterial(post) {
  const {data,error}=await sb.from("personal_facebook_material_files").select("pdf_data").eq("post_id",post.id).single();
  if(error)throw error;
  if(!/^data:application\/pdf;base64,[A-Za-z0-9+/=]+$/.test(data.pdf_data))throw Error("Tệp PDF không hợp lệ.");
  const blob=await(await fetch(data.pdf_data)).blob();
  const url=URL.createObjectURL(blob);
  const a=node("a","");
  a.href=url;a.download="MindUp-"+post.id.slice(0,8)+".pdf";a.click();
  setTimeout(()=>URL.revokeObjectURL(url),10000);
}
async function chatgptHandoff(post) {
  const pack=post.material_source;
  const prompt=[
    "Tôi là giáo viên Toán và người sáng lập MindUp. Hãy giúp tôi biên tập bài Facebook chân thực, ưu tiên chuyên đề, đề kiểm tra và tài liệu sát chương trình; không bịa thành tích, ảnh hay trải nghiệm. Kiểm tra toán học, xác định kiến thức/ràng buộc và đề xuất ảnh minh họa hoặc ảnh thật cần tôi cung cấp. Không đăng hay trả lời bình luận.",
    "Bài nháp: "+post.content,
    pack ? "Yêu cầu và đề luyện tập đã được AI soạn: "+JSON.stringify({grade:pack.grade,subject:pack.subject,topic:pack.topic,spec:pack.spec,questions:pack.questions.map(q=>({question_text:q.question_text,difficulty:q.difficulty,answer:q.answer}))}) : "Thông tin thực tế/ảnh: "+post.image_note
  ].join("\n\n");
  await navigator.clipboard.writeText(prompt);
  message("Đã sao chép yêu cầu và nguồn. Mở ChatGPT Web, dán yêu cầu vào chat để làm việc tiếp.");
}
function materialControls(post,item) {
  if(!post.material_source)return;
  const pack=post.material_source;
  const box=node("div","","material-source");
  box.append(node("strong","Nguồn: Đề mới do AI soạn và kiểm tra"),node("p",pack.grade+" · "+pack.subject+" · "+pack.topic+" · "+pack.questions.length+" câu"));
  if(pack.spec?.lessons?.length) box.append(node("p","Bài đã ghi trong lớp: "+pack.spec.lessons.map(l=>l.lesson_name+" ("+l.session_date+")").join("; ")));
  const list=node("details","");
  list.append(node("summary","Xem bài tập AI đã soạn"));
  for(const [index,q] of pack.questions.entries())list.append(node("p","Câu "+(index+1)+" (độ khó "+q.difficulty+"): "+q.question_text));
  box.append(list);
  if(post.material_ready)action(box,"Tải bộ bài tập PDF",()=>downloadMaterial(post),false);
  else box.append(node("p","Codex chưa hoàn thành PDF.","muted"));
  item.append(box);
}
function render() {
  el("stats").replaceChildren();
  for (const [status, label] of Object.entries(labels)) {
    const box = node("div", "");
    box.append(node("strong", String(posts.filter(post => post.status === status).length)), node("span", label));
    el("stats").append(box);
  }
  el("posts").replaceChildren();
  const filtered = posts.filter(post => (!el("filter").value || post.status === el("filter").value) && (!el("kindFilter").value || (el("kindFilter").value === "material" ? !!post.material_source : (post.kind || "post") === el("kindFilter").value)));
  if (!filtered.length) el("posts").append(node("p", "Chưa có bài viết.", "muted"));
  for (const post of filtered) {
    const item = node("article", "", "post");
    item.append(node("span", labels[post.status], "badge"), node("h3", post.title),
      node("div", (post.kind === "comment" ? "Bình luận" : post.category) + " · " + (post.scheduled_at ? new Date(post.scheduled_at).toLocaleString("vi-VN") : "Chưa đặt giờ"), "muted"),
      node("p", post.content));
    if (post.source_text) item.append(node("p", "Bình luận gốc: " + post.source_text, "muted"));
    materialControls(post,item);
    if (post.kind !== "comment") imageControls(post,item);
    if (post.image_note) item.append(node("p", "Ghi chú ảnh: " + post.image_note, "muted"));
    if (post.review_rounds || post.revision_status !== "idle") item.append(node("div", (post.review_rounds ? "Codex: " + post.review_rounds + " lượt xử lý AI · Điểm tự đánh giá " + (post.review_score ?? "—") + "/100. " : "") + (post.review_note || post.revision_status), "quality"));
    if (post.published_url) {
      const link = node("a", "Xem bài đã đăng");
      link.href = post.published_url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      item.append(link);
    }
    const actions = node("div", "", "actions");
    if (post.kind !== "comment") {
      action(actions,"Sao chép nguồn cho ChatGPT",()=>chatgptHandoff(post));
      const chatLink=node("a","Mở ChatGPT Web","button secondary"); chatLink.href="https://chatgpt.com/"; chatLink.target="_blank"; chatLink.rel="noopener noreferrer"; actions.append(chatLink);
    }
    if (post.status !== "published") action(actions, "Sửa", () => edit(post));
    if (post.status === "draft" && !["queued","running"].includes(post.revision_status)) {
      action(actions, "Duyệt bài", () => change(post, { status: "approved" }), false);
      action(actions,"AI viết lại và kiểm duyệt",() => requestRewrite(post));
    } else if (post.status === "draft") item.append(node("p","Codex đang xử lý nội dung. Vui lòng chờ.","muted"));
    if (post.status === "approved") {
      action(actions, "Thu hồi duyệt", () => change(post, { status: "draft" }));
      if (!post.scheduled_at || Date.parse(post.scheduled_at) <= Date.now()) {
        action(actions, "Sao chép nội dung", async () => {
          await navigator.clipboard.writeText(post.content);
          message("Đã sao chép nội dung được duyệt.");
        });
        const link = node("a", "Mở Facebook", "button");
        link.href = post.target_url || "https://www.facebook.com/ThayDacDuongDayToan";
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        actions.append(link);
        action(actions, post.kind === "comment" ? "Xác nhận đã trả lời" : "Xác nhận đã đăng", async () => {
          const url = prompt("Dán liên kết bài viết vừa đăng trên Facebook");
          if (url) await change(post, { status: "published", published_url: url.trim() });
        });
      } else item.append(node("p", "Chưa đến giờ đăng dự kiến.", "muted"));
    }
    if (["draft", "approved"].includes(post.status)) action(actions, "Hủy", () => change(post, { status: "cancelled" }));
    if (post.status === "cancelled") action(actions, "Khôi phục nháp", () => change(post, { status: "draft" }));
    item.append(actions);
    el("posts").append(item);
  }
}
el("editor").addEventListener("submit", event => {
  event.preventDefault();
  run(async () => {
    const fields = { title: el("title").value.trim(), category: el("category").value, content: el("content").value.trim(), image_note: el("imageNote").value.trim(), scheduled_at: el("scheduled").value ? new Date(el("scheduled").value).toISOString() : null, kind: el("kind").value, source_text: el("kind").value === "comment" ? el("sourceText").value.trim() : "", target_url: el("targetUrl").value.trim(), status: "draft" };
    if (editing) await change(editing, fields);
    else {
      const { error } = await sb.from("personal_facebook_posts").insert(fields);
      if (error) throw error;
      await load();
    }
    reset();
  });
});
(el("newPost") || el("reset")).addEventListener("click", reset);
el("refresh").addEventListener("click", () => run(load));
el("filter").addEventListener("change", render);
el("kindFilter").addEventListener("change", render);
el("kind").addEventListener("change", updateKind);
reset();
run(async () => {
  const { data, error } = await sb.auth.getUser();
  if (error) throw error;
  if (!data.user) throw new Error("Vui lòng đăng nhập MindUp.");
  const profile = await sb.from("users").select("role").eq("id", data.user.id).single();
  if (profile.error) throw profile.error;
  if (profile.data.role !== "admin") throw new Error("Chỉ quản trị viên được truy cập.");
  el("workspace").hidden = false;
  message("Đã kết nối tài khoản quản trị.");
  await window.PersonalFacebookPlanner?.init(data.user.id);
  let lessonsLoaded = false;
  el("draftTab").addEventListener("click", () => run(async () => {
    await load();
    if (!lessonsLoaded) {
      try { await loadRecentLessons(); lessonsLoaded=true; }
      catch(error) { message("Không tải được bài học gần đây: "+error.message,true); }
    }
  }));
  setInterval(() => { if (!document.hidden && !el("draftWorkspace").hidden && !editing) run(load); }, 30000);
});
