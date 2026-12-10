/* â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
   CLASS_MANAGE.JS  â€”  Unified fullscreen view cho má»i role
   - Admin / Teacher : Ä‘iá»ƒm danh (cÃ³ thá»ƒ báº¥m) + Ä‘á» thi + nÃºt Sá»­a/XÃ³a
   - Student         : Ä‘iá»ƒm danh (chá»‰ xem) + Ä‘á» thi (lÃ m bÃ i)
   window.openClassView(classId, className) â€” entry point duy nháº¥t
â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â• */
(function () {

  function getSb() { return window.sb || sb; }

  /* â”€â”€ Utils â”€â”€ */
  const daysMap = { 1:"T2",2:"T3",3:"T4",4:"T5",5:"T6",6:"T7",7:"CN" };
  function formatMoney(v){ return new Intl.NumberFormat("vi-VN").format(v); }
  const tuitionLabel = { per_session:"buổi", per_month:"tháng", per_course:"khóa" };
  function formatTuition(fee,type){ return formatMoney(fee)+"đ/"+(tuitionLabel[type]||type); }
  function todayStr(){
    const n=new Date();
    return n.getFullYear()+"-"+String(n.getMonth()+1).padStart(2,"0")+"-"+String(n.getDate()).padStart(2,"0");
  }
  function todayInVietnam(){
    const parts = new Intl.DateTimeFormat("en", {
      timeZone: "Asia/Ho_Chi_Minh", year: "numeric", month: "2-digit", day: "2-digit"
    }).formatToParts(new Date());
    const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
    return `${values.year}-${values.month}-${values.day}`;
  }
  function monthStart(m,y){ return y+"-"+String(m+1).padStart(2,"0")+"-01"; }
  function monthEnd(m,y){
    const last=new Date(y,m+1,0);
    return last.getFullYear()+"-"+String(last.getMonth()+1).padStart(2,"0")+"-"+String(last.getDate()).padStart(2,"0");
  }
  function fmtDT(iso){
    return new Date(iso).toLocaleString("vi-VN",{day:"2-digit",month:"2-digit",year:"numeric",hour:"2-digit",minute:"2-digit"});
  }
  function uniqueAttendanceRows(rows){
    return [...new Map((rows || []).map(row => [
      row.class_id+"_"+row.student_id+"_"+row.date,
      row
    ])).values()];
  }
  function classEnrollmentPeriods(student){
    return student.enrollment_periods || [student];
  }
  function isClassStudentEnrolledOn(student,date){
    return classEnrollmentPeriods(student).some(period =>
      (period.joined_at || "0000-00-00").slice(0,10)<=date &&
      (period.left_at || "9999-99-99").slice(0,10)>=date);
  }
  function classStudentOverlapsMonth(student,start,end){
    return classEnrollmentPeriods(student).some(period =>
      (period.joined_at || "0000-00-00").slice(0,10)<=end &&
      (period.left_at || "9999-99-99").slice(0,10)>=start) ||
      (classEnrollmentPeriods(student).length > 1 &&
        (student.joined_at || "0000-00-00").slice(0,10)<=end &&
        (student.left_at || "9999-99-99").slice(0,10)>=start);
  }
  function mergeClassStudentRows(rows){
    // One roster row per student; retain separate enrollment periods for historical dates and gaps.
    const groups=new Map();
    for(const row of rows || []) for(const period of classEnrollmentPeriods(row)){
      if(!period.student_id) continue;
      if(!groups.has(period.student_id)) groups.set(period.student_id,[]);
      const periods=groups.get(period.student_id);
      if(!periods.some(p=>period.id ? p.id===period.id : p===period)) periods.push(period);
    }
    return [...groups.values()].map(periods=>{
      const ordered=[...periods].sort((a,b)=>String(b.joined_at || '').localeCompare(String(a.joined_at || '')) || String(b.id || '').localeCompare(String(a.id || '')));
      const primary=ordered.find(p=>!p.left_at) || ordered[0];
      return {...primary,
        user:primary.user || ordered.find(p=>p.user)?.user,
        joined_at:periods.some(p=>!p.joined_at)?null:periods.map(p=>p.joined_at).sort()[0],
        left_at:periods.some(p=>!p.left_at)?null:periods.map(p=>p.left_at).sort().at(-1),
        enrollment_periods:periods.map(p=>({...p}))};
    });
  }
  function esc(value){
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }
  function jsArg(value){
    return String(value ?? "")
      .replace(/\\/g, "\\\\")
      .replace(/'/g, "\\'")
      .replace(/\r?\n/g, " ");
  }
  function generateDates(schedules, month, year){
    const dates=new Set(), days=new Date(year,month+1,0).getDate();
    for(let d=1;d<=days;d++){
      const date=new Date(year,month,d);
      const wd=date.getDay()===0?7:date.getDay();
      schedules.forEach(s=>{
        if(s.weekday===wd){
          dates.add(date.getFullYear()+"-"+String(date.getMonth()+1).padStart(2,"0")+"-"+String(d).padStart(2,"0"));
        }
      });
    }
    return [...dates].sort();
  }
  function generateOccurrences(schedules, month, year){
    const items=[], days=new Date(year,month+1,0).getDate();
    for(let d=1;d<=days;d++){
      const date=new Date(year,month,d);
      const wd=date.getDay()===0?7:date.getDay();
      schedules.forEach(s=>{
        if(s.weekday===wd){
          const value=date.getFullYear()+"-"+String(date.getMonth()+1).padStart(2,"0")+"-"+String(d).padStart(2,"0");
          items.push({ date:value, schedule_id:Number(s.id), session_no:Number(s.session_no || 1), schedule:s });
        }
      });
    }
    return items.sort((a,b)=>a.date.localeCompare(b.date) || a.session_no-b.session_no || String(a.schedule?.start_time || "").localeCompare(String(b.schedule?.start_time || "")));
  }
  function getSchedulesForMonth(all, month, year){
    const mStart=monthStart(month,year);
    const eligible=all.filter(s=>(s.effective_from||"2000-01-01")<=mStart);
    if(!eligible.length) return [];
    const maxEf=eligible.reduce((m,s)=>{ const e=s.effective_from||"2000-01-01"; return e>m?e:m; },"2000-01-01");
    return eligible.filter(s=>(s.effective_from||"2000-01-01")===maxEf);
  }

  function scheduleLabel(s){
    if(!s) return "Chưa chọn lịch";
    return "Buổi "+(s.session_no || 1)+": "+(daysMap[s.weekday] || "?")+" "+String(s.start_time || "").slice(0,5)+"–"+String(s.end_time || "").slice(0,5)+(s.rooms?.room_name ? " • "+s.rooms.room_name : "");
  }

  function renderScheduleSummary(schedules){
    if(!schedules || !schedules.length){
      return '<span style="color:var(--ink-light);font-size:.82rem">Chưa có lịch học</span>';
    }
    const grouped = groupSchedulesBySession(schedules);
    return Object.keys(grouped).map(Number).sort((a,b)=>a-b).map(no => {
      const items = (grouped[no] || [])
        .slice()
        .sort((a,b)=>Number(a.weekday || 0)-Number(b.weekday || 0) || String(a.start_time || "").localeCompare(String(b.start_time || "")))
        .map(s => {
          const time = String(s.start_time || "").slice(0,5)+"-"+String(s.end_time || "").slice(0,5);
          return esc((daysMap[s.weekday] || "?")+" "+time+(s.rooms?.room_name ? " "+s.rooms.room_name : ""));
        })
        .join("; ");
      return '<div style="display:flex;gap:8px;align-items:flex-start;margin-bottom:6px;line-height:1.45">'+
        '<span style="flex:0 0 auto;font-size:.82rem;font-weight:800;color:var(--navy)">Buổi '+no+':</span>'+
        '<span style="font-size:.82rem;font-weight:600;color:var(--ink-mid)">'+items+'</span>'+
      '</div>';
    }).join("");
  }

  function groupSchedulesBySession(schedules){
    const map = {};
    (schedules || []).forEach(s => {
      const no = Number(s.session_no || 1);
      if(!map[no]) map[no] = [];
      map[no].push(s);
    });
    return map;
  }

  function scheduleGroupText(schedules){
    return (schedules || [])
      .slice()
      .sort((a,b)=>Number(a.weekday || 0)-Number(b.weekday || 0) || String(a.start_time || "").localeCompare(String(b.start_time || "")))
      .map(s => {
        const time = String(s.start_time || "").slice(0,5)+"-"+String(s.end_time || "").slice(0,5);
        return (daysMap[s.weekday] || "?")+" "+time+(s.rooms?.room_name ? " "+s.rooms.room_name : "");
      })
      .join("; ");
  }

  function dateFromStr(value){
    return new Date(String(value).slice(0,10)+"T00:00:00");
  }

  function dateToStr(date){
    return date.getFullYear()+"-"+String(date.getMonth()+1).padStart(2,"0")+"-"+String(date.getDate()).padStart(2,"0");
  }

  function addDays(date, count){
    const next = new Date(date);
    next.setDate(next.getDate() + count);
    return next;
  }

  function getSchedulesForDate(dateValue){
    const date = dateFromStr(dateValue);
    const wd = date.getDay() === 0 ? 7 : date.getDay();
    return getSchedulesForMonth(_cachedClass?.class_schedules || [], date.getMonth(), date.getFullYear())
      .filter(s => Number(s.weekday) === Number(wd));
  }

  function getScheduleForAttendance(dateValue, scheduleId, sessionNo){
    const sid = Number(scheduleId || 0);
    const date = dateFromStr(dateValue);
    const wd = date.getDay() === 0 ? 7 : date.getDay();
    const allSchedules = _cachedClass?.class_schedules || [];
    if(sid){
      const direct = allSchedules.find(s => Number(s.id) === sid);
      if(direct) return direct;
    }
    const schedules = getSchedulesForMonth(allSchedules, date.getMonth(), date.getFullYear())
      .filter(s => Number(s.weekday) === Number(wd));
    const no = Number(sessionNo || 0);
    return schedules.find(s => Number(s.session_no || 1) === no) || schedules[0] || null;
  }

  function hasAttendanceSessionEnded(dateValue, scheduleId, sessionNo){
    const schedule = getScheduleForAttendance(dateValue, scheduleId, sessionNo);
    const endTime = String(schedule?.end_time || "").slice(0, 5);
    if(!/^\d{2}:\d{2}$/.test(endTime)) return false;
    const startTime = String(schedule?.start_time || "").slice(0, 5);
    const endAt = new Date(String(dateValue).slice(0,10)+"T"+endTime+":00");
    if(/^\d{2}:\d{2}$/.test(startTime) && endTime <= startTime){
      endAt.setDate(endAt.getDate() + 1);
    }
    return new Date() >= endAt;
  }

  function getSessionDatesFromBaseDate(dateValue){
    const baseSchedules = getSchedulesForDate(dateValue);
    if(!baseSchedules.length) return { sessionNo: null, dates: [], scheduleMap: new Map() };
    const sessionNo = Number(baseSchedules[0].session_no || 1);
    const baseDate = dateFromStr(dateValue);
    const baseWd = baseDate.getDay() === 0 ? 7 : baseDate.getDay();
    const monday = addDays(baseDate, 1 - baseWd);
    const scheduleMap = new Map();
    const dates = [];
    for(let i=0;i<7;i++){
      const date = addDays(monday, i);
      const value = dateToStr(date);
      const matched = getSchedulesForDate(value).filter(s => Number(s.session_no || 1) === sessionNo);
      if(matched.length){
        dates.push(value);
        scheduleMap.set(value, matched);
      }
    }
    return { sessionNo, dates, scheduleMap };
  }

  function buildSelectedClassSessionDatesHtml(baseDate){
    if(!baseDate){
      return '<div style="padding:10px 12px;border:1px dashed #cbd5e1;border-radius:10px;color:var(--ink-light);font-size:.82rem">Chọn một ngày học trên lịch để hệ thống tự lấy các lịch còn lại cùng buổi.</div>';
    }
    const result = getSessionDatesFromBaseDate(baseDate);
    if(!result.dates.length){
      return '<div style="padding:10px 12px;border:1px dashed #fca5a5;border-radius:10px;color:var(--red);font-size:.82rem">Ngày đã chọn không khớp với lịch học nào của lớp.</div>';
    }
    return '<div style="display:grid;gap:8px">'+
      '<div style="font-size:.78rem;color:var(--ink-mid);line-height:1.55">Đã nhận diện <b>Buổi '+result.sessionNo+'</b>. Các ngày dưới đây sẽ dùng chung một bài học:</div>'+
      '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:8px">'+
        result.dates.map(date => {
          const detail = scheduleGroupText(result.scheduleMap.get(date));
          return '<div style="padding:10px 11px;border:1px solid var(--border);border-radius:10px;background:#fff">'+
            '<input class="cvSessionDateChoice" type="hidden" value="'+date+'">'+
            '<div style="font-weight:800;color:var(--navy)">'+esc(date.slice(8,10)+"/"+date.slice(5,7)+"/"+date.slice(0,4))+'</div>'+
            '<div style="font-size:.78rem;color:var(--ink-mid);line-height:1.45">'+esc(detail)+'</div>'+
          '</div>';
        }).join("")+
      '</div>'+
    '</div>';
  }

  function buildClassSessionCalendarHtml(viewMonthValue, selectedDate = ""){
    const view = /^\d{4}-\d{2}$/.test(viewMonthValue || "") ? viewMonthValue : (_currentYear+"-"+String(_currentMonth+1).padStart(2,"0"));
    const year = Number(view.slice(0,4));
    const month = Number(view.slice(5,7)) - 1;
    const first = new Date(year, month, 1);
    const start = addDays(first, -((first.getDay() + 6) % 7));
    const prev = new Date(year, month - 1, 1);
    const next = new Date(year, month + 1, 1);
    const cells = [];
    for(let i=0;i<42;i++){
      const date = addDays(start, i);
      const value = dateToStr(date);
      const inMonth = date.getMonth() === month;
      const schedules = getSchedulesForDate(value);
      const enabled = schedules.length > 0;
      const selected = value === selectedDate;
      const bg = selected ? "var(--navy)" : enabled ? "#eff6ff" : "#f8fafc";
      const color = selected ? "#fff" : enabled ? "var(--navy)" : "#cbd5e1";
      const border = selected ? "var(--navy)" : enabled ? "#bfdbfe" : "#e2e8f0";
      cells.push('<button type="button" '+(enabled ? 'onclick="cvSelectClassSessionBaseDate(\''+value+'\')"' : 'disabled')+
        ' title="'+(enabled ? esc(scheduleGroupText(schedules)) : "Không có lịch học")+'" '+
        'style="min-height:48px;border:1px solid '+border+';border-radius:10px;background:'+bg+';color:'+color+';cursor:'+(enabled?'pointer':'not-allowed')+';opacity:'+(inMonth?'1':'.45')+';font-weight:800;font-family:var(--font-body);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px">'+
          '<span>'+date.getDate()+'</span>'+
          (enabled ? '<span style="font-size:.62rem;font-weight:800">'+esc("B"+(schedules[0].session_no || 1))+'</span>' : '')+
        '</button>');
    }
    const title = "Tháng "+String(month+1).padStart(2,"0")+"/"+year;
    return '<div>'+
      '<input id="cvSessionCalendarMonth" type="hidden" value="'+view+'">'+
      '<input id="cvSessionBaseDate" type="hidden" value="'+esc(selectedDate || "")+'">'+
      '<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:10px">'+
        '<button type="button" onclick="cvRenderClassSessionCalendar(\''+prev.getFullYear()+"-"+String(prev.getMonth()+1).padStart(2,"0")+'\')" class="btn btn-outline btn-sm">‹</button>'+
        '<div style="font-weight:800;color:var(--navy)">'+esc(title)+'</div>'+
        '<button type="button" onclick="cvRenderClassSessionCalendar(\''+next.getFullYear()+"-"+String(next.getMonth()+1).padStart(2,"0")+'\')" class="btn btn-outline btn-sm">›</button>'+
      '</div>'+
      '<div style="display:grid;grid-template-columns:repeat(7,1fr);gap:6px;margin-bottom:6px">'+["T2","T3","T4","T5","T6","T7","CN"].map(d => '<div style="font-size:.7rem;font-weight:800;color:var(--ink-mid);text-align:center">'+d+'</div>').join("")+'</div>'+
      '<div style="display:grid;grid-template-columns:repeat(7,1fr);gap:6px">'+cells.join("")+'</div>'+
    '</div>';
  }

  function scheduleKey(s){
    if(!s) return "";
    return [
      Number(s.session_no || 1),
      Number(s.weekday || 0),
      String(s.start_time || "").slice(0,5),
      String(s.end_time || "").slice(0,5)
    ].join("|");
  }

  function selectedScheduleRows(selectedIds){
    const all = _cachedClass?.class_schedules || [];
    return [...(selectedIds || new Set())]
      .map(id => all.find(s => Number(s.id) === Number(id)))
      .filter(Boolean);
  }

  function getStudentSelectedScheduleIds(studentId, dateValue){
    const history = _studentScheduleHistory?.[studentId] || [];
    if(history.length){
      const targetDate = String(dateValue || todayStr()).slice(0, 10);
      const eligible = history.filter(row => String(row.effective_from || "2000-01-01").slice(0, 10) <= targetDate);
      if(eligible.length){
        const maxEffective = eligible.reduce((max, row) => {
          const value = String(row.effective_from || "2000-01-01").slice(0, 10);
          return value > max ? value : max;
        }, "2000-01-01");
        const selected = new Set(
          eligible
            .filter(row => String(row.effective_from || "2000-01-01").slice(0, 10) === maxEffective)
            .map(row => Number(row.schedule_id))
            .filter(Boolean)
        );
        if(selected.size) return selected;
      }
    }
    return _studentScheduleMap[studentId];
  }

  function getStudentSchedules(studentId, schedules, dateValue){
    const targetSchedules = schedules || [];
    const selectedIds = getStudentSelectedScheduleIds(studentId, dateValue);
    if(!selectedIds || !selectedIds.size) return targetSchedules;

    const direct = targetSchedules.filter(s => selectedIds.has(Number(s.id)));
    if(direct.length) return direct;

    const mapped = [];
    selectedScheduleRows(selectedIds).forEach(selected => {
      const sameSession = targetSchedules.filter(s => Number(s.session_no || 1) === Number(selected.session_no || 1));
      if(!sameSession.length) return;
      const exact = sameSession.find(s => scheduleKey(s) === scheduleKey(selected));
      const sameWeekday = sameSession.find(s => Number(s.weekday || 0) === Number(selected.weekday || 0));
      const fallback = exact || sameWeekday || sameSession[0];
      if(fallback && !mapped.some(s => Number(s.id) === Number(fallback.id))) mapped.push(fallback);
    });
    return mapped.length ? mapped : targetSchedules;
  }

  function isStudentScheduledOn(studentId, dateValue, schedules){
    const date = new Date(dateValue);
    const wd = date.getDay() === 0 ? 7 : date.getDay();
    return getStudentSchedules(studentId, schedules, dateValue).some(s => s.weekday === wd);
  }

  

  function generateStudentOccurrences(studentId, schedules, month, year){
    return generateOccurrences(schedules, month, year).filter(item =>
      getStudentSchedules(studentId, schedules, item.date).some(s => Number(s.id) === Number(item.schedule_id))
    );
  }

  function collectDatesForStudents(students, schedules, month, year){
    const map = new Map();
    (students || []).forEach(s => {
      generateStudentOccurrences(s.student_id, schedules, month, year).forEach(item => {
        map.set(item.date+"_"+item.schedule_id, item);
      });
    });
    if(!map.size) generateOccurrences(schedules, month, year).forEach(item => map.set(item.date+"_"+item.schedule_id, item));
    return [...map.values()].sort((a,b)=>a.date.localeCompare(b.date) || a.session_no-b.session_no);
  }

  function chooseSchedulesForStudent(studentName, schedules){
    const grouped = groupSchedulesBySession(schedules);
    const sessionNos = Object.keys(grouped).map(Number).sort((a,b)=>a-b);
    const picks = [];
    for(const no of sessionNos){
      const options = grouped[no];
      const checked = document.querySelector('input[name="cv_schedule_session_'+no+'"]:checked');
      const selectedId = checked ? Number(checked.value) : Number(options[0]?.id);
      const selected = options.find(s => Number(s.id) === selectedId);
      if(!selected){
        alert("Vui lòng chọn lịch cho Buổi "+no+".");
        return null;
      }
      picks.push(selected);
    }
    return picks;
  }

  function buildSchedulePickerHtml(schedules, selectedScheduleIds = new Set()){
    const grouped = groupSchedulesBySession(schedules);
    const sessionNos = Object.keys(grouped).map(Number).sort((a,b)=>a-b);
    if(!sessionNos.length) {
      return '<p style="font-size:13px;color:var(--ink-light)">Lớp chưa có lịch học để chọn.</p>';
    }
    const rows = sessionNos.map(no => {
      const checkedIndex = Math.max(0, grouped[no].findIndex(s => selectedScheduleIds.has(Number(s.id))));
      const options = grouped[no].map((s, idx) => `
        <label style="display:block;margin:4px 0;cursor:pointer">
          <input type="radio" name="cv_schedule_session_${no}" value="${s.id}" ${idx === checkedIndex ? "checked" : ""} style="width:15px;height:15px;accent-color:var(--navy);vertical-align:middle;margin-right:6px">
          <span>${esc((daysMap[s.weekday] || "?")+" "+String(s.start_time || "").slice(0,5)+"–"+String(s.end_time || "").slice(0,5)+(s.rooms?.room_name ? " • "+s.rooms.room_name : ""))}</span>
        </label>
      `).join("");
      return `<tr><td style="font-weight:800;color:var(--navy);white-space:nowrap">Buổi ${no}</td><td>${options}</td></tr>`;
    }).join("");
    return `
      <div style="overflow-x:auto;margin-top:10px;border:1px solid var(--border);border-radius:10px">
        <table class="table" style="font-size:.84rem;margin:0">
          <thead><tr><th style="width:110px;text-align:left">Buổi</th><th style="text-align:left">Chọn 1 lịch học</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    `;
  }

  function getMinRoomCapacity(schedules){
    const capacities = (schedules || [])
      .map(s => Number(s?.rooms?.capacity || 0))
      .filter(cap => Number.isFinite(cap) && cap > 0);
    return capacities.length ? Math.min(...capacities) : 0;
  }

  function isMissingRelationError(error){
    const msg = String(error?.message || "").toLowerCase();
    return msg.includes("does not exist") || msg.includes("could not find") || msg.includes("relation");
  }

  

  function fmtSessionDate(value){
    if(!value) return "Chưa chọn ngày học";
    const d = new Date(value);
    if(Number.isNaN(d.getTime())) return "Chưa chọn ngày học";
    return d.toLocaleDateString("vi-VN", {
      weekday: "short",
      day: "2-digit",
      month: "2-digit",
      year: "numeric"
    });
  }

  /* â”€â”€ Attendance status â”€â”€ */
  const statusCycle = ["present","absent","makeup","trial"];
  const statusMap = {
    unmarked:{ text:"—",      cls:""        },
    present:{ text:"Có",     cls:"present" },
    absent: { text:"Vắng",   cls:"absent"  },
    makeup: { text:"Học bù", cls:"makeup"  },
    trial:  { text:"Học thử",cls:"trial"   },
  };
  const attendanceSessionColors = [
    { bg:"#eff6ff", border:"#bfdbfe", text:"#1d4ed8" },
    { bg:"#f0fdf4", border:"#bbf7d0", text:"#15803d" },
    { bg:"#fff7ed", border:"#fed7aa", text:"#c2410c" },
    { bg:"#f5f3ff", border:"#ddd6fe", text:"#7c3aed" },
    { bg:"#fdf2f8", border:"#fbcfe8", text:"#be185d" },
    { bg:"#ecfeff", border:"#a5f3fc", text:"#0e7490" },
    { bg:"#fefce8", border:"#fde68a", text:"#a16207" }
  ];
  function attendanceSessionStyle(sessionNo, part = "cell"){
    const palette = attendanceSessionColors[(Math.max(1, Number(sessionNo || 1)) - 1) % attendanceSessionColors.length];
    if(part === "header"){
      return "background:"+palette.bg+";color:"+palette.text+";border-left:1px solid "+palette.border+";border-right:1px solid "+palette.border+";";
    }
    return "background:"+palette.bg+";border-left:1px solid "+palette.border+";border-right:1px solid "+palette.border+";";
  }

  /* â”€â”€ State â”€â”€ */
  let _classId        = null;
  let _className      = "";
  let _role           = "student";
  let _currentMonth   = new Date().getMonth();
  let _currentYear    = new Date().getFullYear();
  let _cachedClass    = null;
  let _attendanceMap  = {};
  let _activeTab      = "attendance";
  let _studentSearchPool = null;
  let _classSessionExamCatalog = { exam: [], pdf: [] };
  let _classSessionAfterSave = "exams";
  let _classSessionFocusDate = "";
  let _studentScheduleMap = {};
  let _studentScheduleHistory = {};
  let _studentScheduleLoadError = null;
  let _parentStudentIds = new Set();

  function normalizeSearchText(value){
    return String(value || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/đ/g, "d")
      .replace(/Đ/g, "D")
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function getNameInitials(fullName){
    const parts = normalizeSearchText(fullName).split(" ").filter(Boolean);
    return parts.map(part => part[0]).join("");
  }

  function matchesStudentSearch(student, keyword){
    const normKeyword = normalizeSearchText(keyword);
    if(!normKeyword) return false;
    const compactKeyword = normKeyword.replace(/\s+/g, "");
    const nameNorm  = normalizeSearchText(student.full_name);
    const emailNorm = normalizeSearchText(student.email);
    const phoneNorm = _role === "admin" ? normalizeSearchText(student.phone) : "";
    const initials  = getNameInitials(student.full_name);

    return [
      nameNorm,
      nameNorm.replace(/\s+/g, ""),
      emailNorm,
      phoneNorm,
      initials,
    ].some(value => value && value.includes(compactKeyword));
  }

  function canTakeAttendance(role = _role){
    return ["class.attendance.view", "class.attendance.take", "class.attendance.update"]
      .some(key => window.AppPermissions?.has?.(key, role === "admin"));
  }

  function canManageClassContent(role = _role){
    return ["classes.update", "classes.staff.assign"]
      .some(key => window.AppPermissions?.has?.(key, role === "admin"));
  }

  function canManageClassStudents(role = _role){
    return ["class.students.add", "class.students.transfer", "class.students.remove"]
      .some(key => window.AppPermissions?.has?.(key, role === "admin"));
  }

  function canDeleteClasses(role = _role){
    return window.AppPermissions?.has?.("classes.delete", role === "admin") ?? role === "admin";
  }

  function canManageClassSessions(role = _role){
    return ["class.sessions.create", "class.sessions.update", "class.sessions.delete"]
      .some(key => window.AppPermissions?.has?.(key, role === "admin"));
  }

  function canEvaluateClassSession(role = _role){
    return ["class.evaluations.view", "class.evaluations.update", "class.evaluations.send"]
      .some(key => window.AppPermissions?.has?.(key, role === "admin"));
  }

  

  function buildSessionMapByDate(sessions){
    const map = {};
    (sessions || []).forEach(session => {
      const date = String(session?.session_date || "").slice(0,10);
      if(date && session?.id && !map[date]) map[date] = session;
    });
    return map;
  }

  function renderAttendanceDateHeader(item, sessionMap, role, minWidth){
    const d = item.date;
    const session = sessionMap?.[d];
    const baseStyle = "min-width:"+minWidth+"px;white-space:nowrap;"+attendanceSessionStyle(item.session_no, "header");
    const label = d.slice(8,10)+"/"+d.slice(5,7);
    if(canEvaluateClassSession(role) && session?.id && d <= todayStr()){
      const scoreButton = '<button type="button" onclick="cvOpenSessionScoreModal(\''+session.id+'\',\''+d+'\',\''+(item.schedule_id || 0)+'\')" title="Nhập điểm BTVN / Đề luyện tập" aria-label="Nhập điểm ngày '+label+'" style="border:0;background:rgba(255,255,255,.16);color:inherit;border-radius:7px;padding:4px 6px;font:inherit;font-weight:800;cursor:pointer;line-height:1">📝</button>';
      return '<th class="center" data-attendance-date="'+d+'" style="'+baseStyle+'">'+
        '<button type="button" onclick="openSessionEvaluation(\''+session.id+'\')" title="Nhận xét buổi học" aria-label="Nhận xét buổi học ngày '+label+'" '+
          'style="border:0;background:rgba(255,255,255,.16);color:inherit;border-radius:8px;padding:5px 7px;font:inherit;font-weight:800;cursor:pointer;line-height:1;display:inline-flex;align-items:center;gap:4px">'+
          label+'<span aria-hidden="true" style="font-size:.78em;opacity:.9">✎</span>'+
        '</button>'+scoreButton+
      '</th>';
    }
    return '<th class="center" data-attendance-date="'+d+'" style="'+baseStyle+'">'+label+'</th>';
  }

  async function getStudentSearchPool(){
    if(_studentSearchPool) return _studentSearchPool;
    const sb = getSb();
    const selectFields = window.AppPermissions?.has?.("class.students.view", _role === "admin")
      ? "id,full_name,email,phone"
      : "id,full_name,email";
    const { data, error } = await sb
      .from("users")
      .select(selectFields)
      .eq("role","student")
      .order("full_name");
    if(error) throw error;
    _studentSearchPool = data || [];
    return _studentSearchPool;
  }

  /* â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
     OVERLAY â€” táº¡o 1 láº§n, dÃ¹ng láº¡i
  â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â• */
  function getOrCreateOverlay(){
    let ov = document.getElementById("classViewOverlay");
    if(!ov){
      ov = document.createElement("div");
      ov.id = "classViewOverlay";
      ov.style.cssText =
        "display:none;position:fixed;inset:0;background:var(--cream);z-index:200;"+
        "flex-direction:column;overflow:hidden;font-family:var(--font-body);min-height:0";
      document.body.appendChild(ov);
    }
    return ov;
  }

  /* â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
     ENTRY POINT â€” gá»i tá»« má»i role
  â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â• */
  window.openClassView = async function(classId, className){
    _classId      = classId;
    _className    = className;
    _role         = window._currentRole || "student";
    _activeTab    = "attendance";
    _currentMonth = new Date().getMonth();
    _currentYear  = new Date().getFullYear();
    _parentStudentIds = new Set();

    if(_role === "parent" && window._currentUserId){
      const { data: parentLinks } = await getSb()
        .from("parent_students")
        .select("student_id")
        .eq("parent_id", window._currentUserId)
        .is("revoked_at", null);
      _parentStudentIds = new Set((parentLinks || []).map(row => row.student_id).filter(Boolean));
    }

    window._classId   = classId;
    window._className = className;
    if(!window._openingClassFromUrl && window.parent && window.parent !== window){
      const page = "class.html?openClassId=" + encodeURIComponent(classId) +
        "&className=" + encodeURIComponent(className || "Chi tiết lớp");
      window.parent.postMessage({ type: "dashboard:navigate-frame", page }, "*");
    }

    const ov = getOrCreateOverlay();
    ov.style.display = "flex";
    ov.innerHTML =
      buildTopbar(className) +
      '<div id="cvBody" style="flex:1;overflow-y:auto;padding:22px 24px;min-height:0">'+
        '<p style="color:var(--ink-light)">Đang tải...</p>'+
      "</div>";

    await loadAndRender();
  };

  function buildTopbar(title){
    const role = window._currentRole || "student";
    let actionBtns = "";
    if(canManageClassContent(role)){
      actionBtns =
        '<button onclick="cvOpenSupplementarySessionModal()" style="'+
        'background:#c8962a;color:#fff;border:none;padding:6px 14px;'+
        'border-radius:7px;font-size:.82rem;font-weight:700;cursor:pointer;font-family:var(--font-body)">'+
        '+ Thêm buổi dạy bổ sung</button>'+
        '<button onclick="cvEditClass()" style="'+
        'background:var(--gold);color:var(--navy);border:none;padding:6px 14px;'+
        'border-radius:7px;font-size:.82rem;font-weight:700;cursor:pointer;font-family:var(--font-body)">'+
        '✏ Sửa</button>'+
        (canDeleteClasses(role)
          ? '<button onclick="cvDeleteClass()" style="'+
            'background:rgba(239,68,68,.15);color:#fca5a5;border:1px solid rgba(239,68,68,.3);'+
            'padding:6px 14px;border-radius:7px;font-size:.82rem;font-weight:700;'+
            'cursor:pointer;font-family:var(--font-body)">🗑 Xóa</button>'
          : "");
    }
    return (
      '<div style="height:56px;background:var(--navy);color:#fff;display:flex;'+
      'align-items:center;gap:12px;padding:0 20px;flex-shrink:0;'+
      'box-shadow:0 2px 8px rgba(0,0,0,.25)">'+
        '<button onclick="closeClassView()" style="background:rgba(255,255,255,.12);'+
        'border:1px solid rgba(255,255,255,.2);color:#fff;padding:5px 14px;border-radius:7px;'+
        'font-size:.82rem;font-weight:600;cursor:pointer;font-family:var(--font-body)" title="Quay lại" aria-label="Quay lại">←</button>'+
        '<span style="font-family:var(--font-display);font-size:1.1rem;flex:1;white-space:nowrap;'+
        'overflow:hidden;text-overflow:ellipsis">'+title+"</span>"+
        '<div style="display:flex;gap:8px;align-items:center">'+
          actionBtns+
        "</div>"+
      "</div>"
    );
  }

  window.closeClassView = function(){
    const ov = document.getElementById("classViewOverlay");
    if(ov) ov.style.display = "none";
  };

  window.cvEditClass = function(){
    if(window.fillEditClass) window.fillEditClass(_classId);
  };

  window.cvDeleteClass = async function(){
    if(!canManageClassContent(_role) && !canDeleteClasses(_role)) return;
    const sb = getSb();
    if(canDeleteClasses(_role)){
      if(!confirm("Xóa hoàn toàn lớp \""+_className+"\"? Hành động không thể hoàn tác.")) return;
      const { error } = await sb.from("classes").delete().eq("id",_classId);
      if(error){ alert("Lỗi xóa: "+error.message); return; }
      await window.AppAdminTools?.recordAudit?.("class_deleted", {
        target_type: "class",
        target_id: _classId,
        class_name: _className,
      });
    } else {
      if(!confirm("Ẩn lớp \""+_className+"\"?")) return;
      const { error } = await sb.from("classes").update({hidden:true}).eq("id",_classId);
      if(error){ alert("Lỗi ẩn lớp: "+error.message); return; }
      await window.AppAdminTools?.recordAudit?.("class_hidden", {
        target_type: "class",
        target_id: _classId,
        class_name: _className,
      });
    }
    window.closeClassView();
    if(window.loadMyClasses) window.loadMyClasses();
  };

  /* â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
     LOAD & RENDER SHELL
  â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â• */
  async function loadAndRender(){
    const sb = getSb();
    const body = document.getElementById("cvBody");
    if(!body) return;

    const { data, error } = await sb.from("classes").select([
      "id,class_name,tuition_fee,tuition_type,makeup_fee,tuition_history,sessions_per_week",
      "grades(name),subjects(name)",
      "class_schedules(id,session_no,weekday,start_time,end_time,effective_from,rooms:rooms(room_name,capacity))",
      "students:class_students!fk_class(id,student_id,joined_at,left_at,is_trial,tuition_starts_on,user:users!fk_student(id,full_name,school))"
    ].join(",")).eq("id",_classId).single();

    if(error){
      body.innerHTML = "<p style='color:var(--red);padding:20px'>Lỗi: "+error.message+"</p>";
      return;
    }
    data.students=mergeClassStudentRows(data.students || []);
    _cachedClass = data;
    renderShell();
    const { data: chosenSchedules, error: chosenScheduleError } = await sb
      .from("class_student_schedules")
      .select("student_id,schedule_id,session_no,effective_from")
      .eq("class_id", _classId);
    _studentScheduleMap = {};
    _studentScheduleHistory = {};
    _studentScheduleLoadError = chosenScheduleError || null;
    if(chosenScheduleError){
      console.warn("Không tải được lịch học riêng của học sinh:", chosenScheduleError);
    }
    (chosenSchedules || []).forEach(row => {
      if(!_studentScheduleHistory[row.student_id]) _studentScheduleHistory[row.student_id] = [];
      _studentScheduleHistory[row.student_id].push(row);
    });
    Object.keys(_studentScheduleHistory).forEach(studentId => {
      const selected = getStudentSelectedScheduleIds(studentId, todayStr());
      if(selected?.size) _studentScheduleMap[studentId] = selected;
    });
    if(_activeTab === "attendance") await renderAttendanceTab();
    else await renderExamsTab();
  }

  function renderShell(){
    const data  = _cachedClass;
    const role  = _role;
    const today = todayStr();
    const selectedMonth = _currentYear + "-" + String(_currentMonth + 1).padStart(2, "0");
    const rate = window.TuitionCalculation.classRateForMonth(data, selectedMonth);
    const activeCount = (data.students||[]).filter(s=>!s.left_at||s.left_at.slice(0,10)>=today).length;

    const schThisMonth = getSchedulesForMonth(data.class_schedules||[], _currentMonth, _currentYear);
    const roomCapacity = getMinRoomCapacity(schThisMonth);
    const shouldWarnCapacity = (role === "admin" || role === "teacher" || role === "assistant") && roomCapacity > 0 && activeCount >= roomCapacity;
    const scheduleHtml = renderScheduleSummary(schThisMonth);
    const capacityWarningHtml = shouldWarnCapacity
      ? '<div style="margin-top:10px;padding:10px 12px;border-radius:10px;'+
        'background:'+(activeCount > roomCapacity ? 'rgba(239,68,68,.12)' : 'rgba(245,158,11,.12)')+';'+
        'border:1px solid '+(activeCount > roomCapacity ? 'rgba(239,68,68,.28)' : 'rgba(245,158,11,.28)')+';'+
        'color:'+(activeCount > roomCapacity ? '#b91c1c' : '#92400e')+';font-size:.82rem;font-weight:600">'+
        '⚠ Cảnh báo: Số lượng học sinh hiện tại ('+activeCount+') '+
        (activeCount > roomCapacity ? 'đã vượt quá' : 'đã chạm tới')+
        ' sức chứa phòng học ('+roomCapacity+').'+
        '</div>'
      : '';

    const body = document.getElementById("cvBody");
    if(!body) return;

    body.innerHTML =
      '<div style="background:var(--white);border-radius:12px;padding:16px 18px;'+
      'box-shadow:var(--shadow-sm);margin-bottom:16px;border-top:3px solid var(--gold)">'+
        '<div style="display:flex;flex-wrap:wrap;gap:16px;align-items:center;justify-content:space-between">'+
          '<div>'+
            '<div style="font-size:.72rem;font-weight:700;text-transform:uppercase;letter-spacing:.06em;'+
            'color:var(--ink-light);margin-bottom:5px">Thông tin lớp</div>'+
            '<div style="margin-bottom:5px">'+scheduleHtml+'</div>'+
            '<div style="font-size:.82rem;color:var(--ink-mid)">'+
            '💰 '+formatTuition(rate.tuition_fee, rate.tuition_type)+
            ' &nbsp;•&nbsp; 👨‍🎓 '+activeCount+' học sinh'+
            (data.subjects?.name?' &nbsp;•&nbsp; 📚 '+data.subjects.name:'')+
            (data.grades?.name?' &nbsp;•&nbsp; 🏫 Khối '+data.grades.name:'')+
            '</div>'+
            capacityWarningHtml+
        '</div>'+
        '<div style="display:flex;gap:8px;align-items:center;flex-shrink:0">'+
          '<button onclick="cvPrevMonth()" class="btn btn-outline btn-sm" style="padding:4px 12px;font-size:1rem">‹</button>'+
          '<span style="font-weight:700;font-size:.92rem;color:var(--navy);white-space:nowrap">'+
          'Tháng '+(_currentMonth+1)+'/'+_currentYear+'</span>'+
            '<button onclick="cvNextMonth()" class="btn btn-outline btn-sm" style="padding:4px 12px;font-size:1rem">›</button>'+
          '</div>'+
        '</div>'+
      '</div>'+

      '<div style="display:'+(role==="student"?"none":"flex")+';gap:4px;margin-bottom:16px;background:var(--surface);'+
      'border-radius:10px;padding:4px;width:fit-content">'+
        '<button id="cvTab_attendance" onclick="cvSwitchTab(\'attendance\')" '+
        'style="padding:7px 20px;border:none;border-radius:7px;font-size:.83rem;font-weight:600;'+
        'cursor:pointer;font-family:var(--font-body);background:var(--navy);color:var(--gold-light)">'+
        '📋 Điểm danh</button>'+
        '<button id="cvTab_exams" onclick="cvSwitchTab(\'exams\')" '+
        'style="padding:7px 20px;border:none;border-radius:7px;font-size:.83rem;font-weight:600;'+
        'cursor:pointer;font-family:var(--font-body);background:transparent;color:var(--ink-mid);'+(role==="student"?'display:none;':'')+'">'+
        '📘 Học tập</button>'+
      '</div>'+
      (['admin','teacher','assistant'].includes(role) ? '<div style="margin-bottom:12px"><button type="button" class="btn btn-outline btn-sm" onclick="MakeupLearning.open(\''+_classId+'\')">Học bù qua video</button></div>' : '')+
      '<div id="cvTabContent">Đang tải...</div>';
  }

  window.cvSwitchTab = async function(tab){
    if(_role === "student" && tab === "exams") tab = "attendance";
    _activeTab = tab;
    ["attendance","exams"].forEach(t=>{
      const btn = document.getElementById("cvTab_"+t);
      if(!btn) return;
      btn.style.background = t===tab ? "var(--navy)" : "transparent";
      btn.style.color      = t===tab ? "var(--gold-light)" : "var(--ink-mid)";
    });
    if(tab==="attendance") await renderAttendanceTab();
    else await renderExamsTab();
  };

  window.cvFocusAttendanceDate = function(dateValue = todayStr()){
    const header = document.querySelector('[data-attendance-date="'+String(dateValue).slice(0,10)+'"]');
    if(!header) return false;
    header.scrollIntoView({behavior:"smooth",block:"nearest",inline:"center"});
    const oldOutline = header.style.outline;
    header.style.outline = "3px solid #f59e0b";
    header.style.outlineOffset = "-3px";
    setTimeout(() => { header.style.outline = oldOutline; header.style.outlineOffset = ""; }, 2200);
    return true;
  };

  window.cvPrevMonth = async function(){
    _currentMonth--; if(_currentMonth<0){_currentMonth=11;_currentYear--;}
    renderShell();
    if(_activeTab==="attendance") await renderAttendanceTab();
    else await renderExamsTab();
  };
  window.cvNextMonth = async function(){
    _currentMonth++; if(_currentMonth>11){_currentMonth=0;_currentYear++;}
    renderShell();
    if(_activeTab==="attendance") await renderAttendanceTab();
    else await renderExamsTab();
  };

  window.cvOpenClassGame = function(){
    if(!_classId) return;
    location.href = "game.html?action=create_room&classId=" + encodeURIComponent(_classId);
  };

  /* â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
     TAB ÄIá»‚M DANH
  â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â• */
  async function renderAttendanceTab(){
    const tc = document.getElementById("cvTabContent"); if(!tc) return;
    const data = _cachedClass, sb = getSb();
    const role   = _role;
    const mStart = monthStart(_currentMonth, _currentYear);
    const mEnd   = monthEnd(_currentMonth, _currentYear);
    const today  = todayStr();

    const schedulesThisMonth = getSchedulesForMonth(data.class_schedules||[], _currentMonth, _currentYear);
    const visibleStudents = mergeClassStudentRows(data.students||[]).filter(s=>{
      if(role === "parent" && !_parentStudentIds.has(s.student_id)) return false;
      return classStudentOverlapsMonth(s,mStart,mEnd);
    });
    const dates = role === "student"
      ? generateStudentOccurrences(window._currentUserId, schedulesThisMonth, _currentMonth, _currentYear)
      : collectDatesForStudents(visibleStudents, schedulesThisMonth, _currentMonth, _currentYear);
    const scheduleLoadWarning = _studentScheduleLoadError && ["admin","teacher","assistant"].includes(role)
      ? '<div style="margin-bottom:10px;padding:10px 12px;border:1px solid #fbbf24;background:#fffbeb;color:#92400e;border-radius:10px;font-size:.86rem;font-weight:700">'+
        'Chưa tải được lịch học riêng của học sinh, bảng điểm danh có thể chưa chia đúng lịch. Lỗi: '+esc(_studentScheduleLoadError.message || _studentScheduleLoadError)+
        '</div>'
      : "";
    let evaluationSessions = [];
    if(canEvaluateClassSession(role)){
      const { data: storedSessions, error: sessionLoadError } = await sb
        .from("class_sessions")
        .select("id,lesson_id,session_order,session_date,exam_id,pdf_exam_id,starts_at,ends_at,created_at")
        .eq("class_id",_classId)
        .order("session_date",{ascending:true});
      if(!sessionLoadError){
        evaluationSessions = storedSessions || [];
      }
    }

    const {data:attData} = await sb.from("attendance").select("student_id,date,status,status_overridden,schedule_id")
      .eq("class_id",_classId).gte("date",mStart).lte("date",mEnd);
    _attendanceMap = {};
    (attData||[]).forEach(a=>{ _attendanceMap[a.student_id+"_"+a.date+"_"+(a.schedule_id || 0)]=a.status; });
    const evaluationSessionMap = buildSessionMapByDate(evaluationSessions);

    const { data: trialReqs } = await sb.from("trial_lesson_requests")
      .select("id,student_id,trial_class_id,trial_session_1_at,trial_session_2_at,trial_sessions,managed_in_class,status")
      .eq("trial_class_id", _classId);

    const _trialDateMap = {};
    const trialOccurrenceKeys = new Set();
    window.ClassTrials?.setContext({classId:_classId,className:_className,requests:trialReqs || [],schedules:data.class_schedules || [],refresh:loadAndRender});
    (trialReqs || []).forEach(tr => {
      if (tr.student_id) {
        (tr.trial_sessions || []).forEach(session => {
          if (!session.date) return;
          const membership=visibleStudents.find(s=>s.student_id===tr.student_id);
          if(membership?.left_at && session.date>membership.left_at.slice(0,10))return;
          _trialDateMap[tr.student_id + "_" + session.date] = true;
          trialOccurrenceKeys.add(tr.student_id + "_" + session.date + "_" + session.schedule_id);
          if(session.date < mStart || session.date > mEnd || !visibleStudents.some(s=>s.student_id===tr.student_id))return;
          const schedule=(data.class_schedules||[]).find(s=>Number(s.id)===Number(session.schedule_id));
          if(schedule && !dates.some(item=>item.date===session.date && Number(item.schedule_id)===Number(session.schedule_id)))
            dates.push({date:session.date,schedule_id:Number(session.schedule_id),session_no:Number(session.session_no)||1,schedule});
        });
        if (!tr.trial_sessions?.length && tr.trial_session_1_at) {
          _trialDateMap[tr.student_id + "_" + tr.trial_session_1_at.slice(0, 10)] = true;
        }
        if (!tr.trial_sessions?.length && tr.trial_session_2_at) {
          _trialDateMap[tr.student_id + "_" + tr.trial_session_2_at.slice(0, 10)] = true;
        }
      }
    });

    dates.sort((a,b)=>a.date.localeCompare(b.date)||a.session_no-b.session_no);
    (attData || []).forEach(a => {
      if (!a.status_overridden && _trialDateMap[a.student_id + "_" + a.date]) {
        _attendanceMap[a.student_id + "_" + a.date + "_" + (a.schedule_id || 0)] = "trial";
      }
    });

    if(role === "student"){
      const uid = window._currentUserId;
      let dateHeaders="";
      dates.forEach(item=>{
        dateHeaders += renderAttendanceDateHeader(item, evaluationSessionMap, role, 58);
      });
      const me = visibleStudents.find(s => s.student_id === uid);
      if(!me){
        tc.innerHTML = '<p style="color:var(--ink-light);font-size:.85rem">Không tìm thấy dữ liệu điểm danh của bạn trong tháng này.</p>';
        return;
      }
      const joined=me.joined_at?me.joined_at.slice(0,10):"0000-00-00";
      const left  =me.left_at  ?me.left_at.slice(0,10)  :"9999-99-99";
      let myCells="";
      dates.forEach(item=>{
        const d = item.date, scheduleId = item.schedule_id;
        const cellStyle = 'padding:4px;'+attendanceSessionStyle(item.session_no);
        if(!getStudentSchedules(me.student_id, schedulesThisMonth, d).some(s => Number(s.id) === scheduleId) && !trialOccurrenceKeys.has(me.student_id+"_"+d+"_"+scheduleId)){
          myCells+='<td class="center" style="'+cellStyle+'"></td>';
          return;
        }
        if(d>left){
          const status=_attendanceMap[me.student_id+"_"+d+"_"+scheduleId]||_attendanceMap[me.student_id+"_"+d+"_0"]||"absent";
          const sm=statusMap[status]||statusMap.absent;
          myCells+='<td class="center" style="'+cellStyle+'"><span class="att-btn '+sm.cls+'" style="cursor:default;font-weight:700">'+ sm.text+'</span></td>';
        } else {
          const isTrial = Boolean(_trialDateMap[me.student_id + "_" + d]);
          const defaultStatus = isTrial ? "trial" : (isClassStudentEnrolledOn(me,d) ? "present" : "absent");
          const status=_attendanceMap[me.student_id+"_"+d+"_"+scheduleId]||_attendanceMap[me.student_id+"_"+d+"_0"]||defaultStatus;
          const sm=statusMap[status]||statusMap.present;
          myCells+='<td class="center" style="'+cellStyle+'"><span class="att-btn '+sm.cls+'" style="cursor:default;font-weight:700">'+ sm.text+'</span></td>';
        }
      });
      const myRow =
        '<tr style="background:var(--gold-pale)">'+
          '<td style="text-align:left;font-weight:700;position:sticky;left:0;background:var(--gold-pale);z-index:1;'+
          'border-right:1px solid var(--border);padding:6px 10px">'+
          (me.user?.full_name || "Tôi")+' <span style="font-size:.7rem;color:var(--gold)">(Tôi)</span>'+
          "</td>"+myCells+
        "</tr>";
      tc.innerHTML = scheduleLoadWarning +
        '<div style="overflow-x:auto;border-radius:10px;border:1px solid var(--border)">'+
        '<table class="table" style="font-size:.8rem">'+
        "<thead><tr>"+
        '<th style="text-align:left;min-width:130px;position:sticky;left:0;background:var(--navy);z-index:1">Học sinh</th>'+
        dateHeaders+
        "</tr></thead><tbody>"+myRow+"</tbody></table></div>"+
        '<div style="margin-top:22px">'+
          '<div style="display:flex;align-items:center;gap:8px;margin-bottom:12px">'+
            '<div style="font-family:var(--font-display);font-size:1.05rem;color:var(--navy);font-weight:700">Học tập</div>'+
            '<div style="height:1px;flex:1;background:var(--border)"></div>'+
          '</div>'+
          '<div id="cvStudentInlineLearning">Đang tải học tập...</div>'+
        '</div>';
      await renderExamsContent(document.getElementById("cvStudentInlineLearning"));
      return;
      let rowsHtml="";
      visibleStudents.forEach(s=>{
        const isMe = s.student_id === uid;
        const joined=s.joined_at?s.joined_at.slice(0,10):"0000-00-00";
        const left  =s.left_at  ?s.left_at.slice(0,10)  :"9999-99-99";
        let cells="";
        dates.forEach(d=>{
          if(d>left){
            const status=_attendanceMap[s.student_id+"_"+d]||"absent";
            const sm=statusMap[status]||statusMap.absent;
            cells+='<td class="center" style="padding:4px"><span class="att-btn '+sm.cls+'" style="cursor:default;'+(isMe?"font-weight:700":"")+'">'+ sm.text+'</span></td>';
          } else {
            const defaultStatus = isClassStudentEnrolledOn(s,d) ? "present" : "absent";
            const status=_attendanceMap[s.student_id+"_"+d]||defaultStatus;
            const sm=statusMap[status]||statusMap.present;
            cells+='<td class="center" style="padding:4px"><span class="att-btn '+sm.cls+'" style="cursor:default;'+(isMe?"font-weight:700":"")+'">'+ sm.text+'</span></td>';
          }
        });
        rowsHtml+="<tr"+(isMe?' style="background:var(--gold-pale)"':"")+">"+
          '<td style="text-align:left;font-weight:'+(isMe?"700":"600")+';position:sticky;left:0;'+
          'background:'+(isMe?"var(--gold-pale)":"#fff")+';z-index:1;'+
          'border-right:1px solid var(--border);padding:6px 10px">'+
          s.user.full_name+(isMe?' <span style="font-size:.7rem;color:var(--gold)">(Tôi)</span>':"")+
          "</td>"+cells+"</tr>";
      });
      tc.innerHTML = scheduleLoadWarning +
        '<div style="overflow-x:auto;border-radius:10px;border:1px solid var(--border)">'+
        '<table class="table" style="font-size:.8rem">'+
        "<thead><tr>"+
        '<th style="text-align:left;min-width:130px;position:sticky;left:0;background:var(--navy);z-index:1">Học sinh</th>'+
        dateHeaders+
        "</tr></thead><tbody>"+rowsHtml+"</tbody></table></div>";
      return;
    }

    let rowsHtml="";
    visibleStudents.forEach(s=>{
      const isActive=!s.left_at||s.left_at.slice(0,10)>=today;
      const joined  =s.joined_at?s.joined_at.slice(0,10):"0000-00-00";
      const left    =s.left_at  ?s.left_at.slice(0,10)  :"9999-99-99";
      let cells="";
      dates.forEach(item=>{
        const d = item.date, scheduleId = item.schedule_id, sessionNo = item.session_no;
        const cellStyle = 'padding:4px;'+attendanceSessionStyle(sessionNo);
          if(!getStudentSchedules(s.student_id, schedulesThisMonth, d).some(sc => Number(sc.id) === scheduleId) && !trialOccurrenceKeys.has(s.student_id+"_"+d+"_"+scheduleId)){
          cells+='<td class="center" style="'+cellStyle+'"></td>';
          return;
        }
        if(d>left){
          const status=_attendanceMap[s.student_id+"_"+d+"_"+scheduleId]||_attendanceMap[s.student_id+"_"+d+"_0"]||"absent";
          const key="cvatt_"+s.student_id+"_"+d+"_"+scheduleId;
          const sm=statusMap[status]||statusMap.absent;
          cells+='<td class="center" style="'+cellStyle+'">'+
            (canTakeAttendance(role)
              ? '<button id="'+key+'" class="att-btn '+sm.cls+'" '+
                'onclick="cvToggleAtt(\''+_classId+'\',\''+s.student_id+'\',\''+d+'\',\''+status+'\',\''+scheduleId+'\',\''+sessionNo+'\')">'+
                sm.text+'</button>'
              : '<span class="att-btn '+sm.cls+'" style="cursor:default;font-weight:700">'+sm.text+'</span>')+
            '</td>';
        } else {
          const isTrial = Boolean(_trialDateMap[s.student_id + "_" + d]);
          const defaultStatus = isTrial ? "trial" : (isClassStudentEnrolledOn(s,d) ? "present" : "absent");
          const status=_attendanceMap[s.student_id+"_"+d+"_"+scheduleId]||_attendanceMap[s.student_id+"_"+d+"_0"]||defaultStatus;
          const key="cvatt_"+s.student_id+"_"+d+"_"+scheduleId;
          const sm=statusMap[status]||statusMap.present;
          cells+='<td class="center" style="'+cellStyle+'">'+
            (canTakeAttendance(role)
              ? '<button id="'+key+'" class="att-btn '+sm.cls+'" '+
                'onclick="cvToggleAtt(\''+_classId+'\',\''+s.student_id+'\',\''+d+'\',\''+status+'\',\''+scheduleId+'\',\''+sessionNo+'\')">'+
                sm.text+'</button>'
              : '<span class="att-btn '+sm.cls+'" style="cursor:default;font-weight:700">'+sm.text+'</span>')+
            '</td>';
        }
      });
      const stopBtn = (isActive && canTakeAttendance(role))
        ? '<button onclick="cvStopStudent(\''+_classId+'\',\''+s.student_id+'\')" '+
          'class="btn btn-outline btn-sm" style="font-size:.72rem;padding:4px 10px;border-color:#fecaca;color:#b91c1c;background:#fff5f5">Ngừng học</button>'
        : '<span style="font-size:.72rem;color:var(--ink-light)">—</span>';
      const studentName = s.user?.full_name || "—";
      const studentNameHtml = canTakeAttendance(role)
        ? '<button type="button" onclick="cvOpenEditStudentSchedule(\''+s.student_id+'\',\''+jsArg(studentName)+'\')" '+
          'title="Sửa lịch học của học sinh này" '+
          'style="appearance:none;border:0;background:transparent;padding:0;margin:0;color:var(--navy);font:inherit;font-weight:700;text-align:left;cursor:pointer;text-decoration:underline;text-decoration-style:dotted;text-underline-offset:3px">'+
          esc(studentName)+'</button>'
        : esc(studentName);
      const inlineStopBtn = stopBtn.includes("cvStopStudent")
        ? '<div style="margin-top:5px">'+stopBtn+'</div>'
        : "";
      const editStartBtn = role === "admin" && classEnrollmentPeriods(s).some(p=>p.joined_at && !p.is_trial)
        ? '<div style="margin-top:5px"><button type="button" class="btn btn-outline btn-sm" onclick="cvOpenEnrollmentStart(\''+jsArg(s.student_id)+'\')">Sửa ngày bắt đầu học</button></div>'
        : "";
      rowsHtml+="<tr>"+
        '<td style="text-align:left;font-weight:600;position:sticky;left:0;background:#fff;z-index:1;'+
        'border-right:1px solid var(--border);padding:6px 10px">'+
        studentNameHtml+
        (window.ClassTrials?.studentActions(s) || "")+
        inlineStopBtn+
        editStartBtn+
        (!isActive?'<br><span style="font-size:.7rem;color:var(--ink-light);font-weight:400">nghỉ '+left+"</span>":"")+
        "</td>"+cells+
        "</tr>";
    });

    rowsHtml+=
      '<tr style="background:var(--gold-pale)">'+
      '<td colspan="'+(dates.length+1)+'" style="padding:8px;text-align:left">'+
      '<button onclick="cvClassOff(\''+_classId+'\')" class="btn btn-sm" '+
      'style="background:var(--amber);color:#fff;border:none;box-shadow:0 2px 8px rgba(180,83,9,.2)">📅 Lớp nghỉ hôm nay</button>'+
      "</td></tr>";

    let dateHeaders="";
      dates.forEach(item=>{
        dateHeaders += renderAttendanceDateHeader(item, evaluationSessionMap, role, 62);
      });

    const searchModal=
      '<div id="cvAddStudentModal" class="popup-overlay hidden" style="z-index:1100" onclick="if(event.target===this)cvCloseAddStudent()">'+
      '<div class="popup-card" style="width:min(94vw,640px);padding:0;max-height:88vh">'+
      '<div class="popup-header" style="padding:16px 18px 12px;margin:0;border-bottom:1px solid var(--border)">'+
      '<h3>Thêm học sinh vào lớp</h3>'+
      '<button onclick="cvCloseAddStudent()" class="close-btn" type="button">✕</button>'+
      "</div>"+
      '<div style="padding:16px 18px 18px">'+
      '<label for="cvStudentSearch">Tìm học sinh</label>'+
      '<input id="cvStudentSearch" type="text" placeholder="Nhập tên hoặc email..." oninput="cvSearchStudents()" />'+
      '<button id="cvNewStudentButton" type="button" class="btn btn-outline btn-sm" style="margin-top:10px" onclick="cvOpenNewStudent()">+ Thêm học sinh mới</button>'+
      '<div id="cvSearchResults" style="margin-top:12px;max-height:52vh;overflow-y:auto"></div>'+
      "</div></div></div>";

    tc.innerHTML= scheduleLoadWarning +
      '<div style="margin-bottom:14px;display:flex;gap:8px;flex-wrap:wrap">'+
      '<button onclick="cvOpenAddStudent()" class="btn btn-primary btn-sm">+ Thêm học sinh vào lớp</button>'+
      (canEvaluateClassSession(role) ? '<button onclick="cvOpenOfflineTestScoreModal()" class="btn btn-outline btn-sm">+ Thêm điểm đề kiểm tra</button>' : '')+
      '</div>'+
      '<div style="overflow-x:auto;border-radius:10px;border:1px solid var(--border)">'+
      '<table class="table" style="font-size:.8rem">'+
      "<thead><tr>"+
      '<th style="text-align:left;min-width:130px;position:sticky;left:0;background:var(--navy);z-index:1">Học sinh</th>'+
      dateHeaders+
      "</tr></thead><tbody>"+rowsHtml+"</tbody></table></div>"+
      searchModal;
  }

  function getSessionScoreStudents(dateValue, scheduleId){
    const date = String(dateValue || "").slice(0,10);
    const sid = Number(scheduleId || 0);
    const schedules = getSchedulesForMonth(_cachedClass?.class_schedules || [], dateFromStr(date).getMonth(), dateFromStr(date).getFullYear());
    return (_cachedClass?.students || [])
      .filter(s => {
        if(!isClassStudentEnrolledOn(s,date)) return false;
        const studentSchedules = getStudentSchedules(s.student_id, schedules, date);
        if(!sid) return studentSchedules.length > 0;
        return studentSchedules.some(sc => Number(sc.id) === sid);
      })
      .sort((a,b)=>String(a.user?.full_name || "").localeCompare(String(b.user?.full_name || ""), "vi"));
  }

  function getOfflineTestStudents(){
    return (_cachedClass?.students || [])
      .filter(s => !s.left_at)
      .sort((a,b)=>String(a.user?.full_name || "").localeCompare(String(b.user?.full_name || ""), "vi"));
  }

  function todayValue(){
    const d = new Date();
    return d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")+"-"+String(d.getDate()).padStart(2,"0");
  }

  window.cvCloseOfflineTestScoreModal = function(){
    document.getElementById("cvOfflineTestScoreModal")?.remove();
  };

  window.cvOpenOfflineTestScoreModal = async function(){
    if(!canEvaluateClassSession(_role)) return;
    const students = getOfflineTestStudents();
    if(!students.length){
      alert("Lớp chưa có học sinh đang học để nhập điểm.");
      return;
    }
    const sb = getSb();
    const { data: tests, error } = await sb
      .from("class_offline_tests")
      .select("id,title,test_date,max_score,note")
      .eq("class_id", _classId)
      .order("test_date", { ascending: false })
      .order("created_at", { ascending: false });
    if(error){
      alert("Không thể tải danh sách đề kiểm tra. Có thể bạn chưa chạy SQL tạo bảng class_offline_tests. Lỗi: " + error.message);
      return;
    }
    const modal = document.createElement("div");
    modal.id = "cvOfflineTestScoreModal";
    modal.style.cssText = "position:fixed;inset:0;background:rgba(10,20,40,.55);backdrop-filter:blur(3px);display:flex;align-items:center;justify-content:center;z-index:1200;padding:14px";
    const testOptions = '<option value="">Tạo đợt kiểm tra mới</option>' + (tests || []).map(t => {
      const label = (t.test_date ? String(t.test_date).slice(8,10)+"/"+String(t.test_date).slice(5,7)+"/"+String(t.test_date).slice(0,4)+" · " : "") + (t.title || "Đề kiểm tra");
      return '<option value="'+t.id+'">'+esc(label)+'</option>';
    }).join("");
    const studentRows = students.map((s, idx) => (
      '<tr>'+
        '<td style="padding:9px 8px;text-align:center;color:var(--ink-light);font-size:.82rem">'+(idx+1)+'</td>'+
        '<td style="padding:9px 10px;font-weight:700;color:var(--navy)">'+esc(s.user?.full_name || "Học sinh")+'</td>'+
        '<td style="padding:9px 10px;color:var(--ink-mid);font-size:.82rem">'+esc(s.user?.school || "—")+'</td>'+
        '<td style="padding:7px 8px;text-align:center;width:112px"><input class="cvOfflineScoreInput" data-student-id="'+s.student_id+'" type="number" min="0" step="0.25" value="" style="width:86px;padding:7px 8px;border:1px solid var(--border);border-radius:8px;text-align:center"></td>'+
        '<td style="padding:7px 8px"><input class="cvOfflineScoreNote" data-student-id="'+s.student_id+'" type="text" value="" placeholder="Ghi chú..." style="width:100%;padding:7px 9px;border:1px solid var(--border);border-radius:8px"></td>'+
      '</tr>'
    )).join("");
    modal.innerHTML =
      '<div style="background:var(--white);border-radius:16px;width:min(96vw,960px);max-height:90vh;overflow:hidden;box-shadow:var(--shadow-lg);display:flex;flex-direction:column">'+
        '<div style="padding:16px 18px;border-bottom:1px solid var(--border);display:flex;justify-content:space-between;gap:12px;align-items:flex-start">'+
          '<div><h3 style="margin:0;color:var(--navy);font-family:var(--font-display);font-size:1.05rem">Thêm điểm đề kiểm tra</h3>'+
          '<div style="font-size:.82rem;color:var(--ink-mid);margin-top:5px;line-height:1.5">Điểm kiểm tra offline tách riêng khỏi BTVN/Đề luyện tập theo buổi.</div></div>'+
          '<button type="button" onclick="cvCloseOfflineTestScoreModal()" style="background:var(--surface);border:0;border-radius:8px;width:32px;height:32px;cursor:pointer">✕</button>'+
        '</div>'+
        '<div style="padding:14px 18px;border-bottom:1px solid var(--border);display:grid;grid-template-columns:minmax(180px,1.2fr) minmax(180px,1.4fr) 140px 110px;gap:10px;align-items:end">'+
          '<div><label style="font-size:.76rem;font-weight:800;color:var(--ink-mid);display:block;margin-bottom:5px">Đợt kiểm tra</label><select id="cvOfflineTestSelect" onchange="cvLoadOfflineTestScores(this.value)" style="width:100%;padding:8px 10px;border:1px solid var(--border);border-radius:8px">'+testOptions+'</select></div>'+
          '<div><label style="font-size:.76rem;font-weight:800;color:var(--ink-mid);display:block;margin-bottom:5px">Tên đề kiểm tra</label><input id="cvOfflineTestTitle" type="text" placeholder="VD: Kiểm tra giữa tháng 7" style="width:100%;padding:8px 10px;border:1px solid var(--border);border-radius:8px"></div>'+
          '<div><label style="font-size:.76rem;font-weight:800;color:var(--ink-mid);display:block;margin-bottom:5px">Ngày kiểm tra</label><input id="cvOfflineTestDate" type="date" value="'+todayValue()+'" style="width:100%;padding:8px 10px;border:1px solid var(--border);border-radius:8px"></div>'+
          '<div><label style="font-size:.76rem;font-weight:800;color:var(--ink-mid);display:block;margin-bottom:5px">Điểm tối đa</label><input id="cvOfflineTestMax" type="number" min="0.25" step="0.25" value="10" style="width:100%;padding:8px 10px;border:1px solid var(--border);border-radius:8px"></div>'+
          '<div style="grid-column:1/-1"><input id="cvOfflineTestNote" type="text" placeholder="Ghi chú chung cho đợt kiểm tra..." style="width:100%;padding:8px 10px;border:1px solid var(--border);border-radius:8px"></div>'+
        '</div>'+
        '<div style="overflow:auto;padding:0 18px 16px">'+
          '<table class="table" style="font-size:.84rem;margin-top:12px">'+
            '<thead><tr><th style="text-align:center;width:48px">STT</th><th style="text-align:left">Học sinh</th><th style="text-align:left">Trường</th><th class="center" style="width:112px">Điểm</th><th style="text-align:left">Ghi chú</th></tr></thead>'+
            '<tbody>'+studentRows+'</tbody>'+
          '</table>'+
        '</div>'+
        '<div style="padding:13px 18px;border-top:1px solid var(--border);display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap">'+
          '<div style="display:flex;gap:8px;flex-wrap:wrap">'+
            '<button type="button" onclick="cvClearOfflineTestForm()" class="btn btn-outline">Tạo đợt mới</button>'+
            '<button type="button" id="cvDeleteOfflineTestBtn" onclick="cvDeleteOfflineTest()" class="btn btn-outline" style="border-color:#ef4444;color:#ef4444;font-weight:600;display:none">🗑️ Xóa đợt kiểm tra</button>'+
            '<button type="button" onclick="cvExportOfflineTestScoresExcel()" class="btn btn-outline" style="border-color:#16a34a;color:#16a34a;font-weight:600">📥 Xuất file Excel</button>'+
          '</div>'+
          '<div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end">'+
            '<button type="button" onclick="cvCloseOfflineTestScoreModal()" class="btn btn-outline">Hủy</button>'+
            '<button type="button" onclick="cvSaveOfflineTestScores()" class="btn btn-primary">Lưu điểm kiểm tra</button>'+
          '</div>'+
        '</div>'+
      '</div>';
    document.body.appendChild(modal);
  };

  async function ensureXlsxLibrary(){
    if (typeof XLSX !== "undefined") return true;
    return new Promise((resolve) => {
      const script = document.createElement("script");
      script.src = "https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js";
      script.onload = () => resolve(true);
      script.onerror = () => resolve(false);
      document.head.appendChild(script);
    });
  }

  window.cvExportOfflineTestScoresExcel = async function(){
    const students = getOfflineTestStudents();
    if(!students.length){
      alert("Lớp chưa có học sinh để xuất bảng điểm.");
      return;
    }
    const testTitle = document.getElementById("cvOfflineTestTitle")?.value?.trim() || "De_kiem_tra";
    const testDate = document.getElementById("cvOfflineTestDate")?.value || todayValue();
    const className = _className || _cachedClass?.class_name || "Lop_hoc";

    const rawData = students.map(s => {
      const studentId = s.student_id;
      const scoreInput = document.querySelector('.cvOfflineScoreInput[data-student-id="'+studentId+'"]');
      const noteInput = document.querySelector('.cvOfflineScoreNote[data-student-id="'+studentId+'"]');
      const rawScore = scoreInput ? scoreInput.value.trim() : "";
      const noteVal = noteInput ? noteInput.value.trim() : "";
      const scoreNum = (rawScore !== "" && !isNaN(Number(rawScore))) ? Number(rawScore) : null;

      return {
        name: s.user?.full_name || "Học sinh",
        school: s.user?.school || "—",
        score: scoreNum,
        note: noteVal
      };
    });

    // Sort descending by score; un-scored students at bottom sorted alphabetically
    rawData.sort((a, b) => {
      if (a.score !== null && b.score !== null) return b.score - a.score;
      if (a.score !== null && b.score === null) return -1;
      if (a.score === null && b.score !== null) return 1;
      return String(a.name).localeCompare(String(b.name), "vi");
    });

    const rows = rawData.map((item, index) => ({
      "STT": index + 1,
      "Học sinh": item.name,
      "Trường": item.school,
      "Điểm": item.score !== null ? item.score : "",
      "Ghi chú": item.note
    }));

    const loaded = await ensureXlsxLibrary();
    const safeClassName = className.replace(/[^a-zA-Z0-9_àáảãạâầấẩẫậăằắẳẵặèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵđĐ\s-]/g, "_").trim();
    const safeTitle = testTitle.replace(/[^a-zA-Z0-9_àáảãạâầấẩẫậăằắẳẵặèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵđĐ\s-]/g, "_").trim();
    const fileName = `Bang_diem_${safeClassName}_${safeTitle}_${testDate}.xlsx`;

    if(loaded && typeof XLSX !== "undefined"){
      const ws = XLSX.utils.json_to_sheet(rows);
      ws['!cols'] = [
        { wch: 6 },  // STT
        { wch: 26 }, // Học sinh
        { wch: 32 }, // Trường
        { wch: 10 }, // Điểm
        { wch: 32 }  // Ghi chú
      ];
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, "Bảng điểm");
      XLSX.writeFile(wb, fileName);
    } else {
      const headerHtml = `<tr><th>STT</th><th>Học sinh</th><th>Trường</th><th>Điểm</th><th>Ghi chú</th></tr>`;
      const rowsHtml = rows.map(r => `<tr><td>${r["STT"]}</td><td>${esc(r["Học sinh"])}</td><td>${esc(r["Trường"])}</td><td>${r["Điểm"]}</td><td>${esc(r["Ghi chú"])}</td></tr>`).join("");
      const tableHtml = `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel" xmlns="http://www.w3.org/TR/REC-html40"><head><meta charset="utf-8"/></head><body><table>${headerHtml}${rowsHtml}</table></body></html>`;
      const blob = new Blob(["\uFEFF", tableHtml], { type: "application/vnd.ms-excel;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = fileName.replace(/\.xlsx$/, ".xls");
      a.click();
      URL.revokeObjectURL(url);
    }
  };

  window.cvClearOfflineTestForm = function(){
    const select = document.getElementById("cvOfflineTestSelect");
    if(select) select.value = "";
    const title = document.getElementById("cvOfflineTestTitle");
    const date = document.getElementById("cvOfflineTestDate");
    const max = document.getElementById("cvOfflineTestMax");
    const note = document.getElementById("cvOfflineTestNote");
    if(title) title.value = "";
    if(date) date.value = todayValue();
    if(max) max.value = 10;
    if(note) note.value = "";
    document.querySelectorAll(".cvOfflineScoreInput").forEach(input => input.value = "");
    document.querySelectorAll(".cvOfflineScoreNote").forEach(input => input.value = "");
    const delBtn = document.getElementById("cvDeleteOfflineTestBtn");
    if(delBtn) delBtn.style.display = "none";
  };

  window.cvLoadOfflineTestScores = async function(testId){
    if(!testId){
      window.cvClearOfflineTestForm();
      return;
    }
    const delBtn = document.getElementById("cvDeleteOfflineTestBtn");
    if(delBtn) delBtn.style.display = "inline-flex";
    const sb = getSb();
    const [{ data: test, error: testError }, { data: scores, error: scoreError }] = await Promise.all([
      sb.from("class_offline_tests").select("id,title,test_date,max_score,note").eq("id", testId).single(),
      sb.from("class_offline_test_scores").select("student_id,score,note").eq("test_id", testId)
    ]);
    if(testError || scoreError){
      alert("Không thể tải điểm đề kiểm tra: " + (testError?.message || scoreError?.message));
      return;
    }
    const title = document.getElementById("cvOfflineTestTitle");
    const date = document.getElementById("cvOfflineTestDate");
    const max = document.getElementById("cvOfflineTestMax");
    const note = document.getElementById("cvOfflineTestNote");
    if(title) title.value = test?.title || "";
    if(date) date.value = String(test?.test_date || todayValue()).slice(0,10);
    if(max) max.value = test?.max_score || 10;
    if(note) note.value = test?.note || "";
    const scoreMap = new Map((scores || []).map(row => [row.student_id, row]));
    document.querySelectorAll(".cvOfflineScoreInput").forEach(input => {
      const row = scoreMap.get(input.dataset.studentId);
      input.value = row?.score ?? "";
    });
    document.querySelectorAll(".cvOfflineScoreNote").forEach(input => {
      const row = scoreMap.get(input.dataset.studentId);
      input.value = row?.note || "";
    });
  };

  window.cvDeleteOfflineTest = async function(){
    if(!canEvaluateClassSession(_role)) return;
    const testSelect = document.getElementById("cvOfflineTestSelect");
    const testId = testSelect?.value;
    if(!testId){
      alert("Hãy chọn đợt kiểm tra cần xóa.");
      return;
    }
    const testTitle = document.getElementById("cvOfflineTestTitle")?.value?.trim() || "đợt kiểm tra này";
    if(!confirm('Bạn có chắc chắn muốn xóa đợt kiểm tra "' + testTitle + '" không?\nTất cả điểm số của học sinh trong đợt kiểm tra này cũng sẽ bị xóa vĩnh viễn.')){
      return;
    }
    const delBtn = document.getElementById("cvDeleteOfflineTestBtn");
    if(delBtn) delBtn.disabled = true;
    const sb = getSb();
    const { error } = await sb.from("class_offline_tests").delete().eq("id", testId);
    if(delBtn) delBtn.disabled = false;
    if(error){
      alert("Không thể xóa đợt kiểm tra: " + error.message);
      return;
    }
    window.AppAdminTools?.recordAudit?.("offline_test_deleted", {
      target_type: "class_offline_test",
      target_id: testId,
      class_id: _classId,
      class_name: _className || null,
      test_title: testTitle
    });
    const option = testSelect.querySelector('option[value="'+testId+'"]');
    if(option) option.remove();
    window.cvClearOfflineTestForm();
    alert('Đã xóa đợt kiểm tra "' + testTitle + '" thành công.');
  };

  window.cvSaveOfflineTestScores = async function(){
    if(!canEvaluateClassSession(_role)) return;
    const sb = getSb();
    const selectedTestId = document.getElementById("cvOfflineTestSelect")?.value || "";
    const title = document.getElementById("cvOfflineTestTitle")?.value?.trim() || "";
    const testDate = document.getElementById("cvOfflineTestDate")?.value || "";
    const maxScore = Number(document.getElementById("cvOfflineTestMax")?.value || 10);
    const testNote = document.getElementById("cvOfflineTestNote")?.value?.trim() || "";
    if(!title){
      alert("Hãy nhập tên đề kiểm tra.");
      return;
    }
    if(!testDate){
      alert("Hãy chọn ngày kiểm tra.");
      return;
    }
    if(!Number.isFinite(maxScore) || maxScore <= 0){
      alert("Điểm tối đa phải lớn hơn 0.");
      return;
    }
    let testId = selectedTestId;
    if(testId){
      const { error } = await sb.from("class_offline_tests").update({
        title,
        test_date: testDate,
        max_score: maxScore,
        note: testNote || null,
        updated_at: new Date().toISOString()
      }).eq("id", testId);
      if(error){
        alert("Không thể cập nhật đợt kiểm tra: " + error.message);
        return;
      }
    } else {
      const { data, error } = await sb.from("class_offline_tests").insert({
        class_id: _classId,
        title,
        test_date: testDate,
        max_score: maxScore,
        note: testNote || null,
        created_by: window._currentUserId
      }).select("id").single();
      if(error){
        alert("Không thể tạo đợt kiểm tra. Có thể bạn chưa chạy SQL tạo bảng class_offline_tests. Lỗi: " + error.message);
        return;
      }
      testId = data.id;
    }
    const upserts = [];
    const deletes = [];
    for(const input of Array.from(document.querySelectorAll(".cvOfflineScoreInput"))){
      const studentId = input.dataset.studentId;
      const raw = String(input.value || "").trim();
      const note = document.querySelector('.cvOfflineScoreNote[data-student-id="'+studentId+'"]')?.value?.trim() || "";
      if(!raw){
        deletes.push(studentId);
        continue;
      }
      const score = Number(raw);
      if(!Number.isFinite(score) || score < 0 || score > maxScore){
        alert("Điểm kiểm tra phải nằm trong khoảng 0 đến " + maxScore + ".");
        input.focus();
        return;
      }
      upserts.push({
        test_id: testId,
        class_id: _classId,
        student_id: studentId,
        score,
        max_score: maxScore,
        note: note || null,
        created_by: window._currentUserId,
        updated_at: new Date().toISOString()
      });
    }
    if(deletes.length){
      const { error } = await sb.from("class_offline_test_scores").delete().eq("test_id", testId).in("student_id", deletes);
      if(error){
        alert("Không thể xóa điểm bỏ trống: " + error.message);
        return;
      }
    }
    if(upserts.length){
      const { error } = await sb.from("class_offline_test_scores").upsert(upserts, { onConflict: "test_id,student_id" });
      if(error){
        alert("Không thể lưu điểm đề kiểm tra: " + error.message);
        return;
      }
      mirrorOfflineTestScoresToLearningThreads(testId, upserts)
        .then(() => showScoreZaloBatch(`offline_test_score:${testId}`)).catch(console.warn);
    }
    window.AppAdminTools?.recordAudit?.("offline_test_scores_saved", {
      target_type: "class_offline_test",
      target_id: testId,
      class_id: _classId,
      class_name: _className || null,
      test_title: title,
      test_date: testDate,
      score_count: upserts.length
    });
    window.cvCloseOfflineTestScoreModal();
    alert("Đã lưu điểm đề kiểm tra.");
  };

  function showScoreZaloBatch(batchKey) {
    if (!['admin', 'teacher', 'assistant'].includes(_role)) return;
    let link = document.getElementById('classScoreZaloBatch');
    if (!link) {
      link = document.createElement('a');
      link.id = 'classScoreZaloBatch';
      link.target = '_top';
      link.className = 'cv-btn';
      link.textContent = 'Xem đợt gửi báo điểm';
      document.getElementById('filterBar')?.after(link);
    }
    const params = new URLSearchParams({ zaloBatches: '1', category: 'score', batch: batchKey });
    link.href = `dashboard.html?page=${encodeURIComponent('messages.html?' + params)}`;
  }

  async function mirrorOfflineTestScoresToLearningThreads(testId, scoreRows){
    if(!window.LearningMessages || !testId || !scoreRows?.length) return;
    const sb = getSb();
    const studentIds = [...new Set(scoreRows.map(row => row.student_id).filter(Boolean))];
    const [{ data: test }, { data: users }, { data: allScores }] = await Promise.all([
      sb.from("class_offline_tests").select("id,class_id,title,test_date,max_score,note").eq("id", testId).maybeSingle(),
      studentIds.length ? sb.from("users").select("id,full_name").in("id", studentIds) : Promise.resolve({ data: [] }),
      sb.from("class_offline_test_scores").select("student_id,score,max_score,note,updated_at").eq("test_id", testId)
    ]);
    const nameMap = new Map((users || []).map(user => [user.id, user.full_name || "Học sinh"]));
    const scoreMap = new Map((allScores || []).map(row => [row.student_id, row]));
    const stats = buildSessionScoreStats(allScores || []);
    const testDate = test?.test_date ? String(test.test_date).slice(0,10) : "";
    const buildScoreContent = window.LearningMessages.offlineTestScoreContentAsync
      || window.LearningMessages.offlineTestScoreContent
      || window.LearningMessages.sessionScoreContentAsync
      || window.LearningMessages.sessionScoreContent;

    await Promise.allSettled(studentIds.map(async studentId => {
      const latest = scoreMap.get(studentId);
      if(!latest) return { skipped: true };
      const rankInfo = stats.rankByStudentId.get(studentId) || {};
      const content = await buildScoreContent({
        studentName: nameMap.get(studentId) || "Học sinh",
        className: _className || _cachedClass?.class_name || _cachedClass?.name || "",
        testTitle: test?.title || "Đề kiểm tra",
        testDate,
        lessonName: test?.title || "Đề kiểm tra",
        sessionDate: testDate,
        score: latest.score,
        maxScore: latest.max_score || test?.max_score || 10,
        scoreOnTen: normalizeScoreToTen(latest.score, latest.max_score || test?.max_score || 10),
        rank: rankInfo.rank || "",
        totalRanked: stats.totalRanked || "",
        distribution: stats.distribution,
        note: latest.note || "",
      });
      if(!content) return { skipped: true };
      return window.LearningMessages.sendToAllAudiences({
        studentId,
        content,
        realSenderId: window._currentUserId || null,
        messageKey: `offline_test_score:${testId}:${studentId}`,
      });
    }));
  }

  window.cvCloseSessionScoreModal = function(){
    document.getElementById("cvSessionScoreModal")?.remove();
  };

  window.cvOpenSessionScoreModal = async function(sessionId, dateValue, scheduleId){
    if(!canEvaluateClassSession(_role)) return;
    const sb = getSb();
    const students = getSessionScoreStudents(dateValue, scheduleId);
    if(!students.length){
      alert("Không có học sinh nào thuộc lịch học này.");
      return;
    }
    const [{ data: session, error: sessionError }, { data: rows, error: scoreError }] = await Promise.all([
      sb.from("class_sessions").select("id,session_order,session_date,lesson_id,lesson:lessons(name)").eq("id", sessionId).single(),
      sb.from("class_session_scores").select("student_id,score,max_score,note").eq("class_session_id", sessionId)
    ]);
    if(sessionError){
      alert("Không thể tải buổi học: " + sessionError.message);
      return;
    }
    if(scoreError){
      alert("Không thể tải điểm buổi học. Có thể bạn chưa chạy SQL tạo bảng class_session_scores. Lỗi: " + scoreError.message);
      return;
    }
    const scoreMap = new Map((rows || []).map(row => [row.student_id, row]));
    const defaultMax = (rows || []).find(row => row.max_score)?.max_score || 10;
    const modal = document.createElement("div");
    modal.id = "cvSessionScoreModal";
    modal.style.cssText = "position:fixed;inset:0;background:rgba(10,20,40,.55);backdrop-filter:blur(3px);display:flex;align-items:center;justify-content:center;z-index:1200;padding:14px";
    const studentRows = students.map(s => {
      const row = scoreMap.get(s.student_id) || {};
      return '<tr>'+
        '<td style="padding:9px 10px;font-weight:700;color:var(--navy)">'+esc(s.user?.full_name || "Học sinh")+'</td>'+
        '<td style="padding:7px 8px;text-align:center;width:112px"><input class="cvSessionScoreInput" data-student-id="'+s.student_id+'" type="number" min="0" step="0.25" value="'+(row.score ?? "")+'" style="width:86px;padding:7px 8px;border:1px solid var(--border);border-radius:8px;text-align:center"></td>'+
        '<td style="padding:7px 8px"><input class="cvSessionScoreNote" data-student-id="'+s.student_id+'" type="text" value="'+esc(row.note || "")+'" placeholder="Ghi chú..." style="width:100%;padding:7px 9px;border:1px solid var(--border);border-radius:8px"></td>'+
      '</tr>';
    }).join("");
    modal.innerHTML =
      '<div style="background:var(--white);border-radius:16px;width:min(96vw,860px);max-height:90vh;overflow:hidden;box-shadow:var(--shadow-lg);display:flex;flex-direction:column">'+
        '<div style="padding:16px 18px;border-bottom:1px solid var(--border);display:flex;justify-content:space-between;gap:12px;align-items:flex-start">'+
          '<div><h3 style="margin:0;color:var(--navy);font-family:var(--font-display);font-size:1.05rem">Nhập điểm BTVN / Đề luyện tập</h3>'+
          '<div style="font-size:.82rem;color:var(--ink-mid);margin-top:5px;line-height:1.5">Buổi '+(session.session_order || "—")+' · '+esc(session.lesson?.name || "Buổi học")+' · '+esc(String(dateValue).slice(8,10)+"/"+String(dateValue).slice(5,7)+"/"+String(dateValue).slice(0,4))+'</div></div>'+
          '<button type="button" onclick="cvCloseSessionScoreModal()" style="background:var(--surface);border:0;border-radius:8px;width:32px;height:32px;cursor:pointer">✕</button>'+
        '</div>'+
        '<div style="padding:14px 18px;border-bottom:1px solid var(--border);display:flex;gap:10px;align-items:center;flex-wrap:wrap">'+
          '<label style="font-size:.8rem;font-weight:800;color:var(--ink-mid)">Điểm tối đa</label>'+
          '<input id="cvSessionScoreMax" type="number" min="0.25" step="0.25" value="'+defaultMax+'" style="width:90px;padding:7px 9px;border:1px solid var(--border);border-radius:8px">'+
          '<span style="font-size:.78rem;color:var(--ink-mid)">Bỏ trống điểm của học sinh nếu chưa chấm/chưa nộp.</span>'+
        '</div>'+
        '<div style="overflow:auto;padding:0 18px 16px">'+
          '<table class="table" style="font-size:.84rem;margin-top:12px">'+
            '<thead><tr><th style="text-align:left">Học sinh</th><th class="center">Điểm</th><th style="text-align:left">Ghi chú</th></tr></thead>'+
            '<tbody>'+studentRows+'</tbody>'+
          '</table>'+
        '</div>'+
        '<div style="padding:13px 18px;border-top:1px solid var(--border);display:flex;justify-content:flex-end;gap:8px">'+
          '<button type="button" onclick="cvCloseSessionScoreModal()" class="btn btn-outline">Hủy</button>'+
          '<button type="button" onclick="cvSaveSessionScores(\''+sessionId+'\')" class="btn btn-primary">Lưu điểm</button>'+
        '</div>'+
      '</div>';
    document.body.appendChild(modal);
  };

  window.cvSaveSessionScores = async function(sessionId){
    const sb = getSb();
    const maxScore = Number(document.getElementById("cvSessionScoreMax")?.value || 10);
    if(!Number.isFinite(maxScore) || maxScore <= 0){
      alert("Điểm tối đa phải lớn hơn 0.");
      return;
    }
    const inputs = Array.from(document.querySelectorAll(".cvSessionScoreInput"));
    const upserts = [];
    const deletes = [];
    for(const input of inputs){
      const studentId = input.dataset.studentId;
      const raw = String(input.value || "").trim();
      const note = document.querySelector('.cvSessionScoreNote[data-student-id="'+studentId+'"]')?.value?.trim() || "";
      if(!raw){
        deletes.push(studentId);
        continue;
      }
      const score = Number(raw);
      if(!Number.isFinite(score) || score < 0 || score > maxScore){
        alert("Điểm phải nằm trong khoảng 0 đến " + maxScore + ".");
        input.focus();
        return;
      }
      upserts.push({
        class_session_id: sessionId,
        class_id: _classId,
        student_id: studentId,
        score,
        max_score: maxScore,
        note: note || null,
        created_by: window._currentUserId,
        updated_at: new Date().toISOString()
      });
    }
    const saveBtn = Array.from(document.querySelectorAll("button"))
      .find(button => String(button.getAttribute("onclick") || "").includes("cvSaveSessionScores('" + sessionId + "'"));
    const modal = document.getElementById("cvSessionScoreModal");
    window.MindupLiveUI?.setElementBusy?.(saveBtn, true, "Đang lưu...");
    modal?.querySelectorAll("input,button").forEach(element => {
      if(element !== saveBtn) element.disabled = true;
    });
    const unlockScoreModal = () => {
      window.MindupLiveUI?.setElementBusy?.(saveBtn, false);
      modal?.querySelectorAll("input,button").forEach(element => element.disabled = false);
    };
    if(deletes.length){
      const { error: deleteError } = await sb
        .from("class_session_scores")
        .delete()
        .eq("class_session_id", sessionId)
        .in("student_id", deletes);
      if(deleteError){
        unlockScoreModal();
        alert("Không thể xóa điểm bỏ trống: " + deleteError.message);
        return;
      }
    }
    if(upserts.length){
      const { error: upsertError } = await sb
        .from("class_session_scores")
        .upsert(upserts, { onConflict: "class_session_id,student_id" });
      if(upsertError){
        unlockScoreModal();
        alert("Không thể lưu điểm: " + upsertError.message);
        return;
      }
      mirrorSessionScoresToLearningThreads(sessionId, upserts)
        .then(groupKey => groupKey && showScoreZaloBatch(`session_score:${groupKey}`)).catch(console.warn);
    }
    window.cvCloseSessionScoreModal();
    alert("Đã lưu điểm buổi học.");
  };

  async function mirrorSessionScoresToLearningThreads(sessionId, scoreRows){
    if(!window.LearningMessages || !scoreRows?.length) return;
    const sb = getSb();
    const studentIds = [...new Set(scoreRows.map(row => row.student_id).filter(Boolean))];
    const [{ data: session }, { data: users }] = await Promise.all([
      sb.from("class_sessions").select("id,class_id,lesson_id,session_order,session_date,lesson:lessons(name)").eq("id", sessionId).maybeSingle(),
      studentIds.length ? sb.from("users").select("id,full_name").in("id", studentIds) : Promise.resolve({ data: [] })
    ]);
    const groupInfo = await loadSessionScoreGroupInfo(sb, session, sessionId);
    const nameMap = new Map((users || []).map(user => [user.id, user.full_name || "Học sinh"]));
    const stats = buildSessionScoreStats(groupInfo.scoreRows || []);
    await Promise.allSettled(scoreRows.map(async row => {
      const buildScoreContent = window.LearningMessages.sessionScoreContentAsync || window.LearningMessages.sessionScoreContent;
      const normalized = normalizeScoreToTen(row.score, row.max_score || 10);
      const rankInfo = stats.rankByStudentId.get(row.student_id) || {};
      const content = await buildScoreContent({
        studentName: nameMap.get(row.student_id) || "Học sinh",
        className: _className || _cachedClass?.class_name || _cachedClass?.name || "",
        lessonName: session?.lesson?.name || (session?.session_order ? `Buổi ${session.session_order}` : ""),
        sessionDate: groupInfo.dateLabel || (session?.session_date ? String(session.session_date).slice(0,10) : ""),
        score: row.score,
        maxScore: row.max_score || 10,
        scoreOnTen: normalized,
        rank: rankInfo.rank || "",
        totalRanked: stats.totalRanked || "",
        distribution: stats.distribution,
        note: row.note || "",
      });
      if (!content) return { skipped: true };
      return window.LearningMessages.sendToAllAudiences({
        studentId: row.student_id,
        content,
        realSenderId: window._currentUserId || null,
        messageKey: `session_score:${groupInfo.messageGroupKey || sessionId}:${row.student_id}`,
      });
    }));
    return groupInfo.messageGroupKey || sessionId;
  }

  async function loadSessionScoreGroupInfo(sb, session, fallbackSessionId){
    const fallback = {
      sessionIds: [fallbackSessionId].filter(Boolean),
      scoreRows: [],
      dateLabel: session?.session_date ? String(session.session_date).slice(0,10) : "",
      messageGroupKey: fallbackSessionId
    };
    if(!session?.class_id || !session?.lesson_id || !Number(session?.session_order || 0)){
      const { data } = await sb
        .from("class_session_scores")
        .select("student_id,score,max_score,updated_at,class_session_id")
        .eq("class_session_id", fallbackSessionId);
      fallback.scoreRows = data || [];
      return fallback;
    }
    const { data: groupSessions, error: groupError } = await sb
      .from("class_sessions")
      .select("id,session_date")
      .eq("class_id", session.class_id)
      .eq("lesson_id", session.lesson_id)
      .eq("session_order", session.session_order);
    if(groupError || !groupSessions?.length){
      const { data } = await sb
        .from("class_session_scores")
        .select("student_id,score,max_score,updated_at,class_session_id")
        .eq("class_session_id", fallbackSessionId);
      fallback.scoreRows = data || [];
      return fallback;
    }
    const sessionIds = groupSessions.map(item => item.id).filter(Boolean);
    const dates = groupSessions
      .map(item => String(item.session_date || "").slice(0,10))
      .filter(Boolean)
      .sort();
    const { data: scoreRows } = await sb
      .from("class_session_scores")
      .select("student_id,score,max_score,updated_at,class_session_id")
      .in("class_session_id", sessionIds);
    return {
      sessionIds,
      scoreRows: scoreRows || [],
      dateLabel: dates.join(", "),
      messageGroupKey: `${session.lesson_id}:${Number(session.session_order || 0)}`
    };
  }

  function normalizeScoreToTen(score, maxScore){
    const raw = Number(score);
    const max = Number(maxScore || 10);
    if(!Number.isFinite(raw) || !Number.isFinite(max) || max <= 0) return null;
    return Math.max(0, Math.min(10, raw / max * 10));
  }

  function buildSessionScoreStats(rows){
    const latestByStudent = new Map();
    (rows || []).forEach(row => {
      if(!row?.student_id) return;
      const current = latestByStudent.get(row.student_id);
      const rowTime = Date.parse(row.updated_at || "") || 0;
      const currentTime = Date.parse(current?.updated_at || "") || 0;
      if(!current || rowTime >= currentTime) latestByStudent.set(row.student_id, row);
    });
    const scored = Array.from(latestByStudent.values())
      .map(row => ({
        student_id: row.student_id,
        score: Number(row.score),
        max_score: Number(row.max_score || 10),
        score10: normalizeScoreToTen(row.score, row.max_score || 10)
      }))
      .filter(row => row.student_id && Number.isFinite(row.score10));

    const buckets = Array.from({ length: 10 }, (_, index) => ({
      label: `${index}-${index + 1}`,
      count: 0
    }));
    scored.forEach(row => {
      const bucketIndex = Math.min(9, Math.max(0, Math.floor(row.score10)));
      buckets[bucketIndex].count += 1;
    });

    const sorted = scored.slice().sort((a, b) => {
      if(b.score10 !== a.score10) return b.score10 - a.score10;
      return String(a.student_id).localeCompare(String(b.student_id));
    });
    const rankByStudentId = new Map();
    let previousScore = null;
    let currentRank = 0;
    sorted.forEach((row, index) => {
      if(previousScore === null || row.score10 !== previousScore) currentRank = index + 1;
      previousScore = row.score10;
      rankByStudentId.set(row.student_id, { rank: currentRank, score10: row.score10 });
    });

    return {
      totalRanked: scored.length,
      rankByStudentId,
      distribution: buckets
    };
  }

  window.cvToggleAtt = async function(classId,studentId,date,current,scheduleId,sessionNo){
    const next=statusCycle[(statusCycle.indexOf(current)+1)%statusCycle.length];
    const sb=getSb();
    const sid = Number(scheduleId || 0) || null;
    const attBtn=document.getElementById("cvatt_"+studentId+"_"+date+"_"+(sid || 0));
    const applyOptimisticAttendance = (status, saving = false) => {
      _attendanceMap[studentId+"_"+date+"_"+(sid || 0)]=status;
      if(!attBtn) return;
      const s=statusMap[status];
      attBtn.className="att-btn "+s.cls;
      attBtn.textContent=s.text;
      attBtn.disabled=!!saving;
      attBtn.style.opacity=saving ? ".7" : "";
      attBtn.style.pointerEvents=saving ? "none" : "";
      attBtn.setAttribute("onclick","cvToggleAtt('"+classId+"','"+studentId+"','"+date+"','"+status+"','"+sid+"','"+Number(sessionNo || 1)+"')");
    };
    applyOptimisticAttendance(next, true);
    const{error}=await sb.from("attendance").upsert(
      [{class_id:classId,student_id:studentId,date,status:next,status_overridden:true,schedule_id:sid,session_no:Number(sessionNo || 1)}],
      {onConflict:"class_id,student_id,date"}
    );
    if(error) applyOptimisticAttendance(current, false);
    if(!error) applyOptimisticAttendance(next, false);
    if(error){alert("Lỗi: "+error.message);return;}
    _attendanceMap[studentId+"_"+date+"_"+(sid || 0)]=next;
    const btn=document.getElementById("cvatt_"+studentId+"_"+date+"_"+(sid || 0));
    if(btn){
      const s=statusMap[next];
      btn.className="att-btn "+s.cls; btn.textContent=s.text;
      btn.setAttribute("onclick","cvToggleAtt('"+classId+"','"+studentId+"','"+date+"','"+next+"','"+sid+"','"+Number(sessionNo || 1)+"')");
    }
    // Absence notifications are published by the server after the lesson ends.
    try {
      if(next === 'present' && window.MindUpBot && date === todayStr()
          && hasAttendanceSessionEnded(date, sid, sessionNo)) {
        const className = _cachedClass?.name || _cachedClass?.class_name || 'lớp học';
        const sessionId = `${classId}_${date}_${sessionNo||1}`;
        await window.MindUpBot.sendSessionEvaluationWidget(studentId, { className, sessionId });
      }
    } catch(botErr){
      console.warn('[MindUpBot] Lỗi gửi tin nhắn điểm danh:',botErr);
    }
    // === END MINDUP BOT ===
  };


  window.cvStopStudent = async function(classId,studentId){
    if(_cachedClass?.students?.some(s=>s.student_id===studentId&&s.is_trial)){
      window.ClassTrials?.stopStudent(studentId);return;
    }
    if(!confirm("Xác nhận ngừng học cho học sinh này?")) return;
    const sb=getSb();
    const {error:stopError}=await sb.from("class_students").update({left_at:new Date().toISOString()}).eq("class_id",classId).eq("student_id",studentId).is("left_at",null);
    if(stopError){alert("Lỗi ngừng học: "+stopError.message);return;}
    const st=_cachedClass.students.find(s=>s.student_id===studentId);
    await window.AppAdminTools?.recordAudit?.("class_student_stopped", {
      target_type: "class_student",
      target_id: classId,
      class_id: classId,
      student_id: studentId,
      student_name: st?.user?.full_name || null,
    });
    await loadAndRender();
  };

  window.cvClassOff = async function(classId){
    const today=todayStr();
    const sched=getSchedulesForMonth(_cachedClass.class_schedules||[],_currentMonth,_currentYear);
    const todayWd=new Date().getDay()===0?7:new Date().getDay();
    if(!sched.some(s=>s.weekday===todayWd)){alert("Hôm nay không có lịch học của lớp này.");return;}
    if(!confirm("Đánh dấu tất cả học sinh vắng hôm nay?")) return;
    const sb=getSb();
    const active=(_cachedClass.students||[]).filter(s=>{
      const j=s.joined_at?s.joined_at.slice(0,10):"0000-00-00";
      const l=s.left_at  ?s.left_at.slice(0,10)  :"9999-99-99";
      return j<=today&&l>=today&&isStudentScheduledOn(s.student_id,today,sched);
    });
    if(!active.length) return;
    const rows = [];
    active.forEach(s => {
      getStudentSchedules(s.student_id, sched, today)
        .filter(sc => sc.weekday === todayWd)
        .forEach(sc => rows.push({
          class_id: classId,
          student_id: s.student_id,
          date: today,
          status: "absent",
          schedule_id: Number(sc.id),
          session_no: Number(sc.session_no || 1)
        }));
    });
    if(!rows.length) return;
    await sb.from("attendance").upsert(
      uniqueAttendanceRows(rows),
      {onConflict:"class_id,student_id,date"}
    );
    rows.forEach(row=>{
      _attendanceMap[row.student_id+"_"+today+"_"+row.schedule_id]="absent";
      const btn=document.getElementById("cvatt_"+row.student_id+"_"+today+"_"+row.schedule_id);
      if(btn){
        btn.className="att-btn absent"; btn.textContent="Vắng";
        btn.setAttribute("onclick","cvToggleAtt('"+classId+"','"+row.student_id+"','"+today+"','absent','"+row.schedule_id+"','"+row.session_no+"')");
      }
    });
  };

  window.cvOpenAddStudent = function(){
    const modal=document.getElementById("cvAddStudentModal");
    if(!modal) return;
    const title=modal.querySelector(".popup-header h3");
    const label=modal.querySelector('label[for="cvStudentSearch"]');
    const inp=document.getElementById("cvStudentSearch");
    if(title) title.textContent="Thêm học sinh vào lớp";
    modal.querySelector("#cvNewStudentButton").style.display="";
    if(label) label.style.display="";
    if(inp){ inp.style.display=""; inp.disabled=false; inp.value=""; }
    modal.classList.remove("hidden");
    modal.style.display="flex";
    if(inp){inp.value="";inp.focus();}
    const res=document.getElementById("cvSearchResults");
    if(res) res.innerHTML="";
  };

  window.cvCloseAddStudent = function(){
    const modal=document.getElementById("cvAddStudentModal");
    if(!modal || modal.querySelector("#cvNewStudentForm[aria-busy=true]")) return;
    modal.classList.add("hidden");
    modal.style.display="none";
  };

  function hideClassStudentSearch(modal){
    modal.querySelector('label[for="cvStudentSearch"]').style.display="none";
    const input=modal.querySelector("#cvStudentSearch");
    input.style.display="none";
    input.disabled=true;
    modal.querySelector("#cvNewStudentButton").style.display="none";
  }

  window.cvOpenNewStudent = function(){
    const modal=document.getElementById("cvAddStudentModal");
    const results=modal?.querySelector("#cvSearchResults");
    if(!results) return;
    hideClassStudentSearch(modal);
    modal.querySelector(".popup-header h3").textContent="Thêm học sinh mới";
    results.innerHTML=`
      <form id="cvNewStudentForm">
        <fieldset style="border:0;margin:0;padding:0;min-width:0">
          <div class="fg"><label for="cvNewStudentPhone">Số điện thoại học sinh</label><input id="cvNewStudentPhone" name="student_phone" type="tel" required maxlength="30"></div>
          <p data-phone-status="student" role="status"></p>
          <div data-student-matches style="display:flex;gap:6px;flex-wrap:wrap"></div>
          <div class="fg"><label for="cvNewParentPhone">Số điện thoại phụ huynh</label><input id="cvNewParentPhone" name="parent_phone" type="tel" required maxlength="30"></div>
          <p data-phone-status="parent" role="status"></p>
          <div class="fg"><label for="cvNewStudentName">Họ tên học sinh</label><input id="cvNewStudentName" name="student_name" required maxlength="150"></div>
          <div class="fg"><label for="cvNewStudentSchool">Trường</label><input id="cvNewStudentSchool" name="school" required maxlength="200"></div>
          <div class="fg"><label for="cvNewParentName">Họ tên phụ huynh</label><input id="cvNewParentName" name="parent_name" required maxlength="150"></div>
          <p data-feedback role="status" style="margin:8px 0"></p>
          <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:12px">
            <button type="button" class="btn btn-outline btn-sm" onclick="cvOpenAddStudent()">Quay lại</button>
            <button type="submit" class="btn btn-primary btn-sm">Tạo mới</button>
          </div>
        </fieldset>
      </form>`;
    const form=results.querySelector("form");
    const feedback=form.querySelector("[data-feedback]");
    const matches=form.querySelector("[data-student-matches]");
    const parentName=form.elements.parent_name;
    const classId=_classId;
    const lookups={student:{},parent:{}};
    let distinctPhone=false;
    let parentId=null;
    function action(container,label,callback){
      const button=document.createElement("button");
      button.type="button";
      button.className="btn btn-outline btn-sm";
      button.textContent=label;
      button.addEventListener("click",callback);
      container.append(button);
    }
    function showStudentMatches(students,canCreate){
      const status=form.querySelector('[data-phone-status="student"]');
      status.textContent="Số điện thoại này đã có hồ sơ học sinh.";
      matches.replaceChildren();
      for(const student of students){
        if((_cachedClass.students||[]).some(s=>s.student_id===student.id&&!s.left_at)){
          status.textContent+=" "+student.full_name+" đã ở trong lớp.";
        }else{
          const label="Chọn "+student.full_name+(student.email?" ("+student.email+")":"");
          action(matches,label,()=>cvOpenSchedulePicker(student.id,student.full_name));
        }
      }
      if(canCreate) action(matches,"Tạo hồ sơ cho học sinh khác",()=>{
        distinctPhone=true;
        status.textContent="Đã chọn tạo hồ sơ mới với số điện thoại này.";
        matches.replaceChildren();
        form.elements.parent_phone.focus();
      });
    }
    function selectParent(parent){
      parentId=parent.id;
      if(parent.full_name) parentName.value=parent.full_name;
      parentName.readOnly=Boolean(parent.full_name);
      form.querySelector('[data-phone-status="parent"]').textContent=
        "Đã tự chọn phụ huynh "+(parent.full_name||parent.email)+".";
    }
    function checkPhone(role){
      const input=form.elements[role+"_phone"];
      const status=form.querySelector('[data-phone-status="'+role+'"]');
      const state=lookups[role];
      clearTimeout(state.timer);
      const request=state.request=Symbol();
      state.ready=false;
      state.count=0;
      status.replaceChildren();
      if(role==="student"){
        distinctPhone=false;
        matches.replaceChildren();
      }else{
        if(parentId&&parentName.readOnly) parentName.value="";
        parentId=null;
        parentName.readOnly=false;
      }
      const phone=input.value.replace(/[^0-9]/g,"").replace(/^84([0-9]{9})$/,"0$1");
      if(!/^0[0-9]{9}$/.test(phone)) return;
      status.textContent="Đang kiểm tra số điện thoại…";
      state.timer=setTimeout(async()=>{
        if(!form.isConnected||modal.classList.contains("hidden")||state.request!==request) return;
        try{
          const {data,error}=await getSb().rpc("lookup_class_profile_phone",{p_class:classId,p_role:role,p_phone:phone});
          if(!form.isConnected||modal.classList.contains("hidden")||state.request!==request) return;
          if(error) throw error;
          state.count=data.length;
          state.ready=true;
          if(role==="student"&&data.length) showStudentMatches(data,true);
          else if(role==="parent"&&data.length===1) selectParent(data[0]);
          else status.textContent=data.length
            ?"Số này có nhiều hồ sơ phụ huynh. Vui lòng nhờ quản trị viên kiểm tra."
            :"Chưa có hồ sơ dùng số điện thoại này.";
        }catch(error){
          if(!form.isConnected||modal.classList.contains("hidden")||state.request!==request) return;
          status.textContent=error.message||"Không kiểm tra được số điện thoại.";
          action(status,"Kiểm tra lại",()=>checkPhone(role));
        }
      },250);
    }
    async function submit(){
      if(form.getAttribute("aria-busy")==="true" || !form.reportValidity()) return;
      if(!lookups.student.ready||!lookups.parent.ready){
        feedback.textContent="Vui lòng kiểm tra cả hai số điện thoại trước khi tạo hồ sơ.";
        return;
      }
      if(lookups.student.count&&!distinctPhone || lookups.parent.count>1){
        feedback.textContent="Vui lòng xử lý hồ sơ trùng số điện thoại trước khi tạo.";
        return;
      }
      const payload=Object.fromEntries([...new FormData(form)].map(([key,value])=>["p_"+key,value.trim()]));
      form.setAttribute("aria-busy","true");
      form.querySelector("fieldset").disabled=true;
      feedback.textContent="Đang kiểm tra và tạo hồ sơ…";
      try {
        const args={...payload,p_class:classId,p_confirm_parent:parentId,p_distinct_student_phone:distinctPhone};
        const create=async()=>{
          const {data,error}=await getSb().rpc("create_class_student_profile",args);
          if(error) throw error;
          return data;
        };
        let data=await create();
        if(data?.status==="confirm_parent"){
          selectParent(data.parent);
          args.p_confirm_parent=parentId;
          data=await create();
        }
        if(data?.status==="created"){
          const {id,full_name,email}=data.student;
          if(_studentSearchPool) _studentSearchPool.push({id,full_name,email});
          if(form.isConnected && _classId===classId) cvOpenSchedulePicker(data.student.id,data.student.full_name,data);
        } else if(data?.status==="student_exists"){
          feedback.textContent="Vui lòng kiểm tra lại hồ sơ học sinh trùng.";
          distinctPhone=false;
          lookups.student.count=data.students.length;
          showStudentMatches(data.students,data.can_create_distinct);
        } else {
          throw new Error("Không nhận được thông tin hồ sơ vừa tạo.");
        }
      } catch(error) {
        feedback.textContent=error.message || "Không tạo được hồ sơ.";
      } finally {
        form.removeAttribute("aria-busy");
        form.querySelector("fieldset").disabled=false;
      }
    }
    form.addEventListener("input",()=>{feedback.textContent="";});
    for(const role of ["student","parent"]){
      form.elements[role+"_phone"].addEventListener("input",()=>checkPhone(role));
    }
    form.addEventListener("submit",event=>{event.preventDefault();void submit();});
    form.elements.student_phone.focus();
  };

  window.cvOpenEditStudentSchedule = function(studentId, studentName){
    if(!canTakeAttendance(_role)) return;
    const modal=document.getElementById("cvAddStudentModal");
    const resultsDiv=document.getElementById("cvSearchResults");
    if(!modal || !resultsDiv) return;
    const title=modal.querySelector(".popup-header h3");
    if(title) title.textContent="Sửa lịch học";
    hideClassStudentSearch(modal);

    const sched=getSchedulesForMonth(_cachedClass.class_schedules||[],_currentMonth,_currentYear);
    const today = todayStr();
    const selectedIds=getStudentSelectedScheduleIds(studentId, today) || new Set();
    resultsDiv.innerHTML =
      '<div style="padding:10px;border-radius:10px;background:#fff;border:1px solid var(--border)">'+
        '<div style="display:flex;justify-content:space-between;gap:10px;align-items:center">'+
          '<div>'+
            '<div style="font-weight:800;color:var(--navy)">Sửa lịch học của học sinh</div>'+
            '<div style="font-size:.82rem;color:var(--ink-mid);margin-top:2px">'+esc(studentName)+'</div>'+
          '</div>'+
          '<button onclick="cvCloseAddStudent()" class="btn btn-outline btn-sm">Đóng</button>'+
        '</div>'+
        '<p style="font-size:.82rem;color:var(--ink-mid);margin:10px 0 0">Chọn ngày bắt đầu đổi lịch và lịch học mới. Các ngày trước ngày này vẫn giữ nguyên lịch cũ.</p>'+
        '<div style="margin-top:10px" class="fg"><label>Ngày bắt đầu đổi lịch</label><input id="cvScheduleEffectiveFrom" type="date" value="'+today+'"></div>'+
        buildSchedulePickerHtml(sched, selectedIds)+
        '<div style="display:flex;justify-content:flex-end;gap:8px;margin-top:12px">'+
          '<button onclick="cvConfirmEditStudentSchedule(\''+studentId+'\',\''+jsArg(studentName)+'\')" class="btn btn-primary btn-sm">Lưu lịch học</button>'+
        '</div>'+
      '</div>';
    modal.classList.remove("hidden");
    modal.style.display="flex";
  };

  window.cvOpenEnrollmentStart = function(studentId){
    if(_role!=="admin") return;
    const student=_cachedClass?.students?.find(s=>s.student_id===studentId);
    const modal=document.getElementById("cvAddStudentModal");
    const results=document.getElementById("cvSearchResults");
    if(!student || !modal || !results) return;
    const periods=classEnrollmentPeriods(student)
      .filter(period=>period.joined_at && !period.is_trial)
      .sort((a,b)=>b.joined_at.localeCompare(a.joined_at));
    if(!periods.length) return;
    modal.querySelector(".popup-header h3").textContent="Sửa ngày bắt đầu học";
    modal.querySelector('label[for="cvStudentSearch"]').style.display="none";
    const search=document.getElementById("cvStudentSearch");
    search.style.display="none";
    search.disabled=true;
    results.innerHTML='<div class="fg"><label for="cvEnrollmentPeriod">Giai đoạn học</label>'+
      '<select id="cvEnrollmentPeriod">'+periods.map(period=>
        '<option value="'+esc(period.id)+'">'+esc(period.joined_at.slice(0,10))+' – '+
        esc(period.left_at?.slice(0,10) || "Đang học")+'</option>').join("")+'</select></div>'+
      '<div class="fg"><label for="cvEnrollmentStart">Ngày bắt đầu thực tế</label>'+
      '<input id="cvEnrollmentStart" type="date" required max="'+todayStr()+'"></div>'+
      '<p>Chọn ngày sớm hơn. Buổi chưa có điểm danh trong khoảng bổ sung sẽ được ghi Vắng.</p>'+
      '<button type="button" class="btn btn-primary btn-sm" onclick="cvSaveEnrollmentStart(\''+jsArg(studentId)+'\')">Lưu ngày bắt đầu</button>';
    modal.classList.remove("hidden");
    modal.style.display="flex";
  };

  const pendingEnrollmentStarts=new Set();
  window.cvSaveEnrollmentStart = async function(studentId){
    if(_role!=="admin") return;
    const classId=_classId, sb=getSb();
    const student=_cachedClass?.students?.find(s=>s.student_id===studentId);
    if(!student || _studentScheduleLoadError) {alert("Cần tải lại lịch học trước khi sửa ngày bắt đầu.");return;}
    const periodId=document.getElementById("cvEnrollmentPeriod")?.value;
    const dateInput=document.getElementById("cvEnrollmentStart");
    if(!dateInput?.reportValidity()) return;
    const newDate=dateInput.value;
    const periods=classEnrollmentPeriods(student);
    const period=periods.find(p=>String(p.id)===periodId && p.joined_at && !p.is_trial);
    if(!period || pendingEnrollmentStarts.has(periodId)) return;
    const oldDate=period.joined_at.slice(0,10);
    if(newDate>=oldDate){alert("Ngày mới phải sớm hơn ngày bắt đầu của giai đoạn đã chọn.");return;}
    if(periods.some(p=>p!==period && (p.joined_at || "0000-00-00").slice(0,10)<oldDate &&
      (p.left_at || "9999-99-99").slice(0,10)>newDate)){
      alert("Ngày mới chồng lên một giai đoạn học trước đó.");return;
    }
    pendingEnrollmentStarts.add(periodId);
    try {
      const {data:payments,error:paymentError}=await sb.from("tuition_payments")
        .select("month,locked_at,amount_paid").eq("student_id",studentId)
        .gte("month",newDate.slice(0,7)+"-01").lte("month",oldDate.slice(0,7)+"-01");
      if(paymentError) throw paymentError;
      if((payments || []).some(p=>p.locked_at || Number(p.amount_paid)>0)){
        alert("Khoảng ngày này có tháng đã chốt hoặc đã thu học phí. Hãy đối chiếu với kế toán trước khi sửa.");return;
      }
      const schedules=_cachedClass.class_schedules||[];
      const rows=[];
      const month=dateFromStr(newDate.slice(0,7)+"-01");
      while(monthStart(month.getMonth(),month.getFullYear())<oldDate){
        const m=month.getMonth(), y=month.getFullYear();
        for(const item of generateStudentOccurrences(studentId,getSchedulesForMonth(schedules,m,y),m,y)){
          const alreadyEnrolled=periods.some(p=>p!==period &&
            (p.joined_at || "0000-00-00").slice(0,10)<=item.date &&
            (p.left_at || "9999-99-99").slice(0,10)>=item.date);
          if(item.date>=newDate && item.date<oldDate && !alreadyEnrolled) rows.push({
            class_id:classId,student_id:studentId,date:item.date,status:"absent",
            schedule_id:item.schedule_id,session_no:item.session_no,
          });
        }
        month.setMonth(m+1);
      }
      if(rows.length){
        const {error}=await sb.from("attendance").upsert(uniqueAttendanceRows(rows),
          {onConflict:"class_id,student_id,date",ignoreDuplicates:true});
        if(error) throw error;
      }
      let update=sb.from("class_students").update({joined_at:newDate+"T12:00:00+07:00"})
        .eq("id",period.id).eq("class_id",classId).eq("student_id",studentId).eq("joined_at",period.joined_at);
      update=period.left_at ? update.eq("left_at",period.left_at) : update.is("left_at",null);
      const {data:saved,error}=await update.select("id").maybeSingle();
      if(error) throw error;
      if(!saved) throw new Error("Giai đoạn học đã thay đổi. Hãy tải lại và kiểm tra.");
      if(_classId===classId){cvCloseAddStudent();await loadAndRender();}
    } catch(error){alert("Không thể lưu ngày bắt đầu học: "+error.message);}
    finally{pendingEnrollmentStarts.delete(periodId);}
  };

  window.cvConfirmEditStudentSchedule = async function(studentId, studentName){
    if(!canTakeAttendance(_role)) return;
    const sb=getSb();
    const sched=getSchedulesForMonth(_cachedClass.class_schedules||[],_currentMonth,_currentYear);
    const effectiveFrom = document.getElementById("cvScheduleEffectiveFrom")?.value || "";
    if(!effectiveFrom){
      alert("Vui lòng chọn ngày bắt đầu đổi lịch.");
      return;
    }
    const selectedSchedules = chooseSchedulesForStudent(studentName, sched);
    if(selectedSchedules === null) return;
    if(!selectedSchedules.length && sched.length){
      alert("Lớp chưa có lịch học hợp lệ.");
      return;
    }
    if(selectedSchedules.length){
      const rows = selectedSchedules.map(s => ({
        class_id: _classId,
        student_id: studentId,
        session_no: Number(s.session_no || 1),
        schedule_id: s.id,
        effective_from: effectiveFrom
      }));
      const { error: scheduleError } = await sb
        .from("class_student_schedules")
        .upsert(rows, { onConflict: "class_id,student_id,session_no,effective_from" });
      if(scheduleError){ alert("Lỗi lưu lịch học sinh: "+scheduleError.message); return; }
      if(!_studentScheduleHistory[studentId]) _studentScheduleHistory[studentId] = [];
      _studentScheduleHistory[studentId] = _studentScheduleHistory[studentId].filter(row => String(row.effective_from || "2000-01-01").slice(0,10) !== effectiveFrom);
      _studentScheduleHistory[studentId].push(...rows);
      const currentSelected = getStudentSelectedScheduleIds(studentId, todayStr());
      if(currentSelected?.size) _studentScheduleMap[studentId] = currentSelected;
    } else {
      alert("Lớp chưa có lịch học hợp lệ.");
      return;
    }

    await window.AppAdminTools?.recordAudit?.("class_student_schedule_updated", {
      target_type: "class_student_schedule",
      target_id: _classId,
      class_id: _classId,
      student_id: studentId,
      student_name: studentName || null,
      schedule_ids: selectedSchedules.map(s => s.id),
      effective_from: effectiveFrom,
    });
    cvCloseAddStudent();
    await renderAttendanceTab();
  };

  window.cvSearchStudents = async function(){
    const search=document.getElementById("cvStudentSearch");
    if(!search || search.disabled) return;
    const q=search.value;
    const resultsDiv=document.getElementById("cvSearchResults");
    if(!resultsDiv) return;
    if(q.trim().length<1){resultsDiv.innerHTML="";return;}
    const existingActiveIds=(_cachedClass.students||[]).filter(s=>!s.left_at).map(s=>s.student_id);
    let localMatches = [];
    try{
      localMatches = (await getStudentSearchPool()).filter(u => matchesStudentSearch(u, q)).slice(0, 10);
    }catch(error){
      if(search.isConnected&&!search.disabled&&search.value===q)
        resultsDiv.innerHTML='<p style="font-size:13px;color:var(--red)">Lỗi tải danh sách học sinh: '+esc(error.message)+'</p>';
      return;
    }
    if(!search.isConnected||search.disabled||search.value!==q) return;
    if(!localMatches.length){
      resultsDiv.innerHTML='<p style="font-size:13px;color:var(--ink-light)">Không tìm thấy học sinh nào.</p>';
      return;
    }
    let localHtml="";
    localMatches.forEach(u=>{
      const alreadyIn=existingActiveIds.includes(u.id);
      localHtml+='<div style="display:flex;justify-content:space-between;align-items:center;'+
        'padding:8px 10px;border-radius:8px;margin-bottom:4px;'+
        'background:'+(alreadyIn?"var(--surface)":"var(--white)")+';border:1px solid var(--border)">'+
        "<div>"+
        '<div style="font-weight:600;font-size:.85rem;color:var(--navy)">'+esc(u.full_name||"—")+"</div>"+
        '<div style="font-size:.75rem;color:var(--ink-mid)">'+esc(u.email||"")+"</div>"+
        "</div>"+
        (alreadyIn
          ?'<span style="font-size:.75rem;color:var(--ink-light)">Đã trong lớp</span>'
          :'<button type="button" data-student-id="'+esc(u.id)+'" class="btn btn-primary btn-sm">Thêm</button>')+
        "</div>";
    });
    resultsDiv.innerHTML=localHtml;
    resultsDiv.querySelectorAll("[data-student-id]").forEach(button=>{
      const student=localMatches.find(item=>item.id===button.dataset.studentId);
      button.addEventListener("click",()=>cvOpenSchedulePicker(student.id,student.full_name));
    });
  };

  window.cvOpenSchedulePicker = function(studentId, studentName, createdAccounts){
    const resultsDiv=document.getElementById("cvSearchResults");
    if(!resultsDiv) return;
    const modal=resultsDiv.closest("#cvAddStudentModal");
    hideClassStudentSearch(modal);
    modal.querySelector(".popup-header h3").textContent="Thêm học sinh vào lớp";
    const sched=getSchedulesForMonth(_cachedClass.class_schedules||[],_currentMonth,_currentYear);
    const today = todayStr();
    const credentials=createdAccounts
      ? '<details style="margin-top:10px"><summary>Tài khoản vừa tạo</summary>'+
        [ ["Học sinh",createdAccounts.student], ["Phụ huynh",createdAccounts.parent] ]
          .filter(([,account])=>account?.password)
          .map(([label,account])=>'<p><b>'+label+'</b><br>'+esc(account.email)+'<br>Mật khẩu: '+esc(account.password)+'</p>').join("")+
        '</details>'
      : '';
    resultsDiv.innerHTML =
      '<div style="padding:10px;border-radius:10px;background:#fff;border:1px solid var(--border)">'+
        '<div style="display:flex;justify-content:space-between;gap:10px;align-items:center">'+
          '<div>'+
            '<div style="font-weight:800;color:var(--navy)">Chọn lịch học</div>'+
            '<div style="font-size:.82rem;color:var(--ink-mid);margin-top:2px">'+esc(studentName)+'</div>'+
          '</div>'+
          '<button type="button" onclick="cvOpenAddStudent()" class="btn btn-outline btn-sm">Đổi học sinh</button>'+
        '</div>'+
        credentials+
        '<div style="margin-top:10px" class="fg">'+
          '<label>Ngày bắt đầu vào lớp</label>'+
          '<input id="cvAddStudentJoinedAt" type="date" value="'+today+'">'+
          '<div style="font-size:.78rem;color:var(--ink-light);margin-top:4px">Chọn đúng ngày học sinh bắt đầu học thực tế để học phí và điểm danh tháng cũ tính đúng.</div>'+
        '</div>'+
        buildSchedulePickerHtml(sched)+
        '<div style="display:flex;justify-content:flex-end;gap:8px;margin-top:12px">'+
          '<button type="button" data-confirm-enrollment class="btn btn-primary btn-sm">Xác nhận thêm</button>'+
        '</div>'+
      '</div>';
    resultsDiv.querySelector("[data-confirm-enrollment]").addEventListener("click",()=>cvConfirmAddStudent(studentId,studentName));
  };

  const pendingClassStudentAdds=new Set();
  window.cvConfirmAddStudent = async function(studentId,studentName){
    const sb=getSb(), classId=_classId, today=todayStr();
    const pendingKey=classId+':'+studentId;
    if(pendingClassStudentAdds.has(pendingKey)) return;
    if((_cachedClass.students || []).some(s=>s.student_id===studentId && !s.left_at)){
      alert("Học sinh đang ở trong lớp.");return;
    }
    const joinedDate = document.getElementById("cvAddStudentJoinedAt")?.value || "";
    if(!joinedDate){
      alert("Vui lòng chọn ngày bắt đầu vào lớp.");
      return;
    }
    const joinedAt = joinedDate + "T12:00:00";
    const sched=getSchedulesForMonth(_cachedClass.class_schedules||[],_currentMonth,_currentYear);
    const selectedSchedules = chooseSchedulesForStudent(studentName, sched);
    if(selectedSchedules === null) return;
    if(!selectedSchedules.length && sched.length){
      alert("Lớp chưa có lịch học hợp lệ.");
      return;
    }
    pendingClassStudentAdds.add(pendingKey);
    try{
    const{data:newRow,error}=await sb.from("class_students")
      .insert([{class_id:classId,student_id:studentId,joined_at:joinedAt}])
      .select().single();
    if(error){alert("Lỗi: "+error.message);return;}
    if(selectedSchedules.length){
      const rows = selectedSchedules.map(s => ({
        class_id: classId,
        student_id: studentId,
        session_no: Number(s.session_no || 1),
        schedule_id: s.id,
        effective_from: joinedDate
      }));
      const { error: scheduleError } = await sb.from("class_student_schedules").upsert(rows, { onConflict: "class_id,student_id,session_no,effective_from" });
      if(scheduleError){ alert("Lỗi lưu lịch học sinh: "+scheduleError.message); return; }
      _studentScheduleHistory[studentId] = rows;
      _studentScheduleMap[studentId] = new Set(selectedSchedules.map(s => Number(s.id)));
    }
    const pastRows=generateOccurrences(selectedSchedules.length ? selectedSchedules : sched,_currentMonth,_currentYear)
      .filter(item=>item.date>=joinedDate && item.date<today)
      .map(item=>({class_id:classId,student_id:studentId,date:item.date,status:"absent",schedule_id:item.schedule_id,session_no:item.session_no}));
    if(pastRows.length>0){
      // Rejoining must not replace attendance already recorded during an earlier enrollment.
      await sb.from("attendance").upsert(
        uniqueAttendanceRows(pastRows),
        {onConflict:"class_id,student_id,date",ignoreDuplicates:true}
      );
    }
    const{data:userData}=await sb.from("users").select("id,full_name").eq("id",studentId).single();
    _cachedClass.students=mergeClassStudentRows([...(_cachedClass.students || []),{id:newRow.id,student_id:studentId,joined_at:newRow.joined_at,left_at:null,user:userData}]);
    await window.AppAdminTools?.recordAudit?.("class_student_added", {
      target_type: "class_student",
      target_id: classId,
      class_id: classId,
      student_id: studentId,
      student_name: userData?.full_name || studentName || null,
      joined_at: joinedDate,
    });
    try {
      await sb.from("trial_lesson_requests")
        .update({ status: "enrolled", handled_at: new Date().toISOString() })
        .eq("trial_class_id", classId)
        .eq("student_id", studentId)
        .neq("status", "enrolled");
    } catch(trialErr) {
      console.warn("Lỗi đồng bộ trạng thái học thử:", trialErr);
    }
    cvCloseAddStudent();
    await loadAndRender();
    }finally{pendingClassStudentAdds.delete(pendingKey);}
  };

  /* â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
     TAB Äá»€ THI
  â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â• */
  function getExamAccessMeta(startsAt, endsAt){
    const now = new Date();
    let canDo = true;
    let note = "";
    if(startsAt && endsAt){
      const startDt = new Date(startsAt);
      const endDt = new Date(endsAt);
      if(now < startDt){ canDo = false; note = "Chưa đến giờ làm bài"; }
      else if(now > endDt){ canDo = false; note = "Đã hết giờ làm bài"; }
      else note = "Đang trong thời gian làm bài";
    }
    return {
      canDo,
      note,
      scheduleLabel: startsAt && endsAt
        ? "🕐 " + fmtDT(startsAt) + " → " + fmtDT(endsAt)
        : "🗓 Không giới hạn"
    };
  }

  function buildSessionExamInfo(source){
    if(!source) return null;
    if(source.type === "pdf"){
      return {
        type: "pdf",
        id: source.id,
        title: source.title,
        duration_minutes: source.duration_minutes,
        total_points: source.total_points,
        question_types: source.question_types || [],
        starts_at: source.starts_at || null,
        ends_at: source.ends_at || null
      };
    }
    return {
      type: "exam",
      id: source.id,
      title: source.title,
      duration_minutes: source.duration_minutes,
      total_points: source.total_points,
      exam_questions: source.exam_questions || [],
      starts_at: source.starts_at || null,
      ends_at: source.ends_at || null
    };
  }

  function renderStudentPracticeBlock(examInfo, resultState){
    if(!examInfo) return "";
    const isCompactMobile = window.matchMedia("(max-width: 768px)").matches;
    const access = getExamAccessMeta(examInfo.starts_at, examInfo.ends_at);

    if(examInfo.type === "pdf"){
      const results = resultState.pdfResultsMap[examInfo.id] || [];
      const submitted = results.filter(r=>r.submitted_at);
      const lastResult = submitted[0] || null;
      const inProgress = submitted.length === 0
        ? (results.find(r=>!r.submitted_at && (r.seconds_left||0) > 0) || null)
        : null;
      const hasEssay = (examInfo.question_types || []).includes("essay");
      let actionsHtml = "";
      if(lastResult){
        const score = lastResult.score_total ?? lastResult.score_auto ?? "?";
        const waiting = hasEssay && lastResult.score_total === null;
        actionsHtml += '<span style="background:#dcfce7;color:#15803d;font-size:.78rem;font-weight:700;padding:3px 10px;border-radius:20px;white-space:nowrap">✓ '+score+' / '+(examInfo.total_points||0)+' đ</span>';
        if(waiting){
          actionsHtml += ' <span style="background:#fef3c7;color:#b45309;font-size:.72rem;padding:2px 8px;border-radius:20px">⏳ Chờ chấm tự luận</span>';
        }
        actionsHtml += ' <button onclick="location.href=\'pdf_exam.html?exam='+encodeURIComponent(examInfo.id)+'&classId='+encodeURIComponent(_classId)+'&action=review&resultId='+encodeURIComponent(lastResult.id)+'\'" class="btn btn-outline btn-sm" style="font-size:.75rem">Xem lại</button>';
      } else if(!access.canDo && (examInfo.starts_at || examInfo.ends_at)){
        actionsHtml = '<div style="font-size:.75rem;color:var(--ink-mid);padding:6px 10px;background:var(--surface);border-radius:8px;white-space:nowrap">'+access.note+'</div>';
      } else if(inProgress){
        const secsLeft = Math.max(0,(inProgress.seconds_left||0)-300);
        const minLeft = Math.floor(secsLeft/60);
        const secLeft = secsLeft%60;
        actionsHtml = '<button onclick="location.href=\'pdf_exam.html?exam='+encodeURIComponent(examInfo.id)+'&classId='+encodeURIComponent(_classId)+'\'" style="background:linear-gradient(135deg,#f59e0b,#d97706);color:#fff;border:none;padding:8px 14px;border-radius:8px;font-size:.82rem;font-weight:600;cursor:pointer;white-space:nowrap;font-family:var(--font-body)">Làm bài tiếp ('+minLeft+':'+String(secLeft).padStart(2,"0")+')</button>';
      } else {
        actionsHtml = '<button onclick="location.href=\'pdf_exam.html?exam='+encodeURIComponent(examInfo.id)+'&classId='+encodeURIComponent(_classId)+'\'" style="background:linear-gradient(135deg,var(--navy),var(--navy-mid));color:var(--gold-light);border:none;padding:8px 16px;border-radius:8px;font-size:.82rem;font-weight:600;cursor:pointer;white-space:nowrap;font-family:var(--font-body)">Làm bài</button>';
      }

      return '<div style="margin-top:12px;padding:'+(isCompactMobile ? '14px' : '12px 14px')+';border-radius:14px;border:1px solid #bfdbfe;background:linear-gradient(180deg,#f8fbff 0%,#eef6ff 100%);box-shadow:0 10px 24px rgba(29,107,209,.08)">'+
        '<div style="font-size:.72rem;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:#1d4ed8;margin-bottom:10px">Đề luyện tập</div>'+
        '<div style="display:flex;justify-content:space-between;align-items:'+(isCompactMobile ? 'stretch' : 'center')+';gap:12px;flex-wrap:wrap;flex-direction:'+(isCompactMobile ? 'column' : 'row')+'">'+
          '<div style="flex:1;min-width:0">'+
            '<div style="font-weight:700;color:var(--navy)">'+esc(examInfo.title)+'</div>'+
            '<div style="font-size:'+(isCompactMobile ? '.82rem' : '.75rem')+';color:var(--ink-mid);line-height:1.6">📄 PDF • ⏱ '+(examInfo.duration_minutes||0)+' phút • 🏆 '+(examInfo.total_points||0)+' điểm • '+access.scheduleLabel+'</div>'+
            (access.note && access.canDo ? '<div style="font-size:.72rem;color:#16a34a;margin-top:2px">'+access.note+'</div>' : '')+
          '</div>'+
          '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;width:'+(isCompactMobile ? '100%' : 'auto')+';justify-content:'+(isCompactMobile ? 'flex-start' : 'flex-end')+'">'+actionsHtml+'</div>'+
        '</div>'+
      '</div>';
    }

    const results = resultState.resultsMap[examInfo.id] || [];
    const submitted = results.filter(r=>r.submitted_at);
    const lastResult = submitted[0] || null;
    const inProgress = submitted.length === 0
      ? (results.find(r=>!r.submitted_at && (r.seconds_left||0) > 0) || null)
      : null;
    const hasEssay = (examInfo.exam_questions || []).some(eq=>eq.question?.question_type === "essay");
    let actionsHtml = "";
    if(lastResult){
      const score = lastResult.score_total ?? lastResult.score_auto ?? "?";
      const waiting = hasEssay && lastResult.score_essay === null && lastResult.score_total === null;
      actionsHtml += '<span style="background:#dcfce7;color:#15803d;font-size:.78rem;font-weight:700;padding:3px 10px;border-radius:20px;white-space:nowrap">✓ '+score+' / '+(examInfo.total_points||0)+' đ</span>';
      if(waiting){
        actionsHtml += ' <span style="background:#fef3c7;color:#b45309;font-size:.72rem;padding:2px 8px;border-radius:20px">⏳ Chờ chấm tự luận</span>';
      }
      actionsHtml += ' <button onclick="cvOpenStudentReview(\''+lastResult.id+'\',\''+examInfo.id+'\',\''+examInfo.title.replace(/'/g,"\\'")+'\')" class="btn btn-outline btn-sm" style="font-size:.75rem">Xem lại</button>';
    } else if(!access.canDo && (examInfo.starts_at || examInfo.ends_at)){
      actionsHtml = '<div style="font-size:.75rem;color:var(--ink-mid);padding:6px 10px;background:var(--surface);border-radius:8px;white-space:nowrap">'+access.note+'</div>';
    } else if(inProgress){
      const secsLeft = Math.max(0,(inProgress.seconds_left||0)-300);
      const minLeft = Math.floor(secsLeft/60);
      const secLeft = secsLeft%60;
      actionsHtml = '<button onclick="resumeExam(\''+examInfo.id+'\',\''+examInfo.title.replace(/'/g,"\\'")+'\','+(examInfo.total_points||0)+',\''+inProgress.id+'\','+secsLeft+')" style="background:linear-gradient(135deg,#f59e0b,#d97706);color:#fff;border:none;padding:8px 14px;border-radius:8px;font-size:.82rem;font-weight:600;cursor:pointer;white-space:nowrap;font-family:var(--font-body)">Làm bài tiếp ('+minLeft+':'+String(secLeft).padStart(2,"0")+')</button>';
    } else {
      actionsHtml = '<button onclick="startExam(\''+examInfo.id+'\',\''+examInfo.title.replace(/'/g,"\\'")+'\','+(examInfo.duration_minutes||0)+','+(examInfo.total_points||0)+',\''+_classId+'\')" style="background:linear-gradient(135deg,var(--navy),var(--navy-mid));color:var(--gold-light);border:none;padding:8px 16px;border-radius:8px;font-size:.82rem;font-weight:600;cursor:pointer;white-space:nowrap;font-family:var(--font-body)">Làm bài</button>';
    }

    const matchedReviews = (resultState.reviewExams || []).filter(re => re.parent_exam_id === examInfo.id);
    const reviewHtml = matchedReviews.map(re => {
      const rResults = resultState.resultsMap[re.id] || [];
      const rSubmitted = rResults.filter(r => r.submitted_at);
      const rLastResult = rSubmitted[0] || null;
      const rInProgress = (rSubmitted.length === 0) ? (rResults.find(r => !r.submitted_at && r.seconds_left > 0) || null) : null;
      const rAttemptCount = rSubmitted.length;

      let rScoreBadge = "";
      if (rLastResult) {
        const rScore = rLastResult.score_total ?? rLastResult.score_auto ?? "?";
        rScoreBadge = '<span style="background:#fef3c7;color:#d97706;border:1.5px solid #f59e0b;font-size:.78rem;font-weight:700;padding:3px 10px;border-radius:20px;white-space:nowrap">✓ ' + rScore + ' / ' + re.total_points + ' đ</span>';
      }

      let rActionBtn = "";
      if (rInProgress) {
        const rSecsLeft = Math.max(0, (rInProgress.seconds_left || 0) - 300);
        const rMinLeft = Math.floor(rSecsLeft / 60);
        const rSecLeft2 = rSecsLeft % 60;
        const rTimeStr = rMinLeft + ":" + String(rSecLeft2).padStart(2,"0");
        rActionBtn = '<button onclick="resumeExam(\'' + re.id + '\',\'' + re.title.replace(/'/g,"\\'") + '\',' + re.total_points + ',\'' + rInProgress.id + '\',' + rSecsLeft + ')" style="background:linear-gradient(135deg,#f59e0b,#d97706);color:#fff;border:none;padding:8px 14px;border-radius:8px;font-size:.82rem;font-weight:600;cursor:pointer;white-space:nowrap;font-family:var(--font-body);flex-shrink:0">▶ Làm tiếp (' + rTimeStr + ')</button>';
      } else if (rLastResult) {
        rActionBtn = '<div style="font-size:.78rem;font-weight:600;color:#d97706;padding:6px 12px;background:#fef3c7;border-radius:8px;white-space:nowrap">✔ Đã hoàn thành</div>';
      } else {
        rActionBtn = '<button onclick="startExam(\'' + re.id + '\',\'' + re.title.replace(/'/g,"\\'") + '\',' + re.duration_minutes + ',' + re.total_points + ',\'' + _classId + '\')" style="background:linear-gradient(135deg,#d97706,#b45309);color:#fff;border:none;padding:8px 16px;border-radius:8px;font-size:.82rem;font-weight:600;cursor:pointer;white-space:nowrap;font-family:var(--font-body);flex-shrink:0">' + (rAttemptCount > 0 ? "🔄 Làm lại" : "📝 Làm bài") + '</button>';
      }

      return '<div style="margin-top:8px;margin-left:20px;padding:12px 14px;background:#fffbeb;border:1px solid #fde047;border-radius:10px;border-left:3px solid #f59e0b">' +
        '<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap">' +
          '<div style="flex:1;min-width:0">' +
            '<div style="font-weight:700;font-size:.85rem;color:#92400e;margin-bottom:3px">⚠️ ' + esc(re.title) + "</div>" +
            '<div style="font-size:.75rem;color:#b45309">⏱ ' + re.duration_minutes + " phút &nbsp;•&nbsp; 🏆 " + re.total_points + "đ</div>" +
          '</div>' +
          '<div style="display:flex;align-items:center;gap:8px;flex-shrink:0;flex-wrap:wrap">' +
            rScoreBadge + rActionBtn +
          '</div>' +
        '</div>' +
      '</div>';
    }).join("");

    return '<div style="margin-top:12px;padding:'+(isCompactMobile ? '14px' : '12px 14px')+';border-radius:14px;border:1px solid #bfdbfe;background:linear-gradient(180deg,#f8fbff 0%,#eef6ff 100%);box-shadow:0 10px 24px rgba(29,107,209,.08)">'+
      '<div style="font-size:.72rem;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:#1d4ed8;margin-bottom:10px">Đề luyện tập</div>'+
      '<div style="display:flex;justify-content:space-between;align-items:'+(isCompactMobile ? 'stretch' : 'center')+';gap:12px;flex-wrap:wrap;flex-direction:'+(isCompactMobile ? 'column' : 'row')+'">'+
        '<div style="flex:1;min-width:0">'+
          '<div style="font-weight:700;color:var(--navy)">'+esc(examInfo.title)+'</div>'+
          '<div style="font-size:'+(isCompactMobile ? '.82rem' : '.75rem')+';color:var(--ink-mid);line-height:1.6">⏱ '+(examInfo.duration_minutes||0)+' phút • 🏆 '+(examInfo.total_points||0)+' điểm • '+access.scheduleLabel+'</div>'+
          (access.note && access.canDo ? '<div style="font-size:.72rem;color:#16a34a;margin-top:2px">'+access.note+'</div>' : '')+
        '</div>'+
        '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;width:'+(isCompactMobile ? '100%' : 'auto')+';justify-content:'+(isCompactMobile ? 'flex-start' : 'flex-end')+'">'+actionsHtml+'</div>'+
      '</div>'+
    '</div>' + reviewHtml;
  }

  function renderAdminPracticeBlock(examInfo, submitState){
    if(!examInfo) return "";
    const isCompactMobile = window.matchMedia("(max-width: 768px)").matches;
    const access = getExamAccessMeta(examInfo.starts_at, examInfo.ends_at);
    if(examInfo.type === "pdf"){
      const count = submitState.pdfSubmitCount[examInfo.id] || 0;
      return '<div style="margin-top:12px;padding:'+(isCompactMobile ? '14px' : '12px 14px')+';border-radius:14px;border:1px solid #bfdbfe;background:linear-gradient(180deg,#f8fbff 0%,#eef6ff 100%);box-shadow:0 10px 24px rgba(29,107,209,.08)">'+
        '<div style="font-size:.72rem;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:#1d4ed8;margin-bottom:10px">Đề luyện tập</div>'+
        '<div style="display:flex;justify-content:space-between;align-items:'+(isCompactMobile ? 'stretch' : 'center')+';gap:12px;flex-wrap:wrap;flex-direction:'+(isCompactMobile ? 'column' : 'row')+'">'+
          '<div style="flex:1;min-width:0">'+
            '<div style="font-weight:700;color:var(--navy)">'+esc(examInfo.title)+'</div>'+
            '<div style="font-size:'+(isCompactMobile ? '.82rem' : '.75rem')+';color:var(--ink-mid);line-height:1.6">📄 PDF • ⏱ '+(examInfo.duration_minutes||0)+' phút • 🏆 '+(examInfo.total_points||0)+' điểm • '+access.scheduleLabel+'</div>'+
          '</div>'+
          '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;width:'+(isCompactMobile ? '100%' : 'auto')+';justify-content:'+(isCompactMobile ? 'flex-start' : 'flex-end')+'">'+
            '<span style="background:var(--navy);color:var(--gold-light);padding:3px 12px;border-radius:20px;font-size:.78rem;font-weight:700">'+count+' bài đã nộp</span>'+
            '<button onclick="location.href=\'pdf_exam.html?exam='+encodeURIComponent(examInfo.id)+'&classId='+encodeURIComponent(_classId)+'\'" class="btn btn-outline btn-sm">Mở đề PDF</button>'+
          '</div>'+
        '</div>'+
      '</div>';
    }

    const count = submitState.submitCount[examInfo.id] || 0;
    return '<div style="margin-top:12px;padding:'+(isCompactMobile ? '14px' : '12px 14px')+';border-radius:14px;border:1px solid #bfdbfe;background:linear-gradient(180deg,#f8fbff 0%,#eef6ff 100%);box-shadow:0 10px 24px rgba(29,107,209,.08)">'+
      '<div style="font-size:.72rem;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:#1d4ed8;margin-bottom:10px">Đề luyện tập</div>'+
      '<div style="display:flex;justify-content:space-between;align-items:'+(isCompactMobile ? 'stretch' : 'center')+';gap:12px;flex-wrap:wrap;flex-direction:'+(isCompactMobile ? 'column' : 'row')+'">'+
        '<div onclick="cvOpenExamResult(\''+examInfo.id+'\',\''+examInfo.title.replace(/'/g,"\\'")+'\',\''+_classId+'\')" style="flex:1;min-width:0;cursor:pointer">'+
          '<div style="font-weight:700;color:var(--navy)">'+esc(examInfo.title)+'</div>'+
          '<div style="font-size:'+(isCompactMobile ? '.82rem' : '.75rem')+';color:var(--ink-mid);line-height:1.6">⏱ '+(examInfo.duration_minutes||0)+' phút • 🏆 '+(examInfo.total_points||0)+' điểm • '+access.scheduleLabel+'</div>'+
        '</div>'+
        '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;width:'+(isCompactMobile ? '100%' : 'auto')+';justify-content:'+(isCompactMobile ? 'flex-start' : 'flex-end')+'">'+
          '<span style="background:var(--navy);color:var(--gold-light);padding:3px 12px;border-radius:20px;font-size:.78rem;font-weight:700">'+count+' bài đã nộp</span>'+
          '<button onclick="cvOpenExamResult(\''+examInfo.id+'\',\''+examInfo.title.replace(/'/g,"\\'")+'\',\''+_classId+'\')" class="btn btn-outline btn-sm">Xem kết quả</button>'+
        '</div>'+
      '</div>'+
    '</div>';
  }

  function renderClassSessionCard(session, lesson, examInfo, role, examState){
    const isCompactMobile = window.matchMedia("(max-width: 768px)").matches;
    const summary = lesson?.summary
      ? '<div style="font-size:.84rem;line-height:1.65;color:var(--ink-mid);margin-top:6px">'+esc(lesson.summary)+'</div>'
      : '';
    const mediaHtml =
      '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">'+
        (lesson?.lecture_video_url ? '<a class="btn btn-outline btn-sm" href="'+esc(lesson.lecture_video_url)+'" target="_blank" rel="noopener">Video bài giảng</a>' : '')+
        (lesson?.solution_video_url ? '<a class="btn btn-outline btn-sm" href="'+esc(lesson.solution_video_url)+'" target="_blank" rel="noopener">Video chữa bài</a>' : '')+
        (lesson?.document_link ? '<a class="btn btn-outline btn-sm" href="'+esc(lesson.document_link)+'" target="_blank" rel="noopener">Tài liệu</a>' : '')+
      '</div>';
    const practiceHtml = role === "student"
      ? renderStudentPracticeBlock(examInfo, examState)
      : renderAdminPracticeBlock(examInfo, examState);
    const canManage = canManageClassSessions(role);
    const editSessionId = session.primary_id || session.id;
    const actionHtml = canManage
      ? '<div style="display:flex;gap:8px;flex-wrap:wrap">'+
          '<button onclick="cvOpenAddClassSession(\''+editSessionId+'\')" class="btn btn-outline btn-sm">Sửa buổi</button>'+
          '<button onclick="cvDeleteClassSession(\''+editSessionId+'\')" class="btn btn-sm" style="background:var(--red-bg);color:var(--red);border:1px solid #fca5a5">Xóa buổi</button>'+
        '</div>'
      : "";
    const orderLabel = session.display_order || session.session_order || "—";
    const dateList = (session.session_dates && session.session_dates.length)
      ? session.session_dates
      : [session.session_date].filter(Boolean);
    const dateChips = dateList.map(date =>
      '<span style="font-size:.74rem;font-weight:700;padding:4px 10px;border-radius:999px;background:#eff6ff;color:#1d4ed8">'+esc(fmtSessionDate(date))+'</span>'
    ).join("");
    return '<div style="background:var(--white);border:1px solid var(--border);border-radius:18px;padding:'+(isCompactMobile ? '16px' : '16px 18px')+'">'+
      '<div style="display:grid;grid-template-columns:'+(isCompactMobile ? '1fr' : '82px minmax(0,1fr) auto')+';gap:16px;align-items:'+(isCompactMobile ? 'stretch' : 'center')+'">'+
        '<div style="width:'+(isCompactMobile ? '100%' : '82px')+';height:'+(isCompactMobile ? 'auto' : '82px')+';min-height:58px;border-radius:16px;background:linear-gradient(135deg,#0f3c73 0%,#1d6bd1 100%);box-shadow:0 12px 28px rgba(15,60,115,.18);color:#fff;display:flex;flex-direction:'+(isCompactMobile ? 'row' : 'column')+';align-items:center;justify-content:center;gap:'+(isCompactMobile ? '10px' : '2px')+';padding:'+(isCompactMobile ? '12px 14px' : '8px')+'">'+
          '<div style="font-size:.72rem;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:rgba(255,255,255,.78)">Buổi học</div>'+
          '<div style="font-size:'+(isCompactMobile ? '1.18rem' : '1.4rem')+';font-weight:800;line-height:1.1">'+orderLabel+'</div>'+
        '</div>'+
        '<div style="min-width:0">'+
          '<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:6px">'+
            dateChips+
            (examInfo ? '<span style="font-size:.74rem;font-weight:700;padding:4px 10px;border-radius:999px;background:#fff7ed;color:#c2410c">Có đề luyện tập</span>' : '<span style="font-size:.74rem;font-weight:700;padding:4px 10px;border-radius:999px;background:#f5f5f4;color:#57534e">Chưa gắn đề luyện tập</span>')+
          '</div>'+
          '<div style="font-weight:700;font-size:1rem;color:var(--navy);margin-top:'+(isCompactMobile ? '8px' : '4px')+'">'+esc(lesson?.name || "Chưa có tên bài học")+'</div>'+
          summary+
          mediaHtml+
          practiceHtml+
        '</div>'+
        '<div style="display:flex;justify-content:'+(isCompactMobile ? 'stretch' : 'flex-end')+';width:'+(isCompactMobile ? '100%' : 'auto')+'">'+actionHtml+'</div>'+
      '</div>'+
    '</div>';
  }

  function groupClassSessionsForLearning(sessions){
    const map = new Map();
    (sessions || []).forEach(session => {
      const key = [
        session.lesson_id || "",
        Number(session.session_order || 0),
        session.exam_id || "",
        session.pdf_exam_id || "",
        session.starts_at || "",
        session.ends_at || ""
      ].join("|");
      if(!map.has(key)){
        map.set(key, {
          ...session,
          primary_id: session.id,
          session_dates: [],
          session_ids: []
        });
      }
      const group = map.get(key);
      const date = String(session.session_date || "").slice(0,10);
      if(date && !group.session_dates.includes(date)) group.session_dates.push(date);
      group.session_ids.push(session.id);
      if(String(session.created_at || "") > String(group.created_at || "")){
        group.primary_id = session.id;
        group.created_at = session.created_at;
      }
    });
    return [...map.values()].map(group => ({
      ...group,
      session_dates: group.session_dates.sort(),
      session_date: group.session_dates[0] || group.session_date
    }));
  }



  async function renderExamsTab(){
    await renderExamsContent(document.getElementById("cvTabContent"));
  }

  async function renderExamsContent(tc){
    if(!tc) return;
    tc.innerHTML='<p style="color:var(--ink-light);font-size:.85rem">Đang tải buổi học và đề luyện tập...</p>';
    const sb=getSb(), role=_role;
    const isStudent = role === "student";
    const isParent = role === "parent";
    let reviewExamsQuery = null;
    if (isStudent && window._currentUserId) {
      reviewExamsQuery = sb.from("exams")
        .select("id,title,duration_minutes,total_points,is_review_generated,parent_exam_id,student_id,exam_questions(question:question_bank(question_type))")
        .eq("class_id", _classId)
        .eq("is_review_generated", true)
        .eq("student_id", window._currentUserId);
    } else if (isParent && window._currentUserId && _parentStudentIds && _parentStudentIds.size > 0) {
      reviewExamsQuery = sb.from("exams")
        .select("id,title,duration_minutes,total_points,is_review_generated,parent_exam_id,student_id,exam_questions(question:question_bank(question_type))")
        .eq("class_id", _classId)
        .eq("is_review_generated", true)
        .in("student_id", Array.from(_parentStudentIds));
    }

    const [
      {data:classSessions,error:classSessionsError},
      {data:gameRooms,error:gameRoomsError},
      {data:gamePlayers,error:gamePlayersError},
      reviewExamsResult,
      suppSessionsResult
    ] = await Promise.all([
      sb.from("class_sessions")
        .select("id,lesson_id,session_order,session_date,exam_id,pdf_exam_id,starts_at,ends_at,created_at")
        .eq("class_id",_classId)
        .order("session_order",{ascending:true}),
      sb.from("game_rooms").select("id,title,join_code,status,question_count,time_per_question,max_players,visibility,class_id,created_at").eq("class_id",_classId).order("created_at",{ascending:false}),
      sb.from("game_room_players").select("id,room_id,user_id,score,ready,joined_at"),
      reviewExamsQuery ? reviewExamsQuery : Promise.resolve({data:[],error:null}),
      sb.from("supplementary_sessions")
        .select(`
          id, topic, session_date, starts_at, ends_at, status, fee_per_student,
          teacher:users!teacher_id(full_name),
          room:rooms(room_name),
          students:supplementary_session_students(student_id, attendance_status)
        `)
        .eq("parent_class_id", _classId)
        .order("session_date", { ascending: false })
    ]);

    const reviewExams = reviewExamsResult?.data || [];
    const suppSessions = suppSessionsResult?.data || [];

    const sessionTableMissing = !!classSessionsError && isMissingRelationError(classSessionsError);
    if((classSessionsError && !sessionTableMissing) || gameRoomsError || gamePlayersError){
      const msg = classSessionsError?.message || gameRoomsError?.message || gamePlayersError?.message || "Không thể tải dữ liệu lớp học.";
      tc.innerHTML = '<p style="color:var(--red);font-size:.85rem;padding:12px">Lỗi tải dữ liệu: '+esc(msg)+'</p>';
      return;
    }

    const sessions = sessionTableMissing ? [] : (classSessions || []);
    const lessonIds = [...new Set(sessions.map(s=>s.lesson_id).filter(Boolean))];
    const reviewExamIds = reviewExams.map(re => re.id);
    const regularIds = [...new Set([
      ...sessions.map(s=>s.exam_id).filter(Boolean),
      ...reviewExamIds
    ])];
    const pdfIds = [...new Set([
      ...sessions.map(s=>s.pdf_exam_id).filter(Boolean)
    ])];

    const queryList = [
      lessonIds.length
        ? sb.from("lessons").select("id,name,summary,lecture_video_url,solution_video_url,document_link").in("id", lessonIds)
        : Promise.resolve({data:[],error:null}),
      regularIds.length
        ? sb.from("exams").select("id,title,duration_minutes,total_points,exam_questions(question:question_bank(question_type))").in("id", regularIds)
        : Promise.resolve({data:[],error:null}),
      pdfIds.length
        ? sb.from("pdf_exams").select("id,title,duration_minutes,total_points").in("id", pdfIds)
        : Promise.resolve({data:[],error:null}),
      pdfIds.length
        ? sb.from("pdf_exam_questions").select("pdf_exam_id,question_type").in("pdf_exam_id", pdfIds)
        : Promise.resolve({data:[],error:null})
    ];

    if(role === "student"){
      queryList.push(
        regularIds.length
          ? sb.from("exam_results").select("id,exam_id,attempt_no,submitted_at,score_auto,score_essay,score_total,seconds_left").eq("student_id",window._currentUserId).eq("class_id",_classId).in("exam_id",regularIds).order("attempt_no",{ascending:false})
          : Promise.resolve({data:[],error:null}),
        pdfIds.length
          ? sb.from("pdf_exam_results").select("id,pdf_exam_id,attempt_no,submitted_at,score_auto,score_total,seconds_left").eq("student_id",window._currentUserId).eq("class_id",_classId).in("pdf_exam_id",pdfIds).order("attempt_no",{ascending:false})
          : Promise.resolve({data:[],error:null})
      );
    } else {
      queryList.push(
        regularIds.length
          ? sb.from("exam_results").select("exam_id").not("submitted_at","is",null).eq("class_id",_classId).in("exam_id",regularIds)
          : Promise.resolve({data:[],error:null}),
        pdfIds.length
          ? sb.from("pdf_exam_results").select("pdf_exam_id").not("submitted_at","is",null).eq("class_id",_classId).in("pdf_exam_id",pdfIds)
          : Promise.resolve({data:[],error:null})
      );
    }

    const results = await Promise.all(queryList);
    const lessonError = results[0].error;
    const regularExamsError = results[1].error;
    const pdfExamsError = results[2].error;
    const pdfQuestionRowsError = results[3].error;
    const extraError = results[4].error || results[5].error;
    if(lessonError || regularExamsError || pdfExamsError || pdfQuestionRowsError || extraError){
      const msg = lessonError?.message || regularExamsError?.message || pdfExamsError?.message || pdfQuestionRowsError?.message || extraError?.message || "Không thể tải dữ liệu buổi học.";
      tc.innerHTML = '<p style="color:var(--red);font-size:.85rem;padding:12px">Lỗi tải dữ liệu: '+esc(msg)+'</p>';
      return;
    }

    const lessonRows = results[0].data || [];
    const lessonMap = Object.fromEntries(lessonRows.map(row => [row.id, row]));
    const regularMap = Object.fromEntries((results[1].data||[]).map(row => [row.id, row]));
    const pdfMap = Object.fromEntries((results[2].data||[]).map(row => [row.id, row]));
    const pdfQuestionTypeMap = {};
    (results[3].data || []).forEach(row => {
      if(!pdfQuestionTypeMap[row.pdf_exam_id]) pdfQuestionTypeMap[row.pdf_exam_id] = [];
      pdfQuestionTypeMap[row.pdf_exam_id].push(row.question_type);
    });

    const examState = role === "student"
      ? {
          resultsMap: (results[4].data||[]).reduce((acc,row)=>{ if(!acc[row.exam_id]) acc[row.exam_id]=[]; acc[row.exam_id].push(row); return acc; }, {}),
          pdfResultsMap: (results[5].data||[]).reduce((acc,row)=>{ if(!acc[row.pdf_exam_id]) acc[row.pdf_exam_id]=[]; acc[row.pdf_exam_id].push(row); return acc; }, {}),
          submitCount: {},
          pdfSubmitCount: {},
          reviewExams: reviewExams
        }
      : {
          resultsMap: {},
          pdfResultsMap: {},
          submitCount: (results[4].data||[]).reduce((acc,row)=>{ acc[row.exam_id]=(acc[row.exam_id]||0)+1; return acc; }, {}),
          pdfSubmitCount: (results[5].data||[]).reduce((acc,row)=>{ acc[row.pdf_exam_id]=(acc[row.pdf_exam_id]||0)+1; return acc; }, {}),
          reviewExams: reviewExams
        };

    const manualSessions = groupClassSessionsForLearning(sessions)
      .sort((a, b) => {
        const orderCompare = Number(b.session_order || 0) - Number(a.session_order || 0);
        if(orderCompare !== 0) return orderCompare;
        const dateCompare = String(b.session_date || "").localeCompare(String(a.session_date || ""));
        if(dateCompare !== 0) return dateCompare;
        return String(b.created_at || "").localeCompare(String(a.created_at || ""));
      });
    const sessionCards = manualSessions
      .map((session, index) => {
        const lesson = lessonMap[session.lesson_id] || null;
        let examInfo = null;
        if(session.exam_id && regularMap[session.exam_id]){
          examInfo = buildSessionExamInfo({
            type: "exam",
            ...regularMap[session.exam_id],
            starts_at: session.starts_at,
            ends_at: session.ends_at
          });
        } else if(session.pdf_exam_id && pdfMap[session.pdf_exam_id]){
          examInfo = buildSessionExamInfo({
            type: "pdf",
            ...pdfMap[session.pdf_exam_id],
            question_types: pdfQuestionTypeMap[session.pdf_exam_id] || [],
            starts_at: session.starts_at,
            ends_at: session.ends_at
          });
        }
        return renderClassSessionCard({
          ...session,
          display_order: manualSessions.length - index
        }, lesson, examInfo, role, examState);
      });

    const gameSectionHtml = buildClassGamesSection(role, gameRooms||[], gamePlayers||[]);
    const visibleSuppSessions = (suppSessions || []).filter(session => session.status !== "completed");
    const suppSectionHtml = (visibleSuppSessions.length > 0)
      ? '<div style="background:var(--white);border:1px solid rgba(217,119,6,.25);border-radius:14px;padding:16px 18px;margin-bottom:14px;box-shadow:0 6px 18px rgba(217,119,6,.06)">'+
          '<div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:12px">'+
            '<div><div style="font-weight:700;color:var(--navy)">⭐ Buổi dạy bổ sung của lớp (Phụ đạo)</div><div style="font-size:.78rem;color:var(--ink-mid);margin-top:2px">Bấm "Điểm danh & Hoàn thành" để chốt sĩ số và tự động tính học phí.</div></div>'+
            '<span style="font-size:.78rem;font-weight:700;padding:4px 10px;border-radius:999px;background:#fef3c7;color:#92400e">'+visibleSuppSessions.length+' buổi</span>'+
          '</div>'+
          '<div style="display:grid;gap:10px">'+
            visibleSuppSessions.map(s => {
              const isDone = s.status === "completed";
              const stuCount = (s.students || []).length;
              const feeStr = Number(s.fee_per_student || 0).toLocaleString("vi-VN") + "đ";
              const timeStr = (s.starts_at ? s.starts_at.slice(0,5) : "") + (s.ends_at ? " - " + s.ends_at.slice(0,5) : "");
              const roomStr = s.room?.room_name ? " • 🚪 " + esc(s.room.room_name) : "";
              const dateParts = String(s.session_date || "").split("-");
              const dateFormatted = dateParts.length === 3 ? `${dateParts[2]}/${dateParts[1]}/${dateParts[0]}` : s.session_date;
              const attBtn = canManageClassSessions(role)
                ? `<button onclick="cvOpenSupplementaryAttendanceModal('${s.id}')" class="btn btn-sm" style="background:${isDone ? '#10b981' : '#d97706'};color:#fff;font-weight:700;border:none;border-radius:8px;padding:6px 12px;cursor:pointer">${isDone ? '✓ Xem điểm danh' : '📝 Điểm danh & Hoàn thành'}</button>`
                : '';
              return `
                <div style="background:#fff;border:1px solid rgba(217,119,6,.2);border-left:4px solid ${isDone ? '#10b981' : '#d97706'};border-radius:12px;padding:12px 14px;display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">
                  <div>
                    <div style="font-weight:700;color:var(--navy);font-size:.92rem">⭐ ${esc(s.topic)}</div>
                    <div style="font-size:.78rem;color:var(--ink-mid);margin-top:4px">
                      📅 ${esc(dateFormatted)} (${esc(timeStr)})${roomStr}
                      • 👨‍🏫 ${esc(s.teacher?.full_name || 'GV')}
                      • 👥 ${stuCount} học sinh
                      • 💰 ${feeStr}
                    </div>
                  </div>
                  <div style="display:flex;align-items:center;gap:8px">
                    <span style="font-size:.74rem;font-weight:700;padding:3px 8px;border-radius:6px;background:${isDone ? '#dcfce7' : '#eff6ff'};color:${isDone ? '#15803d' : '#1d4ed8'}">
                      ${isDone ? 'Đã hoàn thành' : 'Chờ học'}
                    </span>
                    ${attBtn}
                  </div>
                </div>
              `;
            }).join("")+
          '</div>'+
        '</div>'
      : "";
    const actionsHtml = canManageClassSessions(role)
      ? '<div style="margin-bottom:14px;display:flex;gap:8px;flex-wrap:wrap">'+
          '<button onclick="cvOpenAddClassSession()" class="btn btn-primary btn-sm">+ Thêm buổi học</button>'+
          '<button onclick="cvOpenSupplementarySessionModal()" class="btn btn-sm" style="background:#c8962a;color:#fff;font-weight:700;border:none;border-radius:8px;padding:6px 12px;cursor:pointer">+ Thêm buổi dạy bổ sung</button>'+
        '</div>'
      : "";
    const sessionHint = sessionTableMissing
      ? '<div style="margin-bottom:14px;padding:12px 14px;border-radius:12px;background:#fff7ed;border:1px solid rgba(245,158,11,.28);color:#9a3412;font-size:.82rem">Tab này đã sẵn sàng cho kiểu "Buổi 1, Buổi 2..." nhưng database của bạn chưa có bảng <b>class_sessions</b>. Hãy chạy SQL mới rồi reload lại.</div>'
      : "";
    const sessionEmpty = '<div style="padding:18px;border:1px dashed #cbd5e1;border-radius:14px;background:#fff"><strong style="display:block;color:var(--navy);margin-bottom:6px">Chưa có buổi học nào</strong><div style="font-size:.84rem;color:var(--ink-mid)">Giáo viên bấm Thêm buổi học để tạo buổi học thủ công cho lớp.</div></div>';

    tc.innerHTML = gameSectionHtml + suppSectionHtml +
      '<div style="background:var(--white);border:1px solid var(--border);border-radius:14px;padding:16px 18px">'+
        '<div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:12px">'+
          '<div><div style="font-weight:700;color:var(--navy)">Các buổi học được tạo thủ công</div><div style="font-size:.78rem;color:var(--ink-mid);margin-top:2px">Buổi mới nhất nằm trên cùng, Buổi 1 nằm dưới cùng.</div></div>'+
          '<span style="font-size:.78rem;font-weight:700;padding:4px 10px;border-radius:999px;background:#eff6ff;color:#1d4ed8">'+sessionCards.length+' buổi</span>'+
        '</div>'+
        actionsHtml+
        sessionHint+
        '<div style="display:flex;flex-direction:column;gap:12px">'+(sessionCards.length ? sessionCards.join("") : sessionEmpty)+'</div>'+
      '</div>';
  }

  function buildClassGamesSection(role, rooms, players){
    const uid = window._currentUserId;
    const playerMap = {};
    (players||[]).forEach(p=>{
      if(!playerMap[p.room_id]) playerMap[p.room_id]=[];
      playerMap[p.room_id].push(p);
    });
    const openCreateBtn = window.AppPermissions?.has?.("game.rooms.create", role === "admin")
      ? '<button onclick="cvOpenClassGame()" class="btn btn-outline btn-sm">🎮 Tạo phòng game cho lớp</button>'
      : "";
    const roomsHtml = (rooms||[]).length
      ? rooms.map(room=>{
          const rows = playerMap[room.id] || [];
          const joined = rows.some(p=>p.user_id===uid);
          const isWaiting = room.status === "waiting";
          const isLive = room.status === "live";
          const isFull = rows.length >= Number(room.max_players||8);
          const canJoin = !joined && isWaiting && !isFull;
          const action = joined
            ? '<button onclick="location.href=\'game.html?action=open_room&roomId='+encodeURIComponent(room.id)+'&classId='+encodeURIComponent(_classId)+'\'" class="btn btn-primary btn-sm">Vào phòng</button>'
            : canJoin
              ? '<button onclick="location.href=\'game.html?action=join_room&roomId='+encodeURIComponent(room.id)+'&classId='+encodeURIComponent(_classId)+'\'" class="btn btn-primary btn-sm">Tham gia</button>'
              : '<button class="btn btn-outline btn-sm" disabled>'+(isWaiting?'Đã đầy':'Đã khóa')+'</button>';
          const statusText = room.status==="waiting"?"Đang chờ":room.status==="live"?"Đang đấu":"Đã kết thúc";
          const statusBg = isWaiting ? "#eff6ff" : isLive ? "#ecfdf5" : "#f5f5f4";
          const statusColor = isWaiting ? "#1d4ed8" : isLive ? "#15803d" : "#57534e";
          const visibilityText = room.visibility==="private" ? "Riêng tư" : "Công khai";
          return '<div style="padding:14px 16px;background:var(--white);border:1px solid var(--border);border-radius:10px;display:flex;align-items:center;gap:12px;flex-wrap:wrap">'+
            '<div style="flex:1;min-width:0">'+
              '<div style="font-weight:600;font-size:.9rem;color:var(--navy);margin-bottom:3px">'+esc(room.title||"Phòng game")+'</div>'+
              '<div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-bottom:5px">'+
                '<span style="font-size:.72rem;font-weight:700;padding:3px 9px;border-radius:999px;background:'+statusBg+';color:'+statusColor+'">'+esc(statusText)+'</span>'+
                '<span style="font-size:.72rem;font-weight:700;padding:3px 9px;border-radius:999px;background:#f8fafc;color:#475569;border:1px solid #e2e8f0">'+esc(visibilityText)+'</span>'+
                (joined ? '<span style="font-size:.72rem;font-weight:700;padding:3px 9px;border-radius:999px;background:#fff7ed;color:#c2410c">Bạn đang ở trong phòng</span>' : '')+
              '</div>'+
              '<div style="font-size:.75rem;color:var(--ink-mid)">Mã: '+esc(room.join_code||"—")+' &nbsp;•&nbsp; 👥 '+rows.length+'/'+(room.max_players||8)+' &nbsp;•&nbsp; ⏱ '+(room.time_per_question||0)+'s/câu &nbsp;•&nbsp; '+(room.question_count||0)+' câu</div>'+
            '</div>'+
            '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">'+action+'</div>'+
          '</div>';
        }).join("")
      : '<div style="color:var(--ink-light);font-size:.82rem;padding:12px">Chưa có phòng game nào gắn với lớp này.</div>';
    return '<div style="margin-bottom:16px;background:var(--white);border:1px solid var(--border);border-radius:12px;padding:14px 16px">'+
      '<div style="display:flex;justify-content:space-between;gap:12px;align-items:center;flex-wrap:wrap;margin-bottom:10px">'+
        '<div><div style="font-weight:700;color:var(--navy)">🎮 Game của lớp</div><div style="font-size:.76rem;color:var(--ink-mid)">Thi đấu nhanh giữa các học sinh trong lớp.</div></div>'+
        openCreateBtn+
      '</div>'+
      '<div style="display:flex;flex-direction:column;gap:8px">'+roomsHtml+'</div>'+
    '</div>';
  }

  

  

  window.cvOpenExamResult = async function(examId, examTitle, classId){
    const tc=document.getElementById("cvTabContent"); if(!tc) return;
    tc.innerHTML='<p style="color:var(--ink-light)">Đang tải kết quả...</p>';
    const sb=getSb();
    const students=(_cachedClass.students||[]).filter(s=>!s.left_at);
    const [{data:results},{data:exam},{data:eqTypes}]=await Promise.all([
      sb.from("exam_results").select("id,student_id,attempt_no,submitted_at,score_auto,score_essay,score_total")
        .eq("exam_id",examId).eq("class_id",classId).not("submitted_at","is",null),
      sb.from("exams").select("title,total_points").eq("id",examId).single(),
      sb.from("exam_questions").select("question:question_bank(question_type)").eq("exam_id",examId),
    ]);
    const examHasEssay=(eqTypes||[]).some(eq=>eq.question?.question_type==="essay");
    const bestMap={};
    (results||[]).forEach(r=>{
      const score=r.score_total??r.score_auto??-1;
      const prev=bestMap[r.student_id];
      const prevScore=prev?(prev.score_total??prev.score_auto??-1):-999;
      if(!prev||score>prevScore) bestMap[r.student_id]=r;
    });
    const ranked=students.map(s=>({...s,result:bestMap[s.student_id]||null})).sort((a,b)=>{
      const sa=a.result?(a.result.score_total??a.result.score_auto??-1):-1;
      const sb2=b.result?(b.result.score_total??b.result.score_auto??-1):-1;
      return sb2-sa;
    });

    tc.innerHTML=
      '<div style="display:flex;align-items:center;gap:10px;margin-bottom:16px">'+
        '<button onclick="cvSwitchTab(\'exams\')" class="btn btn-outline btn-sm" title="Quay lại" aria-label="Quay lại">←</button>'+
        '<div>'+
          '<div style="font-weight:700;font-size:.95rem;color:var(--navy)">'+exam?.title+'</div>'+
          '<div style="font-size:.75rem;color:var(--ink-mid)">'+(results?.length||0)+' bài đã nộp / '+students.length+' học sinh &nbsp;•&nbsp; Tổng điểm: '+exam?.total_points+'</div>'+
        '</div>'+
      '</div>'+
      '<div style="overflow-x:auto;border-radius:10px;border:1px solid var(--border)">'+
      '<table style="width:100%;border-collapse:collapse;font-size:.83rem">'+
      '<thead><tr style="background:var(--navy)">'+
        '<th style="padding:10px 12px;color:var(--gold-light);font-weight:600;text-align:center;width:44px">Hạng</th>'+
        '<th style="padding:10px 12px;color:var(--gold-light);font-weight:600;text-align:left">Học sinh</th>'+
        '<th style="padding:10px 12px;color:var(--gold-light);font-weight:600;text-align:center">Tự động</th>'+
        '<th style="padding:10px 12px;color:var(--gold-light);font-weight:600;text-align:center">Tự luận</th>'+
        '<th style="padding:10px 12px;color:var(--gold-light);font-weight:600;text-align:center">Tổng</th>'+
        '<th style="padding:10px 12px;color:var(--gold-light);font-weight:600;text-align:center">Chi tiết</th>'+
      '</tr></thead><tbody>'+
      ranked.map((s,i)=>{
        const r=s.result;
        const rank=r?i+1:"—";
        const icon=rank===1?"🥇":rank===2?"🥈":rank===3?"🥉":rank;
        const scoreTotal=r?(r.score_total??r.score_auto??null):null;
        const pct=scoreTotal!==null&&exam?.total_points?Math.round(scoreTotal/exam.total_points*100):null;
        const color=pct===null?"var(--ink-light)":pct>=80?"var(--green)":pct>=50?"var(--amber)":"var(--red)";
        const pendingEssay=examHasEssay&&r&&r.score_essay===null&&r.score_total===null;
        return '<tr style="border-bottom:1px solid var(--surface)" onmouseover="this.style.background=\'var(--gold-pale)\'" onmouseout="this.style.background=\'\'">'+
          '<td style="text-align:center;padding:10px 8px;font-size:1rem">'+icon+'</td>'+
          '<td style="padding:10px 14px;font-weight:600;color:var(--navy)">'+s.user.full_name+'</td>'+
          '<td style="text-align:center;padding:10px 8px">'+(r?(r.score_auto??'—'):'<span style="color:var(--ink-light)">Chưa làm</span>')+'</td>'+
          '<td style="text-align:center;padding:10px 8px">'+(r?(pendingEssay?'<span style="color:var(--amber);font-size:.75rem;font-weight:600">⏳ Chờ chấm</span>':(r.score_essay??'—')):'—')+'</td>'+
          '<td style="text-align:center;padding:10px 8px;font-weight:700;color:'+color+'">'+(scoreTotal!==null?scoreTotal+'<span style="font-size:.72rem;color:var(--ink-mid);font-weight:400">/'+exam?.total_points+'</span>':'—')+'</td>'+
          '<td style="text-align:center;padding:10px 8px">'+(r?'<button onclick="cvOpenStudentExamDetail(\''+r.id+'\',\''+s.user.full_name.replace(/'/g,"\\'")+'\',\''+examId+'\')" class="btn btn-outline btn-sm" style="font-size:.75rem;padding:4px 10px">Xem bài</button>':'—')+'</td>'+
          '</tr>';
      }).join("")+
      '</tbody></table></div>';
  };

  /* â”€â”€ Xem bÃ i + cháº¥m tá»± luáº­n (admin/teacher) â€” layout 15 pháº§n ngang â”€â”€ */
  window.cvOpenStudentExamDetail = async function(resultId, studentName, examId){
    const tc=document.getElementById("cvTabContent"); if(!tc) return;
    tc.innerHTML='<p style="color:var(--ink-light)">Đang tải bài làm...</p>';
    const sb=getSb();

    const [{data:result},{data:answers},{data:eqs},{data:exam}]=await Promise.all([
      sb.from("exam_results").select("*").eq("id",resultId).single(),
      sb.from("exam_answers").select("question_id,answer,is_correct,score_earned").eq("result_id",resultId),
      sb.from("exam_questions").select("*,question:question_bank(*)").eq("exam_id",examId).order("order_no"),
      sb.from("exams").select("title,total_points").eq("id",examId).single(),
    ]);

    const ansMap={};
    (answers||[]).forEach(a=>{ ansMap[a.question_id]=a; });

    const essayQs=(eqs||[]).filter(eq=>eq.question?.question_type==="essay");
    const hasEssay=essayQs.length>0;
    const scoreAuto=result?.score_auto??0;
    const scoreEssay=result?.score_essay??0;
    const scoreTotal=result?.score_total;

    /* Sort cÃ¢u Ä‘Ãºng thá»© tá»± */
    const sortedEqs=(eqs||[]).slice().sort((a,b)=>(a.order_no??0)-(b.order_no??0)).filter(eq=>eq.question);

    /* Header */
    tc.innerHTML=
      '<div style="display:flex;align-items:center;gap:10px;margin-bottom:16px;flex-wrap:wrap">'+
        '<button class="btn btn-outline btn-sm icon-btn" id="cvDetailBackBtn" type="button" title="Quay l&#7841;i" aria-label="Quay l&#7841;i">&larr;</button>'+
        '<div style="flex:1">'+
          '<div style="font-weight:700;font-size:.95rem;color:var(--navy)">'+studentName+'</div>'+
          '<div style="font-size:.75rem;color:var(--ink-mid)">'+exam?.title+' &nbsp;•&nbsp; Nộp: '+(result?.submitted_at?fmtDT(result.submitted_at):"—")+'</div>'+
        '</div>'+
        (hasEssay
          ?'<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">'+
            '<div style="text-align:right;font-size:.8rem;color:var(--ink-mid)">'+
              'Tự động: <b>'+scoreAuto+'</b><br>'+
              'Tự luận: <b id="cv_essayTotal">'+(scoreEssay||0)+'</b><br>'+
              '<b style="color:var(--navy)">Tổng: <span id="cv_grandTotal">'+(scoreTotal??"Chưa chấm")+'</span>/'+exam?.total_points+'</b>'+
            '</div>'+
            '<button class="btn btn-primary btn-sm" id="cvEssaySaveBtn">💾 Lưu điểm</button>'+
          '</div>'
          :'<div style="font-size:.9rem;font-weight:700;color:var(--navy)">Tổng: '+(scoreTotal??scoreAuto)+'/'+exam?.total_points+'</div>')+
      '</div>';

    /* Back button */
    document.getElementById('cvDetailBackBtn')?.addEventListener('click', ()=>{
      cvOpenExamResult(examId, '', _classId);
    });

    /* Save essay button */
    document.getElementById('cvEssaySaveBtn')?.addEventListener('click', ()=>{
      cvSaveEssayScores(resultId, scoreAuto, examId, studentName, exam?.total_points);
    });

    /* Cards dÃ¹ng helper chung â€” canGradeEssay = true cho admin/teacher */
    if (window.buildReviewCards) {
      tc.appendChild(window.buildReviewCards(sortedEqs, ansMap, hasEssay, {
        examResultId: resultId,
        reportSourceMode: "class_teacher_review",
      }));
    }

    window._cvEssayQIds      = essayQs.map(eq=>({qid:eq.question.id,pts:eq.points}));
    window._cvEssayScoreAuto = scoreAuto;
  };

  window.cvUpdateEssayTotal = function(){
    let sum=0;
    (window._cvEssayQIds||[]).forEach(({qid})=>{
      sum+=parseFloat(document.getElementById("cv_essay_"+qid)?.value||0);
    });
    const grand=(window._cvEssayScoreAuto||0)+sum;
    const dd=document.getElementById("cv_essayTotal"), gd=document.getElementById("cv_grandTotal");
    if(dd) dd.textContent=Math.round(sum*100)/100;
    if(gd) gd.textContent=Math.round(grand*100)/100;
  };

  window.cvSaveEssayScores = async function(resultId,scoreAuto,examId,studentName,totalPts){
    const sb=getSb(); let essaySum=0;
    const updates = [];
    for(const{qid,pts}of(window._cvEssayQIds||[])){
      const raw=document.getElementById("cv_essay_"+qid)?.value||0;
      const val=parseFloat(raw);
      if(!Number.isFinite(val) || val < 0){
        alert("Điểm tự luận phải là số không âm.");
        return;
      }
      if(Number.isFinite(pts) && val > pts){
        alert(`Điểm câu tự luận không được vượt quá ${pts}.`);
        return;
      }
      essaySum+=val;
      updates.push({qid,val});
    }
    const grand=Math.round((scoreAuto+essaySum)*100)/100;
    for(const item of updates){
      const { error } = await sb.from("exam_answers").update({score_earned:item.val}).eq("result_id",resultId).eq("question_id",item.qid);
      if(error){
        alert("Không thể lưu điểm tự luận: " + error.message);
        return;
      }
    }
    const { error: resultErr } = await sb.from("exam_results").update({score_essay:Math.round(essaySum*100)/100,score_total:grand}).eq("id",resultId);
    if(resultErr){
      alert("Không thể cập nhật tổng điểm: " + resultErr.message);
      return;
    }
    window.AppAdminTools?.recordAudit?.("essay_score_saved", {
      target_type: "exam_result",
      target_id: resultId,
      student_name: studentName,
      exam_id: examId,
      score_auto: scoreAuto,
      score_essay: Math.round(essaySum*100)/100,
      score_total: grand
    });
    if(window.LearningMessages){
      try{
        const [{ data: resultRow }, { data: examRow }] = await Promise.all([
          sb.from("exam_results").select("student_id").eq("id",resultId).maybeSingle(),
          sb.from("exams").select("title").eq("id",examId).maybeSingle()
        ]);
        if(resultRow?.student_id){
          const buildNotificationContent = window.LearningMessages.notificationContentAsync || window.LearningMessages.notificationContent;
          const content = await buildNotificationContent({
            title: "Điểm đề luyện tập",
            message: `${studentName} vừa có điểm đề luyện tập ${examRow?.title || ""}: ${grand}/${totalPts || 10}.`,
            targetUrl: `class.html?openClassId=${encodeURIComponent(_classId || "")}&tab=exams`,
            templateId: "exam_score_notice"
          });
          if (content) window.LearningMessages.sendToAllAudiences({
            studentId: resultRow.student_id,
            content,
            realSenderId: window._currentUserId || null,
          }).catch(console.warn);
        }
      }catch(error){
        console.warn("Mirror exam score to learning chat failed:", error);
      }
    }
    const toast=document.createElement("div");
    toast.textContent="✅ Đã lưu điểm "+studentName+": "+grand+"/"+totalPts;
    toast.style.cssText="position:fixed;bottom:24px;right:24px;background:var(--navy);color:var(--gold-light);"+
      "padding:10px 18px;border-radius:10px;font-size:.85rem;font-weight:600;z-index:9999;box-shadow:var(--shadow-lg)";
    document.body.appendChild(toast); setTimeout(()=>toast.remove(),2500);
  };

  /* â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
     THÃŠM / Sá»¬A BUá»”I Há»ŒC TRONG Lá»šP
  â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â• */
  window.cvUpdateSessionPracticeOptions = function(selectedType = "", selectedId = ""){
    const select = document.getElementById("cvSessionPracticeId");
    if(!select) return;
    const list = selectedType === "pdf"
      ? (_classSessionExamCatalog.pdf || [])
      : selectedType === "exam"
        ? (_classSessionExamCatalog.exam || [])
        : [];
    select.disabled = !selectedType;
    select.innerHTML = !selectedType
      ? '<option value="">Chưa gắn đề luyện tập</option>'
      : '<option value="">Chọn đề luyện tập</option>' + list.map(item => {
          const suffix = selectedType === "pdf" ? " (PDF)" : "";
          return '<option value="'+item.id+'" '+(selectedId===item.id?'selected':'')+'>'+esc(item.title)+suffix+'</option>';
        }).join("");
  };

  window.cvRenderClassSessionCalendar = function(monthValue, selectedDate = document.getElementById("cvSessionBaseDate")?.value || ""){
    const holder = document.getElementById("cvSessionCalendar");
    if(!holder) return;
    holder.innerHTML = buildClassSessionCalendarHtml(monthValue, selectedDate);
  };

  window.cvSelectClassSessionBaseDate = function(dateValue){
    const monthValue = String(dateValue || "").slice(0,7);
    window.cvRenderClassSessionCalendar(monthValue, dateValue);
    const choices = document.getElementById("cvSessionDateChoices");
    if(choices) choices.innerHTML = buildSelectedClassSessionDatesHtml(dateValue);
  };

  window.cvOpenAddClassSession = async function(sessionId = "", options = {}){
    if(!canManageClassSessions(_role)) return;
    const sb = getSb();
    const { error: probeError } = await sb.from("class_sessions").select("id").eq("class_id", _classId).limit(1);
    if(probeError && isMissingRelationError(probeError)){
      alert("Database của bạn chưa có bảng class_sessions. Hãy chạy SQL mới rồi reload lại trang.");
      return;
    }
    if(probeError){
      alert("Không thể mở form buổi học: " + probeError.message);
      return;
    }

    const [
      { data: sessions, error: sessionsError },
      { data: allExams, error: examsError },
      { data: allPdfExams, error: pdfExamsError }
    ] = await Promise.all([
      sb.from("class_sessions").select("id,lesson_id,session_order,session_date,exam_id,pdf_exam_id,starts_at,ends_at").eq("class_id", _classId).order("session_order", { ascending: true }),
      sb.from("exams").select("id,title,duration_minutes,total_points").order("created_at", { ascending: false }),
      sb.from("pdf_exams").select("id,title,duration_minutes,total_points,status").order("created_at", { ascending: false })
    ]);
    if(sessionsError || examsError || pdfExamsError){
      alert("Không thể tải dữ liệu buổi học: " + (sessionsError?.message || examsError?.message || pdfExamsError?.message));
      return;
    }

    _classSessionExamCatalog = {
      exam: allExams || [],
      pdf: (allPdfExams || []).filter(item => (item.status || "open") === "open")
    };

    const currentSession = (sessions || []).find(item => item.id === sessionId) || null;
    let lesson = null;
    if(currentSession?.lesson_id){
      const { data: lessonData, error: lessonError } = await sb.from("lessons").select("id,name,summary,lecture_video_url,solution_video_url,document_link").eq("id", currentSession.lesson_id).single();
      if(lessonError){
        alert("Không thể tải bài học của buổi này: " + lessonError.message);
        return;
      }
      lesson = lessonData;
    }

    const nextOrder = Math.max(0, ...(sessions || []).map(item => Number(item.session_order || 0))) + 1;
    const practiceType = currentSession?.pdf_exam_id ? "pdf" : currentSession?.exam_id ? "exam" : "";
    const practiceId = currentSession?.pdf_exam_id || currentSession?.exam_id || "";
    const groupSessions = currentSession
      ? (sessions || []).filter(item => item.lesson_id === currentSession.lesson_id && Number(item.session_order || 0) === Number(currentSession.session_order || 0))
      : [];
    const selectedDateList = groupSessions.map(item => String(item.session_date || "").slice(0,10)).filter(Boolean).sort();
    const preferredDate = !sessionId && /^\d{4}-\d{2}-\d{2}$/.test(options.preselectedDate || "")
      ? options.preselectedDate
      : "";
    const preferredDateHasSchedule = preferredDate && getSchedulesForDate(preferredDate).length > 0;
    const baseSessionDate = selectedDateList[0] || (preferredDateHasSchedule ? preferredDate : "");
    _classSessionAfterSave = options.afterSave === "attendance" ? "attendance" : "exams";
    _classSessionFocusDate = _classSessionAfterSave === "attendance" ? (preferredDate || todayStr()) : "";
    const calendarMonth = baseSessionDate
      ? baseSessionDate.slice(0,7)
      : _currentYear+"-"+String(_currentMonth+1).padStart(2,"0");
    const modal = document.createElement("div");
    modal.id = "cvClassSessionModal";
    modal.style.cssText = "position:fixed;inset:0;background:rgba(10,20,40,.5);backdrop-filter:blur(3px);display:flex;align-items:center;justify-content:center;z-index:320";
    modal.innerHTML =
      '<div style="background:var(--white);border-radius:16px;padding:20px;width:min(96vw,760px);max-height:86vh;overflow:auto;box-shadow:var(--shadow-lg);border-top:4px solid var(--gold)">'+
        '<div style="display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:16px">'+
          '<div><h3 style="margin:0;font-family:var(--font-display);font-size:1.05rem;color:var(--navy)">'+(sessionId ? 'Sửa buổi học' : 'Thêm buổi học mới')+'</h3><div style="font-size:.78rem;color:var(--ink-mid);margin-top:4px">Buổi học của lớp sẽ hiển thị giống phần Khóa học.</div></div>'+
          '<button onclick="document.getElementById(\'cvClassSessionModal\').remove()" style="background:var(--surface);border:none;border-radius:8px;width:32px;height:32px;cursor:pointer;font-size:14px;color:var(--ink-mid)">✕</button>'+
        '</div>'+
        '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:14px">'+
          '<div><label style="font-size:.75rem;font-weight:700;color:var(--ink-mid);text-transform:uppercase;letter-spacing:.04em;display:block;margin-bottom:6px">Số buổi</label><input id="cvSessionOrder" type="number" min="1" value="'+(currentSession?.session_order || nextOrder)+'" style="width:100%;padding:9px 12px;border:1.5px solid var(--border);border-radius:10px;font-family:var(--font-body);box-sizing:border-box"></div>'+
          '<div style="font-size:.78rem;color:var(--ink-mid);line-height:1.55;align-self:end">Chọn 1 ngày học trên lịch. Hệ thống sẽ tự nhận Buổi mấy và lấy các lịch còn lại cùng buổi trong tuần đó, kể cả khác tháng.</div>'+
        '</div>'+
        '<div style="margin-top:14px">'+
          '<label style="font-size:.75rem;font-weight:700;color:var(--ink-mid);text-transform:uppercase;letter-spacing:.04em;display:block;margin-bottom:6px">Ngày học</label>'+
          '<div id="cvSessionCalendar">'+buildClassSessionCalendarHtml(calendarMonth, baseSessionDate)+'</div>'+
          '<div id="cvSessionDateChoices" style="margin-top:10px">'+buildSelectedClassSessionDatesHtml(baseSessionDate)+'</div>'+
        '</div>'+
        '<div style="margin-top:14px"><label style="font-size:.75rem;font-weight:700;color:var(--ink-mid);text-transform:uppercase;letter-spacing:.04em;display:block;margin-bottom:6px">Tên bài học</label><input id="cvSessionLessonName" type="text" value="'+esc(lesson?.name || "")+'" placeholder="Ví dụ: Bài 5. Sự biến thiên của hàm số" style="width:100%;padding:9px 12px;border:1.5px solid var(--border);border-radius:10px;font-family:var(--font-body);box-sizing:border-box"></div>'+
        '<div style="margin-top:14px"><label style="font-size:.75rem;font-weight:700;color:var(--ink-mid);text-transform:uppercase;letter-spacing:.04em;display:block;margin-bottom:6px">Mô tả</label><textarea id="cvSessionSummary" rows="4" placeholder="Mô tả ngắn cho buổi học này" style="width:100%;padding:10px 12px;border:1.5px solid var(--border);border-radius:10px;font-family:var(--font-body);box-sizing:border-box;resize:vertical">'+esc(lesson?.summary || "")+'</textarea></div>'+
        '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:14px;margin-top:14px">'+
          '<div><label style="font-size:.75rem;font-weight:700;color:var(--ink-mid);text-transform:uppercase;letter-spacing:.04em;display:block;margin-bottom:6px">Video bài giảng</label><input id="cvSessionLectureVideo" type="url" value="'+esc(lesson?.lecture_video_url || "")+'" placeholder="https://..." style="width:100%;padding:9px 12px;border:1.5px solid var(--border);border-radius:10px;font-family:var(--font-body);box-sizing:border-box"></div>'+
          '<div><label style="font-size:.75rem;font-weight:700;color:var(--ink-mid);text-transform:uppercase;letter-spacing:.04em;display:block;margin-bottom:6px">Video chữa bài</label><input id="cvSessionSolutionVideo" type="url" value="'+esc(lesson?.solution_video_url || "")+'" placeholder="https://..." style="width:100%;padding:9px 12px;border:1.5px solid var(--border);border-radius:10px;font-family:var(--font-body);box-sizing:border-box"></div>'+
        '</div>'+
        '<div style="margin-top:14px"><label style="font-size:.75rem;font-weight:700;color:var(--ink-mid);text-transform:uppercase;letter-spacing:.04em;display:block;margin-bottom:6px">Link tài liệu tham khảo (Drive)</label><input id="cvSessionDocumentLink" type="url" value="'+esc(lesson?.document_link || "")+'" placeholder="https://drive.google.com/..." style="width:100%;padding:9px 12px;border:1.5px solid var(--border);border-radius:10px;font-family:var(--font-body);box-sizing:border-box"></div>'+
        '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:14px;margin-top:14px">'+
          '<div><label style="font-size:.75rem;font-weight:700;color:var(--ink-mid);text-transform:uppercase;letter-spacing:.04em;display:block;margin-bottom:6px">Loại đề luyện tập</label><select id="cvSessionPracticeType" onchange="cvUpdateSessionPracticeOptions(this.value)" style="width:100%;padding:9px 12px;border:1.5px solid var(--border);border-radius:10px;font-family:var(--font-body);box-sizing:border-box"><option value="">Chưa gắn đề luyện tập</option><option value="exam" '+(practiceType==="exam"?"selected":"")+'>Đề luyện tập online</option><option value="pdf" '+(practiceType==="pdf"?"selected":"")+'>Đề PDF</option></select></div>'+
          '<div><label style="font-size:.75rem;font-weight:700;color:var(--ink-mid);text-transform:uppercase;letter-spacing:.04em;display:block;margin-bottom:6px">Chọn đề luyện tập</label><select id="cvSessionPracticeId" style="width:100%;padding:9px 12px;border:1.5px solid var(--border);border-radius:10px;font-family:var(--font-body);box-sizing:border-box"></select></div>'+
        '</div>'+
        '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:14px;margin-top:14px">'+
          '<div><label style="font-size:.75rem;font-weight:700;color:var(--ink-mid);text-transform:uppercase;letter-spacing:.04em;display:block;margin-bottom:6px">Mở làm bài từ lúc</label><input id="cvSessionStartsAt" type="datetime-local" value="'+(currentSession?.starts_at ? currentSession.starts_at.slice(0,16) : "")+'" style="width:100%;padding:9px 12px;border:1.5px solid var(--border);border-radius:10px;font-family:var(--font-body);box-sizing:border-box"></div>'+
          '<div><label style="font-size:.75rem;font-weight:700;color:var(--ink-mid);text-transform:uppercase;letter-spacing:.04em;display:block;margin-bottom:6px">Khóa làm bài lúc</label><input id="cvSessionEndsAt" type="datetime-local" value="'+(currentSession?.ends_at ? currentSession.ends_at.slice(0,16) : "")+'" style="width:100%;padding:9px 12px;border:1.5px solid var(--border);border-radius:10px;font-family:var(--font-body);box-sizing:border-box"></div>'+
        '</div>'+
        '<div style="display:flex;justify-content:flex-end;gap:8px;margin-top:18px">'+
          '<button onclick="document.getElementById(\'cvClassSessionModal\').remove()" class="btn btn-outline">Hủy</button>'+
          '<button onclick="cvSaveClassSession(\''+sessionId+'\',\''+(currentSession?.lesson_id || "")+'\')" class="btn btn-primary">Lưu buổi học</button>'+
        '</div>'+
      '</div>';
    document.body.appendChild(modal);
    window.cvUpdateSessionPracticeOptions(practiceType, practiceId);
  };

  window.cvSaveClassSession = async function(sessionId = "", lessonId = ""){
    const sb = getSb();
    const lessonName = (document.getElementById("cvSessionLessonName")?.value || "").trim();
    const sessionOrder = Number(document.getElementById("cvSessionOrder")?.value || 0);
    const selectedDates = Array.from(document.querySelectorAll(".cvSessionDateChoice"))
      .map(input => input.value)
      .filter(Boolean)
      .sort();
    const sessionDate = selectedDates[0] || null;
    const practiceType = document.getElementById("cvSessionPracticeType")?.value || "";
    const practiceId = document.getElementById("cvSessionPracticeId")?.value || "";
    const startsAt = document.getElementById("cvSessionStartsAt")?.value || null;
    const endsAt = document.getElementById("cvSessionEndsAt")?.value || null;

    if(!lessonName){
      alert("Tên bài học không được để trống.");
      return;
    }
    if(!Number.isFinite(sessionOrder) || sessionOrder <= 0){
      alert("Số buổi phải lớn hơn 0.");
      return;
    }
    if(!selectedDates.length){
      alert("Bạn cần chọn ít nhất một ngày học khớp với lịch của lớp.");
      return;
    }
    if((startsAt && !endsAt) || (!startsAt && endsAt)){
      alert("Nếu đặt thời gian làm bài thì cần nhập cả bắt đầu và kết thúc.");
      return;
    }
    if(startsAt && endsAt && startsAt >= endsAt){
      alert("Thời gian kết thúc phải sau thời gian bắt đầu.");
      return;
    }
    if(practiceType && !practiceId){
      alert("Bạn đã chọn loại đề luyện tập nhưng chưa chọn đề cụ thể.");
      return;
    }

    const lessonPayload = {
      name: lessonName,
      summary: (document.getElementById("cvSessionSummary")?.value || "").trim(),
      lecture_video_url: (document.getElementById("cvSessionLectureVideo")?.value || "").trim() || null,
      solution_video_url: (document.getElementById("cvSessionSolutionVideo")?.value || "").trim() || null,
      document_link: (document.getElementById("cvSessionDocumentLink")?.value || "").trim() || null,
      created_by: window._currentUserId
    };
    if(lessonPayload.document_link && !/^https?:\/\/(drive|docs)\.google\.com\//i.test(lessonPayload.document_link)){
      alert("Link tài liệu phải là link Google Drive hoặc Google Docs.");
      return;
    }
    const sessionPayload = {
      class_id: _classId,
      session_order: sessionOrder,
      exam_id: practiceType === "exam" ? practiceId : null,
      pdf_exam_id: practiceType === "pdf" ? practiceId : null,
      starts_at: startsAt ? new Date(startsAt).toISOString() : null,
      ends_at: endsAt ? new Date(endsAt).toISOString() : null,
      created_by: window._currentUserId
    };

    if(sessionId){
      const { data: currentGroupSeed, error: currentGroupSeedError } = await sb
        .from("class_sessions")
        .select("lesson_id,session_order")
        .eq("id", sessionId)
        .single();
      if(currentGroupSeedError){
        alert("Không thể đọc buổi học hiện tại: " + currentGroupSeedError.message);
        return;
      }
      const groupLessonId = lessonId || currentGroupSeed?.lesson_id;
      const oldSessionOrder = Number(currentGroupSeed?.session_order || sessionOrder);
      const { error: lessonError } = await sb.from("lessons").update(lessonPayload).eq("id", groupLessonId);
      if(lessonError){
        alert("Không thể cập nhật bài học: " + lessonError.message);
        return;
      }
      const { data: oldSessions, error: oldSessionsError } = await sb
        .from("class_sessions")
        .select("id,session_date")
        .eq("class_id", _classId)
        .eq("lesson_id", groupLessonId)
        .eq("session_order", oldSessionOrder);
      if(oldSessionsError){
        alert("Không thể đọc các ngày học hiện tại: " + oldSessionsError.message);
        return;
      }
      const oldByDate = new Map((oldSessions || []).map(item => [String(item.session_date || "").slice(0,10), item]));
      const selectedDateSet = new Set(selectedDates);
      const removedIds = (oldSessions || [])
        .filter(item => !selectedDateSet.has(String(item.session_date || "").slice(0,10)))
        .map(item => item.id);
      if(removedIds.length){
        const { error: removeError } = await sb.from("class_sessions").delete().in("id", removedIds);
        if(removeError){
          alert("Không thể gỡ ngày học khỏi buổi này: " + removeError.message);
          return;
        }
      }
      for(const date of selectedDates){
        const existing = oldByDate.get(date);
        if(existing){
          const { error: sessionError } = await sb.from("class_sessions").update({ ...sessionPayload, session_date: date }).eq("id", existing.id);
          if(sessionError){
            alert("Không thể cập nhật ngày học " + date + ": " + sessionError.message);
            return;
          }
        } else {
          const { error: sessionError } = await sb.from("class_sessions").insert({ ...sessionPayload, lesson_id: groupLessonId, session_date: date });
          if(sessionError){
            alert("Không thể thêm ngày học " + date + ": " + sessionError.message);
            return;
          }
        }
      }
    } else {
      const { data: lessonRow, error: lessonError } = await sb.from("lessons").insert(lessonPayload).select("id").single();
      if(lessonError){
        alert("Không thể tạo bài học: " + lessonError.message);
        return;
      }
      const sessionRows = selectedDates.map(date => ({ ...sessionPayload, lesson_id: lessonRow.id, session_date: date }));
      const { error: sessionError } = await sb.from("class_sessions").insert(sessionRows);
      if(sessionError){
        await sb.from("lessons").delete().eq("id", lessonRow.id);
        alert("Không thể tạo buổi học: " + sessionError.message);
        return;
      }
    }

    if(window.NotificationHelper){
      const hasLecture = !!lessonPayload.lecture_video_url;
      const hasSolution = !!lessonPayload.solution_video_url;
      const hasDocument = !!lessonPayload.document_link;
      const hasPractice = !!practiceId;
      const summaryBits = [
        hasLecture ? "video bài giảng" : "",
        hasSolution ? "video chữa bài" : "",
        hasDocument ? "tài liệu tham khảo" : "",
        hasPractice ? "đề luyện tập" : ""
      ].filter(Boolean);
      const actionLabel = sessionId ? "cập nhật" : "thêm";
      const type = sessionId ? "class_session_updated" : "class_session_added";
      const extraText = summaryBits.length ? " Kèm " + summaryBits.join(", ") + "." : "";

      try {
        await window.NotificationHelper.notifyClassStudents(_classId, () => ({
          type,
          title: `${_className || "Lớp học"} có buổi học ${actionLabel}`,
          message: `Buổi ${sessionOrder}: ${lessonName}.${extraText}`,
          targetUrl: `class.html?openClassId=${encodeURIComponent(_classId)}&tab=exams&className=${encodeURIComponent(_className || "Lớp học")}`,
          meta: {
            class_id: _classId,
            class_name: _className || "",
            session_order: sessionOrder,
            session_date: sessionDate,
            lesson_name: lessonName
          }
        }));
      } catch (notifyError) {
        console.warn("Không gửi được thông báo buổi học lớp:", notifyError);
      }
    }

    document.getElementById("cvClassSessionModal")?.remove();
    const destination = _classSessionAfterSave;
    const focusDate = _classSessionFocusDate;
    _classSessionAfterSave = "exams";
    _classSessionFocusDate = "";
    await cvSwitchTab(destination);
    if(destination === "attendance" && focusDate){
      setTimeout(() => window.cvFocusAttendanceDate?.(focusDate), 120);
    }
  };

  window.cvDeleteClassSession = async function(sessionId){
    if(!confirm("Xóa buổi học này khỏi lớp?")) return;
    const sb = getSb();
    const { data: current, error: loadError } = await sb.from("class_sessions").select("id,lesson_id").eq("id", sessionId).single();
    if(loadError){
      alert("Không thể đọc dữ liệu buổi học: " + loadError.message);
      return;
    }
    const { error: deleteError } = await sb.from("class_sessions").delete().eq("id", sessionId);
    if(deleteError){
      alert("Không thể xóa buổi học: " + deleteError.message);
      return;
    }
    if(current?.lesson_id){
      await sb.from("lessons").delete().eq("id", current.lesson_id);
    }
    await cvSwitchTab("exams");
  };



  /* â”€â”€ Há»c sinh xem láº¡i bÃ i thi tá»« tab Äá» thi â€” layout 15 pháº§n ngang â”€â”€ */
  window.cvOpenStudentReview = async function(resultId, examId, examTitle) {
    const sb = getSb();
    const tc = document.getElementById("cvTabContent");
    if (!tc) return;
    tc.innerHTML = '<p style="color:var(--ink-light)">Đang tải bài làm...</p>';

    const [{ data: answers }, { data: eqs }, { data: result }, { data: exam }] = await Promise.all([
      sb.from("exam_answers").select("question_id,answer,is_correct,score_earned").eq("result_id", resultId),
      sb.from("exam_questions").select("*, question:question_bank(*)").eq("exam_id", examId).order("order_no"),
      sb.from("exam_results").select("score_auto,score_total,score_essay,submitted_at").eq("id", resultId).single(),
      sb.from("exams").select("title,total_points").eq("id", examId).single(),
    ]);

    const ansMap = {};
    (answers||[]).forEach(a => { ansMap[a.question_id] = a; });
    const score = result?.score_total ?? result?.score_auto ?? "?";
    const sortedEqs = (eqs||[]).slice().sort((a,b)=>(a.order_no??0)-(b.order_no??0)).filter(eq=>eq.question);

    if (window.ExamUIHelper?.renderStandardReview?.({
      mount: tc,
      title: exam?.title || examTitle || "Xem lại bài thi",
      subtitle: result?.submitted_at ? `Nộp lúc ${fmtDT(result.submitted_at)}` : "Kết quả bài làm",
      score,
      totalPoints: exam?.total_points || 0,
      backHandler: "cvSwitchTab.bind(null,'exams')",
      questions: sortedEqs,
      answers: ansMap,
      cardsOptions: {
        enableAiSolution: true,
        enableQuestionReport: true,
        examResultId: resultId,
        reportSourceMode: "class_review",
      },
    })) return;

    tc.innerHTML = '<p style="color:var(--red)">Không tải được giao diện xem lại bài.</p>';
  };

  /* ── 5. BÀI DẠY BỔ SUNG 1 LẦN (SUPPLEMENTARY SESSIONS) ── */
  window.cvOpenSupplementarySessionModal = async function() {
    if (!canManageClassSessions(_role)) return;
    const sb = getSb();

    let students = [];
    if (_cachedClass && _cachedClass.students && _cachedClass.students.length) {
      students = _cachedClass.students
        .filter(s => !s.left_at)
        .map(s => ({
          id: s.student_id || s.user?.id,
          full_name: s.user?.full_name || "Học sinh",
          phone: s.user?.phone || "",
        }))
        .filter(st => st.id);
    }

    if (!students.length) {
      const { data: csRows } = await sb
        .from("class_students")
        .select("student_id, left_at, user:users!fk_student(id, full_name, phone)")
        .eq("class_id", _classId)
        .is("left_at", null);

      students = (csRows || []).map(r => ({
        id: r.student_id || r.user?.id,
        full_name: r.user?.full_name || "Học sinh",
        phone: r.user?.phone || "",
      })).filter(st => st.id);
    }

    const [{ data: rooms }, { data: cls }] = await Promise.all([
      sb.from("rooms").select("id, room_name, location").order("room_name"),
      sb.from("classes").select("teacher_id, class_name").eq("id", _classId).single(),
    ]);

    if (!students.length) {
      alert("Lớp học này hiện chưa có học sinh nào.");
      return;
    }

    const roomOptions = (rooms || []).map(r => `<option value="${r.id}">${esc(r.room_name || r.name)}${r.location ? ` (${esc(r.location)})` : ""}</option>`).join("");
    const studentCheckboxes = students.map(st => {
      const initials = (st.full_name || "HS").split(" ").map(p => p[0]).join("").slice(-2).toUpperCase();
      return `
        <label class="cvSuppStudentLabel" data-search="${esc((st.full_name + " " + (st.phone || "")).toLowerCase())}" style="display:flex;align-items:center;gap:10px;padding:8px 12px;background:#fff;border:1px solid #e2e8f0;border-radius:10px;cursor:pointer;transition:all .15s ease;user-select:none">
          <input type="checkbox" class="cvSuppStudentCheck" value="${st.id}" onchange="cvUpdateSuppStudentCount();this.closest('.cvSuppStudentLabel').style.borderColor=this.checked?'#3b82f6':'#e2e8f0';this.closest('.cvSuppStudentLabel').style.background=this.checked?'#eff6ff':'#fff'" style="width:16px;height:16px;accent-color:#2563eb;cursor:pointer">
          <div style="width:30px;height:30px;border-radius:50%;background:linear-gradient(135deg, #e0e7ff, #c7d2fe);color:#3730a3;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:0.75rem;flex-shrink:0">
            ${esc(initials)}
          </div>
          <div style="flex:1;min-width:0">
            <div style="font-weight:600;font-size:0.84rem;color:var(--navy);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(st.full_name)}</div>
            <div style="font-size:0.72rem;color:var(--ink-mid)">${st.phone ? `📞 ${esc(st.phone)}` : "Chưa có SĐT"}</div>
          </div>
        </label>
      `;
    }).join("");

    const todayStr = new Date().toISOString().slice(0, 10);

    const modal = document.createElement("div");
    modal.id = "cvSuppSessionModal";
    modal.style.cssText = "position:fixed;inset:0;background:rgba(10,20,40,.5);backdrop-filter:blur(3px);display:flex;align-items:center;justify-content:center;z-index:9999;padding:16px";
    modal.innerHTML = `
      <div style="background:#fff;border-radius:18px;width:100%;max-width:560px;max-height:90vh;overflow-y:auto;box-shadow:0 20px 50px rgba(0,0,0,0.25);padding:22px">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:16px">
          <h3 style="margin:0;font-family:var(--font-display);font-size:1.1rem;color:var(--navy)">Thêm buổi dạy bổ sung (Lớp 1 lần)</h3>
          <button onclick="document.getElementById('cvSuppSessionModal').remove()" style="background:none;border:none;font-size:1.2rem;cursor:pointer">&times;</button>
        </div>

        <div style="display:grid;gap:14px">
          <div>
            <label style="font-size:.75rem;font-weight:700;color:var(--ink-mid);text-transform:uppercase;display:block;margin-bottom:4px">Tên / Chủ đề buổi học (Tên hiển thị lớp)</label>
            <input class="input" id="cvSuppTopic" placeholder="Ví dụ: Bổ sung Cân bằng phương trình Hóa 10" style="width:100%">
          </div>

          <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
            <div>
              <label style="font-size:.75rem;font-weight:700;color:var(--ink-mid);text-transform:uppercase;display:block;margin-bottom:4px">Ngày học</label>
              <input class="input" type="date" id="cvSuppDate" value="${todayStr}" style="width:100%">
            </div>
            <div>
              <label style="font-size:.75rem;font-weight:700;color:var(--ink-mid);text-transform:uppercase;display:block;margin-bottom:4px">Phòng học</label>
              <select class="select" id="cvSuppRoomId" style="width:100%">
                <option value="">-- Chọn phòng học --</option>
                ${roomOptions}
              </select>
            </div>
          </div>

          <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
            <div>
              <label style="font-size:.75rem;font-weight:700;color:var(--ink-mid);text-transform:uppercase;display:block;margin-bottom:4px">Giờ bắt đầu</label>
              <input class="input" type="time" id="cvSuppStartsAt" value="18:00" style="width:100%">
            </div>
            <div>
              <label style="font-size:.75rem;font-weight:700;color:var(--ink-mid);text-transform:uppercase;display:block;margin-bottom:4px">Giờ kết thúc</label>
              <input class="input" type="time" id="cvSuppEndsAt" value="19:30" style="width:100%">
            </div>
          </div>

          <div>
            <label style="font-size:.75rem;font-weight:700;color:var(--ink-mid);text-transform:uppercase;display:block;margin-bottom:4px">Đơn giá học phí / học sinh (VNĐ)</label>
            <input class="input" type="number" id="cvSuppFeePerStudent" value="100000" step="10000" style="width:100%" placeholder="100000">
          </div>

          <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:14px;padding:14px">
            <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px">
              <span style="font-size:.8rem;font-weight:700;color:var(--navy);display:flex;align-items:center;gap:6px">
                🎓 Học sinh phụ đạo
              </span>
              <span id="cvSuppSelectedBadge" style="font-size:0.75rem;font-weight:700;padding:3px 10px;border-radius:999px;background:#f1f5f9;color:#475569;border:1px solid #cbd5e1">
                Đã chọn: 0/${students.length}
              </span>
            </div>

            <div style="display:flex;gap:8px;margin-bottom:10px">
              <input class="input" id="cvSuppStudentSearch" placeholder="🔍 Tìm theo tên hoặc SĐT..." oninput="cvFilterSuppStudents()" style="flex:1;font-size:0.83rem;padding:6px 12px;background:#fff;border-radius:8px">
              <button type="button" onclick="cvToggleAllSuppStudents(true)" style="background:#eff6ff;color:#1d4ed8;border:1px solid #bfdbfe;padding:5px 10px;border-radius:8px;font-size:0.76rem;font-weight:700;cursor:pointer">☑ Tất cả</button>
              <button type="button" onclick="cvToggleAllSuppStudents(false)" style="background:#fff;color:#64748b;border:1px solid #cbd5e1;padding:5px 10px;border-radius:8px;font-size:0.76rem;font-weight:600;cursor:pointer">☐ Bỏ chọn</button>
            </div>

            <div style="display:grid;grid-template-columns:repeat(auto-fill, minmax(200px, 1fr));gap:8px;max-height:210px;overflow-y:auto;padding-right:2px">
              ${studentCheckboxes}
            </div>
          </div>
        </div>

        <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:20px">
          <button onclick="document.getElementById('cvSuppSessionModal').remove()" class="btn btn-outline">Hủy</button>
          <button onclick="cvSaveSupplementarySession('${cls?.teacher_id || ""}')" class="btn btn-primary">Lưu buổi dạy bổ sung</button>
        </div>
      </div>
    `;
    document.body.appendChild(modal);
  };

  window.cvFilterSuppStudents = function() {
    const q = (document.getElementById("cvSuppStudentSearch")?.value || "").toLowerCase().trim();
    const labels = document.querySelectorAll(".cvSuppStudentLabel");
    labels.forEach(lbl => {
      const searchData = lbl.dataset.search || "";
      if (!q || searchData.includes(q)) {
        lbl.style.display = "flex";
      } else {
        lbl.style.display = "none";
      }
    });
  };

  window.cvToggleAllSuppStudents = function(select = true) {
    const checkboxes = document.querySelectorAll(".cvSuppStudentCheck");
    checkboxes.forEach(cb => {
      const parentLabel = cb.closest(".cvSuppStudentLabel");
      if (!parentLabel || parentLabel.style.display !== "none") {
        cb.checked = select;
        parentLabel.style.borderColor = select ? '#3b82f6' : '#e2e8f0';
        parentLabel.style.background = select ? '#eff6ff' : '#fff';
      }
    });
    cvUpdateSuppStudentCount();
  };

  window.cvUpdateSuppStudentCount = function() {
    const total = document.querySelectorAll(".cvSuppStudentCheck").length;
    const selected = document.querySelectorAll(".cvSuppStudentCheck:checked").length;
    const badge = document.getElementById("cvSuppSelectedBadge");
    if (badge) {
      badge.textContent = `Đã chọn: ${selected}/${total}`;
      badge.style.background = selected > 0 ? '#eff6ff' : '#f1f5f9';
      badge.style.color = selected > 0 ? '#1d4ed8' : '#475569';
      badge.style.borderColor = selected > 0 ? '#bfdbfe' : '#cbd5e1';
    }
  };

  window.cvSaveSupplementarySession = async function(teacherId = "") {
    const sb = getSb();
    const topic = (document.getElementById("cvSuppTopic")?.value || "").trim();
    const sessionDate = document.getElementById("cvSuppDate")?.value || "";
    const startsAt = document.getElementById("cvSuppStartsAt")?.value || "";
    const endsAt = document.getElementById("cvSuppEndsAt")?.value || "";
    const roomId = document.getElementById("cvSuppRoomId")?.value || null;
    const feePerStudent = Number(document.getElementById("cvSuppFeePerStudent")?.value || 0);

    const selectedStudentIds = Array.from(document.querySelectorAll(".cvSuppStudentCheck:checked")).map(cb => cb.value);

    if (!topic) {
      alert("Vui lòng nhập tên/chủ đề buổi học bổ sung.");
      return;
    }
    if (!sessionDate || !startsAt || !endsAt) {
      alert("Vui lòng nhập ngày và giờ học.");
      return;
    }
    if (!selectedStudentIds.length) {
      alert("Vui lòng chọn ít nhất 1 học sinh tham gia.");
      return;
    }

    const { data: sessionRow, error: sessionErr } = await sb
      .from("supplementary_sessions")
      .insert({
        parent_class_id: _classId,
        teacher_id: teacherId || (window._currentUserId || null),
        topic,
        session_date: sessionDate,
        starts_at: startsAt,
        ends_at: endsAt,
        room_id: roomId,
        fee_per_student: feePerStudent,
        status: "scheduled",
      })
      .select("*")
      .single();

    if (sessionErr) {
      alert("Không thể lưu buổi dạy bổ sung: " + sessionErr.message);
      return;
    }

    const studentRows = selectedStudentIds.map(stId => ({
      session_id: sessionRow.id,
      student_id: stId,
      attendance_status: "present",
      tuition_fee: feePerStudent,
      tuition_charged: false,
    }));

    const { error: studentErr } = await sb.from("supplementary_session_students").insert(studentRows);
    if (studentErr) {
      alert("Đã tạo buổi học nhưng lỗi chọn học sinh: " + studentErr.message);
    }

    document.getElementById("cvSuppSessionModal")?.remove();
    alert("Đã lưu buổi dạy bổ sung thành công!");
    await cvSwitchTab(_activeTab);
  };

  window.cvOpenSupplementaryAttendanceModal = async function(sessionId) {
    const sb = getSb();
    const [{ data: session }, { data: suppStudents }, { data: allUsers }] = await Promise.all([
      sb.from("supplementary_sessions").select("*, parent_class:classes(class_name)").eq("id", sessionId).single(),
      sb.from("supplementary_session_students").select("*").eq("session_id", sessionId),
      sb.from("users").select("id, full_name, phone"),
    ]);

    if (!session) {
      alert("Không tìm thấy buổi học bổ sung.");
      return;
    }

    const userMap = Object.fromEntries((allUsers || []).map(u => [u.id, u]));
    const students = (suppStudents || []).map(st => ({
      ...st,
      student: userMap[st.student_id] || { full_name: "Học sinh" }
    }));

    const rowsHtml = (students || []).map(st => `
      <tr data-student-id="${st.student_id}">
        <td style="padding:10px;font-weight:600">${esc(st.student?.full_name)}</td>
        <td style="padding:10px">
          <select class="select cvSuppAttStatus" style="padding:4px 8px;font-size:0.85rem">
            <option value="present" ${st.attendance_status === "present" ? "selected" : ""}>Có mặt</option>
            <option value="absent" ${st.attendance_status === "absent" ? "selected" : ""}>Vắng mặt</option>
            <option value="late" ${st.attendance_status === "late" ? "selected" : ""}>Muộn</option>
          </select>
        </td>
        <td style="padding:10px;font-weight:700;color:var(--navy)">${Number(st.tuition_fee || session.fee_per_student).toLocaleString("vi-VN")}đ</td>
      </tr>
    `).join("");

    const modal = document.createElement("div");
    modal.id = "cvSuppAttModal";
    modal.style.cssText = "position:fixed;inset:0;background:rgba(10,20,40,.5);backdrop-filter:blur(3px);display:flex;align-items:center;justify-content:center;z-index:9999;padding:16px";
    modal.innerHTML = `
      <div style="background:#fff;border-radius:18px;width:100%;max-width:540px;box-shadow:0 20px 50px rgba(0,0,0,0.25);padding:22px">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px">
          <h3 style="margin:0;font-family:var(--font-display);font-size:1.1rem;color:var(--navy)">Điểm danh buổi bổ sung: ${esc(session.topic)}</h3>
          <button onclick="document.getElementById('cvSuppAttModal').remove()" style="background:none;border:none;font-size:1.2rem;cursor:pointer">&times;</button>
        </div>
        <div style="font-size:0.85rem;color:var(--ink-mid);margin-bottom:14px">
          Ngày: <strong>${esc(session.session_date)}</strong> (${esc(session.starts_at)} - ${esc(session.ends_at)}) • Lớp gốc: ${esc(session.parent_class?.class_name)}
        </div>

        <table style="width:100%;border-collapse:collapse;margin-bottom:16px">
          <thead>
            <tr style="background:#f1f5f9;text-align:left;font-size:0.8rem;text-transform:uppercase;color:var(--ink-mid)">
              <th style="padding:8px 10px">Học sinh</th>
              <th style="padding:8px 10px">Điểm danh</th>
              <th style="padding:8px 10px">Học phí</th>
            </tr>
          </thead>
          <tbody>
            ${rowsHtml}
          </tbody>
        </table>

        <div style="display:flex;justify-content:flex-end;gap:10px">
          <button onclick="document.getElementById('cvSuppAttModal').remove()" class="btn btn-outline">Hủy</button>
          <button onclick="cvCompleteSupplementarySession('${session.id}')" class="btn btn-primary">${session.status === 'completed' ? 'Cập nhật điểm danh' : 'Lưu & Hoàn thành buổi học'}</button>
        </div>
      </div>
    `;
    document.body.appendChild(modal);
  };

  window.cvCompleteSupplementarySession = async function(sessionId) {
    const sb = getSb();
    const rows = Array.from(document.querySelectorAll("#cvSuppAttModal tbody tr"));
    const attendancePayload = rows.map(tr => ({
      student_id: tr.dataset.studentId,
      attendance_status: tr.querySelector(".cvSuppAttStatus")?.value || "present",
    }));

    const { data: res, error } = await sb.rpc("complete_supplementary_session", {
      p_session_id: sessionId,
      p_attendance: attendancePayload,
    });

    if (error) {
      alert("Không thể hoàn thành buổi học bổ sung: " + error.message);
      return;
    }

    document.getElementById("cvSuppAttModal")?.remove();
    alert("Đã lưu điểm danh, tự động cộng học phí và hoàn tất buổi học bổ sung!");
    if (typeof _activeTab !== "undefined" && typeof cvSwitchTab === "function" && document.getElementById("classViewModal")) {
      await cvSwitchTab(_activeTab);
    }
    if (typeof loadMyClasses === "function") {
      loadMyClasses({ silent: true });
    }
  };

})();



