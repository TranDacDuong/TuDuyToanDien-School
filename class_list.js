(function(){

  const container = document.getElementById("classesContainer");
  if(!container) return;

  function getSb(){
    if(window.sb) return window.sb;
    if(typeof sb!=="undefined") return sb;
    throw new Error("Supabase chua san");
  }

  function canManageClasses(){
    const role = window._currentRole;
    return ["classes.create", "classes.update", "classes.delete", "classes.staff.assign"]
      .some(key => window.AppPermissions?.has?.(key, role === "admin"));
  }

  function canViewAllClasses(){
    return window.AppPermissions?.has?.("classes.all.view", window._currentRole === "admin")
      ?? window._currentRole === "admin";
  }

  function canDeleteClasses(){
    return window.AppPermissions?.has?.("classes.delete", window._currentRole === "admin")
      ?? window._currentRole === "admin";
  }

  let _allClasses    = [];
  let _suppSessions  = [];
  let _scheduleMap   = {};
  let _teacherMap    = {};
  let _studentCount  = {};
  let _teacherNameMap = {};
  let _teacherRoleMap = {};
  let _allSubjects   = [];

  function getMinRoomCapacity(schedules){
    const capacities = (schedules || [])
      .map(s => Number(s?.rooms?.capacity || 0))
      .filter(cap => Number.isFinite(cap) && cap > 0);
    return capacities.length ? Math.min(...capacities) : 0;
  }

  async function loadMyClasses(options = {}){
    if(!options.silent) container.innerHTML = '<div style="color:var(--ink-light);padding:20px">Đang tải...</div>';
    try{
      const sb   = getSb();
      const role = window._currentRole;
      const uid  = window._currentUserId;

      if(!role || !uid){
        container.innerHTML = '<div style="color:var(--red);padding:20px">Lỗi: Chưa xác thực người dùng.</div>';
        return;
      }

      let classIds = null;
      let parentStudentIds = [];

      if((role === "teacher" || role === "assistant") && !canViewAllClasses()){
        const { data: myRows } = await getSb()
          .from("class_teachers").select("class_id").eq("teacher_id", uid);
        classIds = (myRows||[]).map(r => r.class_id);
      } else if(role === "student"){
        const { data: myRows } = await getSb()
          .from("class_students").select("class_id").eq("student_id", uid).is("left_at", null);
        classIds = (myRows||[]).map(r => r.class_id);
      } else if(role === "parent"){
        const { data: links, error: linkError } = await getSb()
          .from("parent_students")
          .select("student_id")
          .eq("parent_id", uid)
          .is("revoked_at", null);
        if(linkError) throw linkError;
        parentStudentIds = [...new Set((links || []).map(row => row.student_id).filter(Boolean))];
        if(parentStudentIds.length){
          const { data: myRows, error: classLinkError } = await getSb()
            .from("class_students")
            .select("class_id")
            .in("student_id", parentStudentIds)
            .is("left_at", null);
          if(classLinkError) throw classLinkError;
          classIds = [...new Set((myRows||[]).map(r => r.class_id).filter(Boolean))];
        } else {
          classIds = [];
        }
      }

      // Tải danh sách buổi dạy bổ sung (phụ đạo 1 lần)
      let suppQuery = sb
        .from("supplementary_sessions")
        .select(`
          id, parent_class_id, teacher_id, topic, session_date, starts_at, ends_at, room_id, fee_per_student, status,
          parent_class:classes(id, class_name),
          teacher:users!teacher_id(id, full_name),
          room:rooms(id, room_name),
          students:supplementary_session_students(student_id, attendance_status, tuition_fee)
        `)
        .order("session_date", { ascending: false });

      const supplementarySessions = Promise.resolve(suppQuery).then(({ data: suppData, error: suppErr }) => {
        if (!suppErr && Array.isArray(suppData)) {
          return suppData.filter(s => {
            if (role === "admin" || role === "accountant" || canViewAllClasses()) return true;
            if (role === "teacher" || role === "assistant") {
              return s.teacher_id === uid || (Array.isArray(classIds) && classIds.includes(s.parent_class_id));
            }
            if (role === "student") {
              return (s.students || []).some(st => st.student_id === uid);
            }
            if (role === "parent") {
              return (s.students || []).some(st => parentStudentIds.includes(st.student_id));
            }
            return false;
          });
        }
        return [];
      }).catch(suppErr => {
        console.warn("Lỗi tải buổi học bổ sung:", suppErr);
        return [];
      });

      let classes = [];
      let schedules = [];
      let teachers = [];
      let students = [];

      if (classIds === null || classIds.length > 0) {
        let classQuery = sb
          .from("classes")
          .select("id,class_name,tuition_fee,tuition_type,grade_id,subject_id,hidden,grades(name),subjects(name)")
          .order("class_name", { ascending: true });
        if(classIds !== null) classQuery = classQuery.in("id", classIds);
        // Teacher và student chỉ thấy lớp không bị ẩn
        if(role !== "admin" && role !== "accountant" && !canViewAllClasses()) classQuery = classQuery.eq("hidden", false);

        const [
          { data: resClasses,  error: e1 },
          { data: resSchedules, error: e2 },
          { data: resTeachers },
          { data: resStudents },
        ] = await Promise.all([
          classQuery,
          sb.from("class_schedules").select("*,rooms(room_name,capacity)")
            .order("weekday",    { ascending: true })
            .order("start_time", { ascending: true }),
          sb.from("class_teachers").select("class_id,teacher_id"),
          sb.from("class_students").select("class_id,student_id,left_at"),
        ]);

        if(e1) throw e1;
        if(e2) throw e2;

        classes = resClasses || [];
        schedules = resSchedules || [];
        teachers = resTeachers || [];
        students = resStudents || [];
      }

      _suppSessions = await supplementarySessions;
      _allClasses = classes;

      if(!_allClasses.length && !_suppSessions.length){
        if(role === "teacher" || role === "assistant"){
          container.innerHTML = '<div style="color:var(--ink-light);padding:20px">Bạn chưa phụ trách lớp nào.</div>';
        } else if(role === "student"){
          container.innerHTML = '<div style="color:var(--ink-light);padding:20px">Bạn chưa tham gia lớp nào.</div>';
        } else if(role === "parent"){
          container.innerHTML = '<div style="color:var(--ink-light);padding:20px">Chưa có lớp học nào của học sinh được liên kết.</div>';
        } else {
          container.innerHTML = '<div style="color:var(--ink-light);padding:20px">Chưa có lớp học nào.</div>';
        }
        window.dispatchEvent(new CustomEvent("mindup:classes-ready"));
        return;
      }

      _scheduleMap = {};
      (schedules||[]).forEach(s => {
        if(!_scheduleMap[s.class_id]) _scheduleMap[s.class_id] = [];
        _scheduleMap[s.class_id].push(s);
      });

      _teacherMap     = {};
      _teacherNameMap = {};
      (teachers||[]).forEach(t => {
        if(!_teacherMap[t.class_id]) _teacherMap[t.class_id] = [];
        _teacherMap[t.class_id].push(t.teacher_id);
      });

      _studentCount = {};
      (students||[]).forEach(s => {
        if(s.left_at) return;
        _studentCount[s.class_id] = (_studentCount[s.class_id]||0) + 1;
      });

      await loadFilterOptions(sb, role);

      if(role === "admin" || role === "accountant" || canViewAllClasses()){
        const filterBar = document.getElementById("filterBar");
        if(filterBar) filterBar.style.display = "flex";
        bindFilters();
      }

      renderClasses(_allClasses);
      window.dispatchEvent(new CustomEvent("mindup:classes-ready"));

    }catch(err){
      console.error(err);
      container.innerHTML = '<div style="color:var(--red);padding:20px">Lỗi tải lớp: ' + err.message + '</div>';
    }
  }

  async function loadFilterOptions(sb, role){
    const canUseFilters = role === "admin" || role === "accountant" || canViewAllClasses();
    const [{ data: staff }, { data: grades }, { data: subjects }] = await Promise.all([
      sb.from("users").select("id,full_name,role").in("role",["teacher","assistant"]).order("full_name"),
      canUseFilters ? sb.from("grades").select("id,name").order("name") : {},
      canUseFilters ? sb.from("subjects").select("id,name,grade_id").order("name") : {},
    ]);
    _teacherNameMap = {};
    _teacherRoleMap = {};
    (staff||[]).forEach(t => {
      _teacherNameMap[t.id] = t.full_name;
      _teacherRoleMap[t.id] = t.role;
    });

    if(!canUseFilters) return;
    _allSubjects = subjects || [];
    const uniqueByName = (items) => {
      const seen = new Set();
      return (items || []).filter(item => {
        const name = String(item?.name || "").trim();
        const key = name.toLocaleLowerCase("vi");
        if(!name || seen.has(key)) return false;
        seen.add(key);
        return true;
      }).sort((a,b)=>String(a.name||"").localeCompare(String(b.name||""),"vi"));
    };

    const gradeEl = document.getElementById("filterGrade");
    if(gradeEl){
      gradeEl.innerHTML = '<option value="">Tất cả khối</option>';
      uniqueByName(grades).forEach(g => gradeEl.appendChild(new Option(g.name, g.name)));
    }
    const subEl = document.getElementById("filterSubject");
    if(subEl){
      subEl.innerHTML = '<option value="">Chọn khối trước</option>';
      subEl.disabled = true;
    }
    const teachEl = document.getElementById("filterTeacher");
    if(teachEl){
      teachEl.innerHTML = '<option value="">Tất cả giáo viên</option>';
      (staff||[])
        .filter(t => t.role === "teacher")
        .forEach(t => teachEl.appendChild(new Option(t.full_name, t.id)));
    }
  }

  function onGradeChange(){
    const gradeName = document.getElementById("filterGrade")?.value || "";
    const subEl   = document.getElementById("filterSubject");
    if(!subEl) return;
    if(!gradeName){
      subEl.innerHTML = '<option value="">Chọn khối trước</option>';
      subEl.disabled = true;
    } else {
      const gradeIds = _allClasses.filter(c => String(c.grades?.name || "") === String(gradeName)).map(c => c.grade_id);
      const gradeSet = new Set(gradeIds);
      const seen = new Set();
      const filtered = _allSubjects.filter(s => gradeSet.has(s.grade_id)).filter(s => {
        const name = String(s.name || "").trim();
        const key = name.toLocaleLowerCase("vi");
        if(!name || seen.has(key)) return false;
        seen.add(key);
        return true;
      }).sort((a,b)=>String(a.name||"").localeCompare(String(b.name||""),"vi"));
      subEl.innerHTML = '<option value="">Tất cả môn</option>';
      filtered.forEach(s => subEl.appendChild(new Option(s.name, s.name)));
      subEl.disabled = false;
    }
    applyFilters();
  }

  let _timer = null;
  function bindFilters(){
    const gradeEl = document.getElementById("filterGrade");
    if(gradeEl) gradeEl.addEventListener("change", () => {
      clearTimeout(_timer); _timer = setTimeout(onGradeChange, 180);
    });
    ["filterSubject","filterTeacher"].forEach(id => {
      const el = document.getElementById(id); if(!el) return;
      el.addEventListener("change", () => {
        clearTimeout(_timer); _timer = setTimeout(applyFilters, 180);
      });
    });
  }

  function applyFilters(){
    const gradeName = document.getElementById("filterGrade")?.value   || "";
    const subName   = document.getElementById("filterSubject")?.value || "";
    const teachId = document.getElementById("filterTeacher")?.value || "";

    const filtered = _allClasses.filter(c => {
      if(gradeName && String(c.grades?.name || "") !== String(gradeName)) return false;
      if(subName   && String(c.subjects?.name || "") !== String(subName)) return false;
      if(teachId){
        const ids = _teacherMap[c.id] || [];
        if(!ids.includes(teachId)) return false;
      }
      return true;
    });
    renderClasses(filtered);
  }

  window.resetFilters = function(){
    ["filterGrade","filterTeacher"].forEach(id => {
      const el = document.getElementById(id); if(el) el.value = "";
    });
    const subEl = document.getElementById("filterSubject");
    if(subEl){ subEl.innerHTML = '<option value="">Chọn khối trước</option>'; subEl.disabled = true; }
    renderClasses(_allClasses);
  };

  const daysMap = {1:"T2",2:"T3",3:"T4",4:"T5",5:"T6",6:"T7",7:"CN"};

  function getCurrentSchedules(schedules){
    const month = new Date();
    const monthStart = month.getFullYear()+"-"+String(month.getMonth()+1).padStart(2,"0")+"-01";
    const eligible = (schedules || []).filter(s => (s.effective_from || "2000-01-01") <= monthStart);
    if(!eligible.length) return [];
    const latest = eligible.reduce((max, s) => {
      const value = s.effective_from || "2000-01-01";
      return value > max ? value : max;
    }, "2000-01-01");
    return eligible.filter(s => (s.effective_from || "2000-01-01") === latest);
  }

  function renderScheduleSummary(schedules){
    if(!schedules || !schedules.length){
      return "<span style='color:var(--ink-light);font-size:.75rem'>Chưa có lịch</span>";
    }
    const grouped = {};
    schedules.forEach(s => {
      const no = Number(s.session_no || 1);
      if(!grouped[no]) grouped[no] = [];
      grouped[no].push(s);
    });
    return Object.keys(grouped).map(Number).sort((a,b)=>a-b).map(no => {
      const items = grouped[no]
        .slice()
        .sort((a,b)=>Number(a.weekday || 0)-Number(b.weekday || 0) || String(a.start_time || "").localeCompare(String(b.start_time || "")))
        .map(s => {
          const day = daysMap[s.weekday] || "?";
          const time = String(s.start_time || "").slice(0,5)+"-"+String(s.end_time || "").slice(0,5);
          const room = s.rooms?.room_name ? " "+s.rooms.room_name : "";
          return `${day} ${time}${room}`;
        })
        .join("; ");
      return `<div><strong>Buổi ${no}:</strong> ${items}</div>`;
    }).join("");
  }

  function esc(value){
    return String(value ?? "")
      .replace(/&/g,"&amp;")
      .replace(/</g,"&lt;")
      .replace(/>/g,"&gt;")
      .replace(/"/g,"&quot;");
  }

  function jsArg(value){
    return String(value || "").replace(/\\/g,"\\\\").replace(/'/g,"\\'");
  }

  function todayWeekday(){
    const day = new Date().getDay();
    return day === 0 ? 7 : day;
  }

  function renderTodayClassSessions(classes, role){
    if(!["admin","teacher","assistant"].includes(role)) return "";
    const dayNo = todayWeekday();
    const sessions = [];
    (classes || []).forEach(cls => {
      if(cls.hidden) return;
      const currentSchedules = getCurrentSchedules(_scheduleMap[cls.id] || [])
        .filter(s => Number(s.weekday || 0) === dayNo);
      currentSchedules.forEach(schedule => sessions.push({ cls, schedule }));
    });
    sessions.sort((a,b) =>
      String(a.schedule.start_time || "").localeCompare(String(b.schedule.start_time || "")) ||
      String(a.cls.class_name || "").localeCompare(String(b.cls.class_name || ""),"vi")
    );
    const cards = sessions.length
      ? sessions.map(({cls, schedule}) => {
          const time = String(schedule.start_time || "").slice(0,5)+"-"+String(schedule.end_time || "").slice(0,5);
          const room = schedule.rooms?.room_name || "Chưa có phòng";
          const count = _studentCount[cls.id] || 0;
          return `
            <button class="today-class-card" type="button" onclick="if(window.openClassView) window.openClassView('${cls.id}','${jsArg(cls.class_name)}')">
              <span class="today-class-time">${esc(time)}</span>
              <span class="today-class-room">${esc(room)}</span>
              <strong>${esc(cls.class_name)}</strong>
              <small>${count} học sinh</small>
            </button>`;
        }).join("")
      : '<div class="today-class-empty">Hôm nay chưa có ca học nào.</div>';
    return `
      <section class="today-classes-panel">
        <div class="today-classes-head">
          <div>
            <h2>Lớp học hôm nay</h2>
            <p>Các ca học trong ngày, sắp xếp theo giờ bắt đầu.</p>
          </div>
          <span>${sessions.length} ca</span>
        </div>
        <div class="today-class-grid">${cards}</div>
      </section>`;
  }

  function renderSupplementarySessions(sessions, role){
    sessions = (sessions || []).filter(session => session.status !== "completed");
    if(!sessions || !sessions.length) return "";
    const canManage = ["admin","accountant","teacher","assistant"].includes(role);
    const sorted = [...sessions].sort((a,b) => {
      if(a.status === "scheduled" && b.status !== "scheduled") return -1;
      if(a.status !== "scheduled" && b.status === "scheduled") return 1;
      return String(b.session_date || "").localeCompare(String(a.session_date || "")) ||
             String(b.starts_at || "").localeCompare(String(a.starts_at || ""));
    });

    const cards = sorted.map(s => {
      const isCompleted = s.status === "completed";
      const studentCount = (s.students || []).length;
      const feeStr = new Intl.NumberFormat("vi-VN").format(s.fee_per_student || 0) + "đ";
      const timeStr = (s.starts_at ? s.starts_at.slice(0, 5) : "") + (s.ends_at ? " - " + s.ends_at.slice(0, 5) : "");
      const roomStr = s.room?.room_name ? ` • 🚪 ${esc(s.room.room_name)}` : "";
      const dateParts = String(s.session_date || "").split("-");
      const dateFormatted = dateParts.length === 3 ? `${dateParts[2]}/${dateParts[1]}/${dateParts[0]}` : s.session_date;

      const clickAttr = canManage
        ? `onclick="if(window.cvOpenSupplementaryAttendanceModal) window.cvOpenSupplementaryAttendanceModal('${s.id}')"`
        : `onclick="alert('Buổi học bổ sung: ${jsArg(s.topic)}\\nLớp gốc: ${jsArg(s.parent_class?.class_name || '')}\\nNgày: ${dateFormatted} (${timeStr})')"`;

      return `
        <button class="supp-class-card ${isCompleted ? 'completed' : ''}" type="button" ${clickAttr} title="${canManage ? 'Bấm để điểm danh & hoàn thành buổi học' : 'Xem thông tin buổi bổ sung'}">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px">
            <span class="supp-class-badge ${s.status}">
              ${isCompleted ? '✓ Đã hoàn thành' : '⏳ Chờ học'}
            </span>
            <span style="font-size:.72rem;color:var(--ink-light);font-weight:700">${esc(dateFormatted)}</span>
          </div>
          <strong>⭐ ${esc(s.topic || 'Dạy bổ sung')}</strong>
          <div class="supp-class-meta">
            <span>🏫 ${esc(s.parent_class?.class_name || 'Lớp học')}</span>
          </div>
          <div class="supp-class-meta">
            <span>⏰ ${esc(timeStr)}${roomStr}</span>
          </div>
          <div class="supp-class-meta">
            <span>👨‍🏫 ${esc(s.teacher?.full_name || 'Giáo viên')}</span>
          </div>
          <div class="supp-class-meta" style="font-weight:700;color:#92400e">
            <span>👥 ${studentCount} học sinh</span>
            <span>• 💰 ${feeStr}</span>
          </div>
        </button>`;
    }).join("");

    return `
      <section class="supp-classes-panel">
        <div class="supp-classes-head">
          <div>
            <h2>⭐ Buổi dạy bổ sung (Phụ đạo)</h2>
            <p>Các buổi phụ đạo 1 lần. Bấm vào ô để điểm danh & hoàn thành buổi học.</p>
          </div>
          <span>${sessions.length} buổi</span>
        </div>
        <div class="supp-class-grid">${cards}</div>
      </section>`;
  }

  function renderClasses(classes){
    const role    = window._currentRole || "student";
    const countEl = document.getElementById("filterCount");
    if(countEl) countEl.textContent = classes.length + " lớp";

    if(!classes.length && !_suppSessions.length){
      container.innerHTML = `
        <div class="empty-state">
          <div class="icon">🔍</div>
          <p>Không tìm thấy lớp nào phù hợp.</p>
        </div>`;
      return;
    }

    const gradeMap = {}, gradeOrder = [];
    classes.forEach(cls => {
      const gName = cls.grades?.name || "Chưa phân khối";
      if(!gradeMap[gName]){ gradeMap[gName] = []; gradeOrder.push(gName); }
      gradeMap[gName].push(cls);
    });

    const nextContainer = document.createElement("div");
    nextContainer.innerHTML = renderTodayClassSessions(classes, role) + renderSupplementarySessions(_suppSessions, role);

    gradeOrder.forEach(grade => {
      const block = document.createElement("div");
      block.className = "grade-block";
      block.dataset.liveKey = "class-grade-" + grade;

      const title = document.createElement("div");
      title.className = "grade-title";
      title.textContent = "Khối " + grade;
      block.appendChild(title);

      const grid = document.createElement("div");
      grid.className = "class-grid";

      gradeMap[grade].forEach(cls => {
        const card = document.createElement("div");
        card.className = "class-card";
        card.dataset.liveKey = "class-" + cls.id;
        if(cls.hidden) card.style.cssText = "opacity:.45;filter:grayscale(.4)";

        const currentSchedules = getCurrentSchedules(_scheduleMap[cls.id] || []);
        const schGrouped = renderScheduleSummary(currentSchedules);
        const teacherList = (_teacherMap[cls.id]||[])
          .filter(tid => _teacherRoleMap[tid] === "teacher")
          .map(tid => _teacherNameMap[tid]||"")
          .filter(Boolean);
        const stuCount    = _studentCount[cls.id] || 0;
        const subjectName = cls.subjects?.name || "";
        const roomCapacity = getMinRoomCapacity(currentSchedules);
        const showCapacityWarning = (role === "admin" || role === "teacher" || role === "assistant") && roomCapacity > 0 && stuCount >= roomCapacity;
        const capacityWarningHtml = showCapacityWarning
          ? `<div class="class-info" style="margin-top:6px;padding:8px 10px;border-radius:10px;background:${stuCount > roomCapacity ? "rgba(239,68,68,.12)" : "rgba(245,158,11,.12)"};border:1px solid ${stuCount > roomCapacity ? "rgba(239,68,68,.28)" : "rgba(245,158,11,.28)"};color:${stuCount > roomCapacity ? "#b91c1c" : "#92400e"};font-weight:700">⚠ ${stuCount > roomCapacity ? "Số lượng học sinh đang vượt quá" : "Số lượng học sinh đã chạm tới"} sức chứa phòng học (${roomCapacity}).</div>`
          : "";

        const viewButtonHtml = `<button class="edit-btn" type="button" onclick="event.stopPropagation(); if(window.openClassView) window.openClassView('${cls.id}', '${String(cls.class_name || "").replace(/'/g, "\\'")}')">Xem chi tiết</button>`;
        const actionHtml = canDeleteClasses()
          ? `<div class="class-actions">
              ${viewButtonHtml}
              <button class="edit-btn" type="button" onclick="event.stopPropagation(); if(window.openClassView) window.openClassView('${cls.id}', '${String(cls.class_name || "").replace(/'/g, "\\'")}')">✏ Sửa</button>
              ${cls.hidden
                ? `<button class="edit-btn" type="button" onclick="event.stopPropagation(); window.restoreClass('${cls.id}')">↺ Khôi phục</button>`
                : `<button class="delete-btn" type="button" onclick="event.stopPropagation(); window.deleteClass('${cls.id}','${role}')">🗑 Xóa</button>`}
            </div>`
          : canManageClasses()
            ? `<div class="class-actions">
                ${viewButtonHtml}
                ${cls.hidden
                  ? `<button class="edit-btn" type="button" onclick="event.stopPropagation(); window.restoreClass('${cls.id}')">↺ Khôi phục</button>`
                  : `<button class="delete-btn" type="button" onclick="event.stopPropagation(); window.deleteClass('${cls.id}','${role}')">🗑 Xóa</button>`}
              </div>`
            : `<div class="class-actions">${viewButtonHtml}</div>`;

        card.innerHTML = `
          <div>
            <div class="class-name">${cls.class_name}${cls.hidden ? ' <span style="font-size:.7rem;color:var(--ink-light);font-weight:400">(Đã ẩn)</span>' : ""}</div>
            ${subjectName ? `<div class="class-info">📚 ${subjectName}</div>` : ""}
            <div class="class-info">📅 ${schGrouped}</div>
            <div class="class-info">💰 ${new Intl.NumberFormat("vi-VN").format(cls.tuition_fee||0)}đ</div>
            <div class="class-info">👨‍🎓 ${stuCount} học sinh</div>
            ${capacityWarningHtml}
            ${teacherList.length ? `<div class="class-teacher-tag">👨‍🏫 ${teacherList.join(", ")}</div>` : ""}
          </div>
          ${actionHtml}`;

        card.dataset.openClassId = cls.id;
        card.dataset.openClassName = cls.class_name || "";

        grid.appendChild(card);
      });

      block.appendChild(grid);
      nextContainer.appendChild(block);
    });
    window.MindupLiveUI?.patchHTML(container, nextContainer.innerHTML);
    container.querySelectorAll("[data-open-class-id]").forEach(card => {
      card.onclick = () => {
        if(window.openClassView) window.openClassView(card.dataset.openClassId, card.dataset.openClassName);
      };
    });
  }

  window.getClassQuickActionData = function(){
    const dayNo = todayWeekday();
    return _allClasses
      .filter(cls => !cls.hidden)
      .map(cls => {
        const todaySchedules = getCurrentSchedules(_scheduleMap[cls.id] || [])
          .filter(schedule => Number(schedule.weekday || 0) === dayNo)
          .sort((a,b) => String(a.start_time || "").localeCompare(String(b.start_time || "")));
        return {
          id: cls.id,
          class_name: cls.class_name || "Lớp học",
          subject_name: cls.subjects?.name || "",
          grade_name: cls.grades?.name || "",
          is_today: todaySchedules.length > 0,
          today_times: todaySchedules.map(schedule => ({
            start_time: String(schedule.start_time || "").slice(0,5),
            end_time: String(schedule.end_time || "").slice(0,5),
            room_name: schedule.rooms?.room_name || ""
          }))
        };
      })
      .sort((a,b) => Number(b.is_today)-Number(a.is_today) ||
        String(a.today_times[0]?.start_time || "99:99").localeCompare(String(b.today_times[0]?.start_time || "99:99")) ||
        String(a.class_name).localeCompare(String(b.class_name),"vi"));
  };

  window.deleteClass = async function(id, role){
    const sb = getSb();
    if(canDeleteClasses()){
      if(!confirm("Xóa hoàn toàn lớp này? Hành động không thể hoàn tác.")) return;
      await sb.from("classes").delete().eq("id", id);
      await window.AppAdminTools?.recordAudit?.("class_deleted", {
        target_type: "class",
        target_id: id,
      });
    } else {
      if(!confirm("Ẩn lớp này?")) return;
      await sb.from("classes").update({hidden:true}).eq("id", id);
      await window.AppAdminTools?.recordAudit?.("class_hidden", {
        target_type: "class",
        target_id: id,
      });
    }
    loadMyClasses({silent:true});
  };

  window.restoreClass = async function(id){
    if(!confirm("Khôi phục lớp này?")) return;
    await getSb().from("classes").update({hidden:false}).eq("id", id);
    await window.AppAdminTools?.recordAudit?.("class_restored", {
      target_type: "class",
      target_id: id,
    });
    loadMyClasses({silent:true});
  };

  window.deleteClass = async function(id, role){
    const sb = getSb();
    const previous = _allClasses.slice();
    if(canDeleteClasses()){
      if(!confirm("Xóa hoàn toàn lớp này? Hành động không thể hoàn tác.")) return;
      _allClasses = _allClasses.filter(cls => String(cls.id) !== String(id));
      renderClasses(_allClasses);
      const { error } = await sb.from("classes").delete().eq("id", id);
      if(error){
        _allClasses = previous;
        renderClasses(_allClasses);
        alert(error.message);
        return;
      }
      await window.AppAdminTools?.recordAudit?.("class_deleted", { target_type: "class", target_id: id });
    } else {
      if(!confirm("Ẩn lớp này?")) return;
      _allClasses = _allClasses.map(cls => String(cls.id) === String(id) ? {...cls, hidden:true} : cls);
      renderClasses(_allClasses);
      const { error } = await sb.from("classes").update({hidden:true}).eq("id", id);
      if(error){
        _allClasses = previous;
        renderClasses(_allClasses);
        alert(error.message);
        return;
      }
      await window.AppAdminTools?.recordAudit?.("class_hidden", { target_type: "class", target_id: id });
    }
    loadMyClasses({silent:true});
  };

  window.restoreClass = async function(id){
    if(!confirm("Khôi phục lớp này?")) return;
    const previous = _allClasses.slice();
    _allClasses = _allClasses.map(cls => String(cls.id) === String(id) ? {...cls, hidden:false} : cls);
    renderClasses(_allClasses);
    const { error } = await getSb().from("classes").update({hidden:false}).eq("id", id);
    if(error){
      _allClasses = previous;
      renderClasses(_allClasses);
      alert(error.message);
      return;
    }
    await window.AppAdminTools?.recordAudit?.("class_restored", { target_type: "class", target_id: id });
    loadMyClasses({silent:true});
  };

  window.loadMyClasses = loadMyClasses;
  ["classes","class_schedules","class_teachers","class_students","supplementary_sessions"].forEach(table => {
    window.MindupLiveUI?.watchTable?.(table, () => loadMyClasses({silent:true}));
  });

})();
