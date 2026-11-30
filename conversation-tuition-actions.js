(function () {
  const labels={queued:'Đang chờ gửi',processing:'Đang gửi',sent:'Đã gửi nội dung',failed:'Gửi lỗi',cancelled:'Đã hủy',uncertain:'Chưa xác nhận'};
  const pending=new Set(['queued','processing','not_found','not_friend','invited','greeted']);
  function el(tag,text) {const n=document.createElement(tag);if(text!=null)n.textContent=text;return n;}
  function button(text,action) {const n=el('button',text);n.type='button';n.className='family-action';n.onclick=action;return n;}
  async function rpc(name,args) {
    let request=window.sb.rpc(name,args);
    if(request.abortSignal) request=request.abortSignal(AbortSignal.timeout(20000));
    const {data,error}=await request;if(error)throw error;return data;
  }
  async function history(student,parent,month) {
    const {data,error}=await window.sb.from('zalo_tuition_deliveries')
      .select('id,status,created_at,sent_at,qr_sent_at,error_message,qr_url,qr_only_requested')
      .eq('student_id',student).eq('parent_id',parent).eq('month',month+'-01').order('created_at',{ascending:false}).limit(10);
    if(error)throw error;
    const unified=await rpc('list_tuition_notification_rows',{p_month:month+'-01'});
    return [...(data||[]),...(unified||[]).filter(r=>r.student_id===student && r.parent_id===parent)].sort((a,b)=>String(b.created_at).localeCompare(String(a.created_at))).slice(0,10);
  }
  function when(value) {return new Date(value).toLocaleString('vi-VN',{timeZone:'Asia/Ho_Chi_Minh'});}
  function describe(row) {
    return (window.TuitionNotice.deliveryState(row)||labels[row.status] || row.status)+' · '+when(row.created_at)+
      (row.sent_at?' · '+(row.qr_sent_at?'Đã gửi QR':'Chưa xác nhận ảnh QR'):'')+
      (row.error_message?' · '+row.error_message:'');
  }
  async function mount(host,student,state) {
    const sequence=state.sequence, month=state.month;
    const alive=()=>host.isConnected && state.sequence===sequence;
    try {
      if(!await rpc('has_app_permission',{p_permission_key:'tuition.zalo_queue.manage'}) || !alive())return;
      const wrap=el('div');wrap.className='family-tuition-actions';host.append(wrap);
      const feedback=el('p');feedback.setAttribute('role','status');
      const send=button('Gửi thông báo học phí',()=>preview());
      const latest=el('p');latest.className='family-muted';
      wrap.append(send,latest,feedback);
      async function refresh() {
        const rows=await history(student.id,state.parent,month);
        if(!alive())return rows;
        latest.textContent=rows.length?'Lần thông báo gần nhất: '+describe(rows[0]):'Chưa có lịch sử gửi tháng '+month;
        return rows;
      }
      const reload=button('Cập nhật trạng thái gửi',async()=>{
        reload.disabled=true;try{await refresh();feedback.textContent='';}catch(e){feedback.textContent=e.message;}finally{reload.disabled=false;}
      });wrap.append(reload);
      try {await refresh();} catch(e) {latest.textContent='Chưa tải được lịch sử: '+e.message;}
      async function preview() {
        send.disabled=true;feedback.textContent='Đang kiểm tra công nợ và lịch sử gửi…';
        try {
          const fresh=await rpc('get_mindup_family_info',{p_parent:state.parent,p_month:month+'-01'});
          if(!alive())return;
          if(!fresh.parent?.linked)throw new Error('Cần liên kết Zalo của phụ huynh trước khi gửi.');
          const current=fresh.students.find(s=>s.id===student.id);
          if(!current)throw new Error('Không có quyền xem công nợ.');
          const rows=await refresh();if(!alive())return;
          const canonical=await rpc('preview_tuition_notification',{p_parent:state.parent,p_month:month+'-01',p_students:[student.id]});
          if(!canonical)throw Error('Đã thanh toán đủ hoặc chưa có công nợ được lưu đến tháng '+month+'.');
          const context=canonical.billing_context;
          const canonicalRows=window.TuitionCalculation.buildRowsForMonth({...context,ym:month,billingMode:'scheduled',payments:Object.fromEntries((context.payments||[]).map(p=>[p.student_id,p]))},{discountRules:context.discountRules||[]});
          const notice=window.TuitionNotice.build({...canonical,rows:canonicalRows});
          const content=notice.text;
          const qr=notice.students[0].qrUrl;
          const payload={request_key:crypto.randomUUID()};
          const dialog=el('dialog');dialog.className='family-qr-dialog';
          const header=el('header');header.append(el('strong',current.name+' · '+month),button('Đóng',()=>dialog.close()));dialog.append(header);
          const text=el('p',content);text.style.whiteSpace='pre-wrap';dialog.append(text);
          for(const child of notice.students){dialog.append(el('p',child.name+' · Tổng cần thanh toán: '+new Intl.NumberFormat('vi-VN').format(child.remaining)+'đ'));for(const d of child.debts)dialog.append(el('p','Tháng '+Number(d.month.slice(5,7))+'/'+d.month.slice(0,4)+' · Cần thanh toán: '+new Intl.NumberFormat('vi-VN').format(d.remaining)+'đ'));}
          const image=el('img');image.src=qr;image.alt='QR thanh toán tổng các tháng';dialog.append(image);
          dialog.append(el('p','Đây là QR xem trước. Bot sẽ gửi riêng ảnh điểm danh và học phí của từng tháng cần thanh toán, sau đó gửi QR tổng ở cuối; bảng dài sẽ được chia trang.'));
          image.onerror=()=>{image.hidden=true;dialog.append(el('p','Không tải được ảnh xem trước. Bot vẫn sẽ thử lấy QR khi gửi.'));};
          const status=el('p');status.setAttribute('role','status');dialog.append(status);
          const active=rows.some(r=>pending.has(r.status)||r.auto_retry_pending);
          if(rows.length)dialog.append(el('p','Đã có lịch sử gửi tháng này. '+describe(rows[0])));
          const acknowledge=el('input');acknowledge.type='checkbox';
          if(rows.length && !active) {const label=el('label',' Tôi đã kiểm tra lịch sử và muốn gửi thêm một thông báo.');label.prepend(acknowledge);dialog.append(label);}
          let busy=false,done=false;
          const confirm=button('Xác nhận gửi thông báo',async()=>{
            if(busy || done || !alive())return;
            if(rows.length && !acknowledge.checked){status.textContent='Vui lòng kiểm tra và xác nhận trước khi gửi lại.';return;}
            busy=true;confirm.disabled=true;
            try {
              // Reusing the request key on network retries prevents duplicate jobs.
              const result=await rpc('queue_tuition_notification',{p_parent:state.parent,p_month:month+'-01',p_students:[student.id],p_request:payload.request_key,p_source:'conversation'});
              done=true;status.textContent=Number(result?.queued)>0?'Đã xếp hàng. Bot sẽ gửi nội dung, ảnh điểm danh từng tháng rồi ảnh QR riêng ở cuối; chưa phải xác nhận đã gửi.':'Đã có lượt đang xử lý hoặc đã thanh toán đủ; không tạo thêm.';
              await refresh();
            }catch(e){status.textContent='Chưa xác nhận xếp hàng: '+e.message;}
            finally{busy=false;confirm.disabled=done;}
          });confirm.disabled=active;if(active)status.textContent='Có lượt đang chờ hoặc đang gửi. Không xếp thêm thông báo trùng.';dialog.append(confirm);
          const repair=rows.find(r=>r.status==='sent' && r.sent_at && !r.qr_sent_at && r.qr_url);
          if(repair)dialog.append(button('Gửi bù riêng ảnh QR',async event=>{
            if(!alive())return;
            if(!window.confirm('Chỉ gửi bù ảnh QR của lượt cũ. Bạn đã kiểm tra phụ huynh chưa nhận ảnh để tránh gửi trùng?'))return;
            const btn=event.currentTarget;btn.disabled=true;
            try{const ok=await rpc('request_tuition_qr_repair',{p_job_id:repair.id});status.textContent=ok?'Đã yêu cầu gửi bù QR, không gửi lại nội dung.':'Công nợ hoặc trạng thái đã thay đổi. Hãy tải lại hồ sơ.';await refresh();}
            catch(e){status.textContent=e.message;btn.disabled=false;}
          }));
          dialog.append(button('Cập nhật kết quả',async()=>{
            try{const list=await refresh();status.textContent=list.length?describe(list[0]):'Chưa có lịch sử gửi.';}catch(e){status.textContent=e.message;}
          }));
          dialog.addEventListener('close',()=>dialog.remove(),{once:true});document.body.append(dialog);dialog.showModal();feedback.textContent='';
        }catch(e){if(alive())feedback.textContent=e.message;}
        finally{send.disabled=false;}
      }
    }catch(e){if(alive())host.append(el('p','Chưa kiểm tra được quyền gửi học phí: '+e.message));}
  }
  window.ConversationTuitionActions={mount};
})();
