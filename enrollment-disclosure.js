(() => {
  const currency = new Intl.NumberFormat('vi-VN');
  const units = { per_session: 'buổi', per_month: 'tháng', per_course: 'khóa' };
  const weekdays = ['', 'Thứ 2', 'Thứ 3', 'Thứ 4', 'Thứ 5', 'Thứ 6', 'Thứ 7', 'Chủ nhật'];
  const teacherFields = [
    ['name','Họ và tên'], ['qualification','Trình độ chuyên môn'], ['specialty','Chuyên ngành đào tạo'],
    ['workplace','Đơn vị công tác'], ['note','Ghi chú công khai']
  ];
  function node(doc, tag, content, parent) {
    const element = doc.createElement(tag);
    if (content != null) element.textContent = content;
    if (parent) parent.append(element);
    return element;
  }
  function display(root, data) {
    const doc = root.ownerDocument;
    root.replaceChildren();
    function table(title, headings, rows) {
      node(doc,'h3',title,root);
      const scroll = node(doc,'div',null,root);
      scroll.className = 'disclosure-table';
      const grid = node(doc,'table',null,scroll);
      const header = node(doc,'tr',null,node(doc,'thead',null,grid));
      headings.forEach(title => { node(doc,'th',title,header).scope = 'col'; });
      const body = node(doc,'tbody',null,grid);
      for (const row of rows) {
        const tr = node(doc,'tr',null,body);
        row.forEach(cell => node(doc,'td',cell,tr));
      }
    }
    const heading = node(doc,'div',null,root);
    heading.className = 'disclosure-heading';
    node(doc,'p','CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM',heading).className = 'disclosure-national-title';
    node(doc,'p','Độc lập - Tự do - Hạnh phúc',heading).className = 'disclosure-motto';
    node(doc,'h2',`Công khai tuyển sinh dạy thêm năm ${data.year || '…'}`,heading);
    node(doc,'p',[data.facility,data.address,data.hotline].filter(Boolean).join(' · '),root);
    if (data.published_at) node(doc,'p','Công bố ngày '+new Date(data.published_at).toLocaleDateString('vi-VN',{timeZone:'Asia/Ho_Chi_Minh'})
      + (data.live ? ' · Lịch, mức thu và người dạy được đồng bộ từ MindUp.' : ''),root);
    table('Môn học và thời lượng', ['Lớp','Môn','Khối','Thời lượng theo tuần'],data.classes.map(c => [
      c.name,c.subject,c.grade,c.schedule.length ? `${c.schedule.reduce((sum,s)=>sum+Number(s.minutes||0),0)} phút` : ''
    ]));
    table('Thời khóa biểu', ['Lớp','Hình thức','Thứ, giờ và phòng','Người dạy'],data.classes.map(c => [
      c.name,c.format,c.schedule.map(s=>[weekdays[s.weekday],`${s.start}–${s.end}`,s.room].filter(Boolean).join(' ')).join(' · '),c.teachers.join(', ')
    ]));
    table('Danh sách người dạy thêm',['STT',...teacherFields.map(([,label])=>label)],data.teachers.map((t,i)=>[
      i+1,...teacherFields.map(([key])=>t[key])
    ]));
    table('Mức thu tiền học thêm',['Lớp','Đơn giá và đơn vị tính'],data.classes.map(c=>[
      c.name,c.fee == null || !units[c.unit] ? '' : `${currency.format(c.fee)} đ/${units[c.unit]}`
    ]));
    const source = node(doc,'a','Mẫu số 02 · Quyết định 61/2026/QĐ-UBND',node(doc,'p',null,root));
    source.href = 'https://vanban.hanoi.gov.vn/van-ban-quy-pham-phap-luat/ve-viec-quy-dinh-ve-day-them-hoc-them-tren-dia-ban-thanh-pho-ha-noi-250955';
  }
  function print(popup,data) {
    popup.opener = null;
    const doc = popup.document;
    doc.title = 'Mẫu số 02 - Công khai tuyển sinh MindUp';
    doc.documentElement.lang = 'vi';
    node(doc,'style','@page{size:A4;margin:16mm}body{font:12pt "Times New Roman",serif}table{width:100%;border-collapse:collapse}th,td{border:1px solid #444;padding:5px;text-align:left}tr{break-inside:avoid}.disclosure-heading{text-align:center;break-inside:avoid}.disclosure-national-title{font-weight:700;margin:0}.disclosure-motto{display:inline-block;font-weight:700;margin:6px 0 12px;padding-bottom:6px;border-bottom:1px solid currentColor}h3{break-after:avoid}thead{display:table-header-group}@media print{button{display:none}}',doc.head);
    const button = node(doc,'button','In Mẫu số 02',doc.body);
    button.onclick = () => popup.print();
    display(node(doc,'main',null,doc.body),data);
  }

  function initPublic() {
    const root = document.getElementById('publicEnrollmentDisclosure');
    if (!root) return;
    let previous;
    let busy = false;
    async function refresh() {
      if (busy || document.hidden) return;
      busy = true;
      try {
        const {data,error} = await window.sb.rpc('get_public_enrollment_disclosure');
        if (error) throw error;
        const content = JSON.stringify(data);
        if (content === previous) return;
        if (data) display(root,data);
        else root.replaceChildren();
        root.hidden = !data;
        previous = content;
      } catch (error) { console.warn('Không tải được thông tin tuyển sinh:',error.message); }
      finally { busy = false; }
    }
    void refresh();
    document.addEventListener('visibilitychange',refresh);
    window.addEventListener('focus',refresh);
    setInterval(refresh,60000);
  }

  async function rpc(name,args) {
    const {data,error} = await window.sb.rpc(name,args);
    if (error) throw error;
    return data;
  }

  function input(parent,label,value,onInput) {
    const wrap = node(document,'label',label,parent);
    const item = node(document,'input',null,wrap);
    item.maxLength = 220;
    item.value = value || '';
    item.oninput = () => onInput(item.value);
  }

  function editTeacher(id,name) {
    if (document.querySelector('#enrollmentTeacherDialog')) return;
    const dialog = node(document,'dialog',null,document.body);
    dialog.id = 'enrollmentTeacherDialog';
    dialog.className = 'enrollment-disclosure';
    node(document,'h2','Thông tin công khai của người dạy',dialog);
    node(document,'p',name,dialog);
    const status = node(document,'p','Đang tải…',dialog);
    status.setAttribute('role','status');
    const form = node(document,'form',null,dialog);
    form.onsubmit = event => event.preventDefault();
    const editor = node(document,'fieldset',null,form);
    editor.className = 'disclosure-fields';
    const actions = node(document,'div',null,dialog);
    actions.className = 'disclosure-actions';
    const save = node(document,'button','Lưu thông tin công khai',actions);
    save.type = 'button';
    save.disabled = true;
    const close = node(document,'button','Đóng',actions);
    close.type = 'button';
    close.onclick = () => dialog.close();
    dialog.addEventListener('close',()=>dialog.remove());
    dialog.showModal();
    void (async()=>{
      try {
        const state = await rpc('get_enrollment_disclosure_admin');
        const profile = {...state.draft.teachers?.[id]};
        for (const [key,label] of teacherFields) input(editor,label,profile[key],value=>{ profile[key]=value; });
        status.textContent = 'Thông tin đã lưu có thể xuất hiện trên các lớp đang công khai.';
        save.disabled = false;
        save.onclick = async()=>{
          save.disabled = editor.disabled = true;
          try {
            await rpc('save_enrollment_teacher_profile',{p_teacher:id,p_profile:profile,p_revision:state.revision});
            status.textContent = 'Đã lưu thông tin công khai.';
            close.focus();
          } catch (error) {
            status.textContent = error.message;
            save.disabled = editor.disabled = false;
          }
        };
      } catch (error) { status.textContent = error.message; }
    })();
  }

  function initAdmin() {
    const root = document.getElementById('enrollmentDisclosureAdmin');
    if (!root) return;
    const editor = root.querySelector('[data-disclosure-editor]');
    const status = root.querySelector('[role=status]');
    const preview = root.querySelector('[data-disclosure-preview]');
    const edit = root.querySelector('[data-disclosure-load]');
    let server;
    let draft;
    async function run(operation) {
      // Disable the editor during a request so the response cannot overwrite newer input.
      editor.disabled = true;
      edit.disabled = true;
      status.textContent = 'Đang xử lý…';
      try { status.textContent = (await operation()) || ''; }
      catch (error) {
        status.textContent = error.message || 'Thao tác không thành công.';
        status.scrollIntoView({block:'center',behavior:'instant'});
      }
      finally { editor.disabled = false; edit.disabled = false; }
    }
    function makePreview() {
      const teachers = new Map();
      const classes = server.classes.filter(c=>draft.classes[c.id]?.visible).map(c => ({
        ...c, format:draft.classes[c.id].format, teachers:c.teachers.map(t=>{
          const profile = draft.teachers[t.id] || {};
          teachers.set(t.id,profile);
          return profile.name || '…';
        })
      }));
      display(preview,{...draft,classes,teachers:[...teachers.values()]});
    }
    function render() {
      editor.replaceChildren();
      draft = {facility:'',address:'Số 25 phố Chùa Quỳnh, phường Bạch Mai, Hà Nội',hotline:'',
        year:new Intl.DateTimeFormat('en',{year:'numeric',timeZone:'Asia/Ho_Chi_Minh'}).format(new Date()),
        classes:{},teachers:{},...server.draft};
      const info = node(document,'div',null,editor);
      info.className = 'disclosure-fields';
      for (const [key,label] of [['facility','Tên cơ sở theo đăng ký'],['address','Địa chỉ'],['hotline','Điện thoại cơ sở'],['year','Năm tuyển sinh']]) {
        input(info,label,draft[key],value=>{ draft[key]=value; });
      }
      node(document,'h3','Lớp tuyển sinh',editor);
      for (const c of server.classes) {
        const config = draft.classes[c.id] ||= {visible:false,format:''};
        const group = node(document,'fieldset',null,editor);
        node(document,'legend',c.name,group);
        const label = node(document,'label',null,group);
        const check = node(document,'input',null,label);
        check.type = 'checkbox';
        check.checked = config.visible;
        check.onchange = () => { config.visible = check.checked; };
        label.append(' Hiện trên Trang chủ');
        input(group,'Hình thức dạy',config.format,value=>{ config.format=value; });
        if (!c.teachers.length) node(document,'p','Chưa phân công người dạy. Vào phần Lớp học để cập nhật trước khi công bố lớp này.',group);
      }
      node(document,'h3','Thông tin người dạy',editor);
      const people = new Map(server.classes.flatMap(c=>c.teachers.map(t=>[t.id,t.name])));
      for (const [id,name] of people) {
        const profile = draft.teachers[id] ||= {};
        const group = node(document,'fieldset',null,editor);
        node(document,'legend',name,group);
        const fields = node(document,'div',null,group);
        fields.className = 'disclosure-fields';
        for (const [key,label] of teacherFields) input(fields,label,profile[key],value=>{ profile[key]=value; });
      }
      const actions = node(document,'div',null,editor);
      actions.className = 'disclosure-actions';
      actions.before(status);
      function button(text, action) {
        const btn = node(document,'button',text,actions);
        btn.type = 'button';
        btn.className = 'btn btn-outline';
        btn.onclick = action;
        return btn;
      }
      async function save(publish) {
        const hotline = String(draft.hotline ?? '').trim().replace(/\./g,' ');
        if (publish) {
          const selected = server.classes.filter(c=>draft.classes[c.id]?.visible);
          if (!selected.length) throw new Error('Chọn ít nhất một lớp để công bố.');
          const missingTeachers = selected.filter(c=>!c.teachers.length);
          if (missingTeachers.length) {
            throw new Error('Chưa công bố. Các lớp chưa có người dạy: '+missingTeachers.map(c=>c.name).join('; ')+'. Cập nhật phân công trong Lớp học hoặc tắt các lớp này.');
          }
        }
        server = await rpc('save_enrollment_disclosure',{p_draft:{...draft,hotline},p_revision:server.revision,p_publish:publish});
        render();
        if (publish) display(preview,server.published);
        return publish ? 'Đã công bố trên Trang chủ.' : 'Đã lưu bản soạn.';
      }
      button('Lưu bản soạn',()=>run(()=>save(false)));
      button('Xem trước',makePreview);
      button('Công bố',()=>{
        if (confirm('Công bố các lớp đã chọn và thông tin người dạy trên Trang chủ?')) void run(()=>save(true));
      });
      button('In Mẫu số 02 đã công bố',async()=>{
        const popup = window.open('', '_blank');
        if (!popup) { status.textContent = 'Hãy cho phép mở cửa sổ in.'; return; }
        try {
          const data = await rpc('get_public_enrollment_disclosure');
          if (!data) throw new Error('Chưa có bản công bố để in.');
          print(popup,data);
        } catch(error) { popup.close(); status.textContent=error.message; }
      }).disabled = !server.published;
      editor.hidden = false;
    }
    edit.onclick = () => run(async()=>{
      server = await rpc('get_enrollment_disclosure_admin');
      render();
      preview.replaceChildren();
      return server.published ? 'Đang chỉnh sửa bản soạn.' : 'Chưa có bản công bố.';
    });
  }
  window.EnrollmentDisclosure = {editTeacher};
  initAdmin();
  initPublic();
})();
