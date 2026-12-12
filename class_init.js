(function(){

  const popup     = document.getElementById("createClassPopup");
  const openBtn   = document.getElementById("openCreateClass");
  const closeBtn  = document.getElementById("closeCreatePopup");
  const filterBar = document.getElementById("filterBar");
  const filters   = document.getElementById("classFilters");

  function getSb(){ return window.sb || sb; }

  async function init(){
    try{
      const qs = new URLSearchParams(location.search);
      const openClassId = qs.get("openClassId");
      const openTab = qs.get("tab");
      const { data:{ user } } = await getSb().auth.getUser();
      if(!user) return;

      const { data: storedProfile } = await getSb()
        .from("users").select("role,full_name").eq("id", user.id).maybeSingle();
      let profile = storedProfile;
      if(profile?.role === "student"){
        const { data: parentLink } = await getSb().from("parent_students")
          .select("id").eq("parent_id", user.id).is("revoked_at", null).limit(1).maybeSingle();
        if(parentLink) profile = { ...profile, role:"parent" };
      }

      /* Set global — class_list.js đọc từ đây */
      window._currentRole     = profile?.role || "student";
      window._currentUserId   = user.id;
      window._currentUserName = profile?.full_name || "";

      const userInfo = document.getElementById("userInfo");
      if(userInfo){
        const roleLabel = { admin:"Quản trị viên", teacher:"Giáo viên", assistant:"Trợ giảng/Tư vấn viên", student:"Học sinh", parent:"Phụ huynh", accountant:"Kế toán" };
        userInfo.textContent = (profile?.full_name||"") + " · " + (roleLabel[profile?.role]||"");
      }

      const role = profile?.role;
      await window.AppPermissions?.load?.({ id:user.id, role });
      if(!window.AppPermissions?.has?.("page.classes", true)){
        location.href = "dashboard.html";
        return;
      }
      window.AppPermissions?.applyToDom?.();
      const canViewAllClasses = window.AppPermissions?.has?.("classes.all.view", role === "admin") ?? role === "admin";
      const canCreateClasses = window.AppPermissions?.has?.("classes.create", role === "admin") ?? role === "admin";

      if(canViewAllClasses){
        /* Admin: hiện filter bar + nút tạo lớp */
        if(openBtn)   openBtn.style.display = canCreateClasses ? "" : "none";
        if(filters)   filters.style.display = "contents";
        if(filterBar) filterBar.style.display = "none"; /* class_list sẽ bật sau khi load */
      } else if(role === "teacher"){
        /* Teacher: hiện nút tạo lớp trong khối thao tác gọn */
        if(openBtn)   openBtn.style.display = canCreateClasses ? "" : "none";
        if(filters)   filters.style.display = "none";
        if(filterBar) filterBar.style.display = "flex";
      } else if(role === "accountant"){
        if(openBtn)   openBtn.style.display = "none";
        if(filters)   filters.style.display = "contents";
        if(filterBar) filterBar.style.display = "none";
      } else {
        /* Student/parent: ẩn khối tạo lớp và bộ lọc */
        if(openBtn)   openBtn.style.display   = "none";
        if(filters)   filters.style.display   = "none";
        if(filterBar) filterBar.style.display = "none";
        if(popup)     popup.style.display     = "none";
      }

      /* Gọi load AFTER set role+uid */
      if(window.loadMyClasses) window.loadMyClasses();

      if(openClassId && window.openClassView){
        window._openingClassFromUrl = true;
        try {
          await window.openClassView(openClassId, qs.get("className") || "Chi tiết lớp");
          if(qs.get("makeup")) await window.MakeupLearning?.open(openClassId);
          if(openTab === "exams"){
            await window.cvSwitchTab?.("exams");
          }
        } finally {
          window._openingClassFromUrl = false;
        }
      }

    }catch(e){ console.error(e); }
  }

  if(openBtn){
    openBtn.onclick = () => {
      if(!window.AppPermissions?.has?.("classes.create", window._currentRole === "admin")) return;
      popup.classList.remove("hidden");
      if(window.resetClassForm) window.resetClassForm();
    };
  }
  if(closeBtn){
    closeBtn.onclick = () => popup.classList.add("hidden");
  }

  if(document.readyState === "loading"){
    document.addEventListener("DOMContentLoaded", init, { once: true });
  } else {
    void init();
  }
})();
