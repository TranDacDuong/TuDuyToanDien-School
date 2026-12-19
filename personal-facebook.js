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
  posts = data;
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
function render() {
  el("stats").replaceChildren();
  for (const [status, label] of Object.entries(labels)) {
    const box = node("div", "");
    box.append(node("strong", String(posts.filter(post => post.status === status).length)), node("span", label));
    el("stats").append(box);
  }
  el("posts").replaceChildren();
  const filtered = posts.filter(post => (!el("filter").value || post.status === el("filter").value) && (!el("kindFilter").value || (post.kind || "post") === el("kindFilter").value));
  if (!filtered.length) el("posts").append(node("p", "Chưa có bài viết.", "muted"));
  for (const post of filtered) {
    const item = node("article", "", "post");
    item.append(node("span", labels[post.status], "badge"), node("h3", post.title),
      node("div", (post.kind === "comment" ? "Bình luận" : post.category) + " · " + (post.scheduled_at ? new Date(post.scheduled_at).toLocaleString("vi-VN") : "Chưa đặt giờ"), "muted"),
      node("p", post.content));
    if (post.source_text) item.append(node("p", "Bình luận gốc: " + post.source_text, "muted"));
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
  await load();
  el("workspace").hidden = false;
  setInterval(() => { if (!document.hidden && !editing) run(load); }, 30000);
});
