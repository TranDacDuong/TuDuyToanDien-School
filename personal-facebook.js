"use strict";
const el = id => document.getElementById(id);
const labels = { draft: "Chờ duyệt", approved: "Đã duyệt", published: "Đã đăng", cancelled: "Đã hủy" };
let posts = [], editing = null, busy = false;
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
    if (post.image_note) item.append(node("p", "Ảnh: " + post.image_note, "muted"));
    if (post.published_url) {
      const link = node("a", "Xem bài đã đăng");
      link.href = post.published_url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      item.append(link);
    }
    const actions = node("div", "", "actions");
    if (post.status !== "published") action(actions, "Sửa", () => edit(post));
    if (post.status === "draft") action(actions, "Duyệt bài", () => change(post, { status: "approved" }), false);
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
  setInterval(() => { if (!document.hidden && !editing) run(load); }, 60000);
});
