(() => {
  const labels = { tuition: 'Học phí', attendance_report: 'Điểm danh tháng', score: 'Báo điểm', evaluation: 'Đánh giá buổi học', absence: 'Báo vắng', receipt: 'Xác nhận thanh toán', campaign: 'Tin theo lịch', other: 'Tin khác' };
  const states = { pending: 'Chờ gửi', queued: 'Chờ gửi', processing: 'Đang gửi', sent: 'Đã gửi', failed: 'Gửi lỗi', uncertain: 'Chưa xác nhận', cancelled: 'Đã bỏ qua', not_queued: 'Chưa xếp hàng', not_found: 'Chờ tìm Zalo', not_friend: 'Chờ kết nối', invited: 'Đã mời kết bạn', greeted: 'Chờ gửi' };
  const actions = { pause: 'Tạm dừng', resume: 'Tiếp tục', skip: 'Bỏ qua', retry: 'Gửi lại' };
  const waiting = new Set(['pending', 'queued', 'not_found', 'not_friend', 'invited', 'greeted']);
  const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
  const date = value => value ? new Date(value).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' }) : '';
  const readableError=value=>String(value||'').replace(/\[(retryable:not-sent|deferred:sender)\]\s*/g,'');
  let sb, dialog, batch, categoryView, classView, batchOffset = 0, itemOffset = 0, revision = 0, busy = false;
  let rows = [], items = [], overview = [], timer, historyMode = false;
  let sender=null,senderClockOffset=0,countdownTimer,errorsOnly=false,scheduleDialog;

  function button(label, command, value = '') {
    return `<button type="button" data-command="${command}" data-value="${escape(value)}">${escape(label)}</button>`;
  }

  function pager(offset, limit, count) {
    return `<div class="zalo-dispatch-controls zalo-batch-pager">${offset ? button('Trang trước', 'page', -limit) : ''}${count === limit ? button('Trang sau', 'page', limit) : ''}</div>`;
  }

  function makeDialog() {
    dialog = document.createElement('dialog');
    dialog.className = 'zalo-dispatch-dialog zalo-batches';
    dialog.setAttribute('aria-labelledby', 'zaloBatchesTitle');
    dialog.innerHTML = `<header><h2 id="zaloBatchesTitle">Đợt gửi Zalo</h2>${button('Đóng', 'close')}</header>
      <div class="zalo-dispatch-controls">
        ${button('Tải lại', 'refresh')}${button('Kiểm tra hàng đợi ngay', 'wake')}
        <span data-global style="display:contents"></span>
      </div>
      <div class="zalo-batch-status" role="status"></div>
      <section data-sender hidden aria-label="Điều hành luồng gửi của tài khoản"></section>
      <div class="zalo-dispatch-table-wrap" data-content></div>`;
    dialog.addEventListener('click', onClick);
    dialog.addEventListener('close', () => { revision++; clearInterval(timer);clearInterval(countdownTimer); });
    document.body.appendChild(dialog);
  }

  const status = message => { dialog.querySelector('[role=status]').textContent = message; };
  function renderSender(){
    const host=dialog.querySelector('[data-sender]');host.hidden=!sender;if(!sender)return;
    const names={running:'Đang cho phép gửi',paused:'Đã tạm dừng thủ công',cooldown:'Đang nghỉ để phục hồi luồng gửi',scheduled:'Đã hẹn giờ tiếp tục',cancelled:'Đã hủy phần còn lại'};
    host.innerHTML=`<h3>Luồng gửi của tài khoản</h3><p><strong>${escape(names[sender.state]||sender.state)}</strong> · ${escape(sender.reason||'')}</p>
      ${sender.resume_at?`<p>Tự tiếp tục: ${escape(date(sender.resume_at))} · <span data-countdown></span></p>`:''}
      ${sender.waiting_retries?`<p>${sender.waiting_retries} tin chờ thử lần 2; sớm nhất ${escape(date(sender.next_retry_at))}.</p>`:''}
      <p>Thao tác dưới đây áp dụng cho toàn bộ hàng đợi. Tin đã gửi không được gửi lại; tin đang gửi có thể hoàn tất.</p>
      <div class="zalo-dispatch-controls">${button('Tiếp tục ngay','sender-resume')}${button('Tạm dừng','sender-pause')}${button('Hẹn tiếp tục','sender-schedule')}${button('Hủy phần còn lại','sender-cancel')}</div>`;
    updateCountdown();
  }
  function updateCountdown(){const host=dialog?.querySelector('[data-countdown]');if(!host||!sender?.resume_at)return;
    const seconds=Math.max(0,Math.ceil((Date.parse(sender.resume_at)-Date.now()-senderClockOffset)/1000));
    host.textContent=seconds?`${Math.floor(seconds/3600)} giờ ${Math.floor(seconds%3600/60)} phút ${seconds%60} giây`:'Đã đến giờ; đang kiểm tra lại trạng thái';
  }
  async function controlSender(action,resumeAt=null){
    if(!sender)throw Error('Chưa tải được trạng thái luồng gửi.');
    const {data,error}=await sb.rpc('control_zalo_sender',{p_action:action,p_revision:sender.revision,p_resume_at:resumeAt});
    if(error)throw error;sender=data;status('Đã cập nhật điều hành luồng gửi.');await load();
  }
  function openSchedule(){
    if(!scheduleDialog){scheduleDialog=document.createElement('dialog');scheduleDialog.className='zalo-dispatch-dialog';
      scheduleDialog.innerHTML='<form><h2>Hẹn tiếp tục gửi</h2><label>Thời gian tiếp tục (giờ Việt Nam)<input name="resumeAt" type="datetime-local" required style="display:block;width:100%;font:inherit;font-size:16px;margin:12px 0;padding:12px"></label><p data-schedule-error role="status"></p><button type="button" data-close-schedule>Đóng</button><button type="submit">Lưu giờ tiếp tục</button></form>';
      scheduleDialog.querySelector('[data-close-schedule]').onclick=()=>scheduleDialog.close();
      scheduleDialog.querySelector('form').onsubmit=async event=>{event.preventDefault();const submit=event.submitter;submit.disabled=true;
        try{await controlSender('schedule',new Date(scheduleDialog.querySelector('input').value+':00+07:00').toISOString());scheduleDialog.close();}
        catch(error){scheduleDialog.querySelector('[data-schedule-error]').textContent=error.message;}finally{submit.disabled=false;}};
      document.body.append(scheduleDialog);}
    scheduleDialog.querySelector('input').value=new Date(Date.now()+senderClockOffset+8*3600000).toISOString().slice(0,16);
    scheduleDialog.querySelector('[data-schedule-error]').textContent='';scheduleDialog.showModal();
  }

  function progress(row) {
    return `<strong>${row.sent}/${row.total} đã gửi</strong><br>${row.waiting} chờ · ${row.processing} đang gửi · ${row.errors} lỗi · ${row.uncertain || 0} chưa xác nhận · ${row.skipped} bỏ qua`;
  }

  function overviewList() {
    return `<table><thead><tr><th>Thông tin</th><th>Đợt gửi gần nhất</th><th>Tiến độ</th><th>Thao tác</th></tr></thead><tbody>${overview.map(row => {
      const summary = ['evaluation','absence'].includes(row.category)
        ? `Hôm qua: ${(row.classes || []).join(', ') || 'Chưa có lợt gửi'}`
        : row.category === 'receipt' ? `${row.total} tin từ 00:00 hôm qua đến nay`
        : row.category === 'other' ? `${row.total} tin trong 1 tháng gần nhất`
        : row.title ? `${row.title}${row.class_name && row.category === 'score' ? ` · ${row.class_name}` : ''} · ${date(row.latest)}` : 'Chưa có đợt gửi';
      return `<tr><td><strong>${escape(labels[row.category])}</strong></td><td>${escape(summary)}</td><td>${progress(row)}</td><td>${button('Xem đợt', 'category', row.category)}</td></tr>`;
    }).join('')}</tbody></table>`;
  }

  function batchList() {
    if (!rows.length) return button('← Tổng quan', 'home') + '<p>Không có đợt gửi phù hợp.</p>';
    return `${button('← Tổng quan', 'home')}<table><thead><tr><th>Đợt gửi</th><th>Phụ huynh</th><th>Tiến độ</th><th></th></tr></thead><tbody>${rows.map(row => `
      <tr><td><strong>${escape(row.title)}</strong><br>${escape(labels[row.category])} · ${escape(date(row.started))}</td>
      <td>${row.recipients}</td><td><strong>${row.sent}/${row.total} đã gửi</strong><br>${row.waiting} chờ · ${row.processing} đang gửi · ${row.errors} lỗi · ${row.skipped} bỏ qua${row.paused ? ` · ${row.paused} tạm dừng` : ''}</td>
      <td>${button('Xem đợt', 'open', row.batch_key)}</td></tr>`).join('')}</tbody></table>${pager(batchOffset,40,rows.length)}`;
  }

  function itemActions(item) {
    const out = [];
    if (waiting.has(item.status) || (['web', 'notice'].includes(item.queue) && ['failed', 'uncertain'].includes(item.status))) out.push(button('Bỏ qua', 'skip', item.id));
    if (item.queue === 'notice' && item.status === 'uncertain' && !item.paused && Number(item.completed_parts) === 0 &&
        item.error_message?.startsWith('Zalo returned no message id; verify delivery before retrying')) {
      out.push(button('Đã kiểm tra, gửi lại', 'replaceMissing', item.id));
    } else if (!item.awaiting_second_scan && (item.queue === 'evaluation_missing' || (item.status === 'failed' && (item.queue !== 'tuition' || item.completed_parts === 0)) || (item.queue === 'notice' && item.status === 'uncertain'))) out.push(button('Gửi lại', 'retry', item.id));
    if (item.queue === 'tuition' && item.status === 'sent' && item.completed_parts < item.total_parts && item.error_message) out.push(button('Gửi bù QR', 'repairQr', item.id));
    if (item.parent_id) out.push(button('Mở hội thoại', 'thread', item.parent_id));
    return out.join(' ');
  }

  function partStatus(item) {
    if (item.category === 'score' && item.total_parts != null) {
      return `<br>Tin chữ: ${item.completed_parts > 0 ? 'Đã xác nhận' : 'Chưa xác nhận'}${item.total_parts > 1 ? `<br>Ảnh: ${Math.max(0, item.completed_parts - 1)}/${item.total_parts - 1} đã xác nhận` : ''}`;
    }
    if (item.total_parts != null) return `<br>${item.completed_parts}/${item.total_parts} phần được xác nhận`;
    return item.category === 'score' && item.status === 'sent' ? '<br>Chưa có xác nhận từng phần' : '';
  }

  function batchDetails() {
    const title = batch ? items[0]?.title || rows.find(row => row.batch_key === batch)?.title : classView || labels[categoryView];
    const canPause = ['web','notice','tuition','campaign','session_evaluation','offline_test_score','session_score','exam_score','absence'].includes(batch?.split(':')[0]);
    const controls = `<div class="zalo-dispatch-controls">${button('← Tổng quan', 'home')} ${categoryView ? button('Các đợt cũ', 'back') : ''}
      ${!batch && categoryView === 'evaluation' ? (overview.find(row => row.category === categoryView)?.classes || []).map(name => button(name, 'class', name)).join('') + (classView ? button('Tất cả lớp', 'class') : '') : ''}
      ${canPause ? button('Tạm dừng đợt', 'pause') + button('Tiếp tục đợt', 'resume') : ''}
      ${batch ? button('Bỏ qua lượt đang chờ', 'skip') + button('Gửi lại lượt lỗi', 'retry') : ''}
      ${button(errorsOnly?'Xem tất cả':'Xem tin lỗi','filter-errors')}</div>`;
    return `<h3>${escape(title || 'Chi tiết đợt gửi')}</h3>${controls}${items.length ? `<table><thead><tr><th>Người nhận</th><th>Lần gửi thành công gần nhất</th><th>Trạng thái lần gửi mới nhất</th><th>Chi tiết</th><th>Thao tác</th></tr></thead><tbody>${items.map(item => `
      <tr><td><strong>${escape(item.parent_name || 'Chưa có tên Zalo')}</strong><br>${escape(item.student_name || '')}<br>${escape(item.class_name || item.title || '')}${item.lesson_day ? `<br>${escape(item.lesson_day.split('-').reverse().join('/'))}` : ''}</td>
      <td>${escape(date(item.last_success) || '—')}</td>
      <td>${escape(item.paused && (waiting.has(item.status) || item.awaiting_second_scan) ? 'Tạm dừng' : item.awaiting_second_scan ? 'Chờ thử lần 2' : item.retry_state==='requeued'&&['failed','uncertain'].includes(item.status)?'Đã kết thúc sau lần thử 2':states[item.status] || item.status)}
      ${partStatus(item)}<br>${escape(date(item.updated_at))}</td>
      <td>${item.error_message ? `<div class="zalo-batch-error">${escape(readableError(item.error_message))}</div>` : ''}${item.body ? `<details><summary>Xem nội dung</summary><div class="zalo-batch-body">${escape(item.body)}</div></details>` : ''}</td>
      <td>${itemActions(item)}</td></tr>`).join('')}</tbody></table>` : '<p>Không tìm thấy lượt gửi trong đợt này.</p>'}${pager(itemOffset,100,items.length)}`;
  }

  async function load() {
    const request = ++revision;
    const content = dialog.querySelector('[data-content]');
    const selectedBatch = batch;
    content.setAttribute('aria-busy', 'true');
    const selectedCategory = categoryView || null;
    const recipients = !!(selectedBatch || (categoryView && !historyMode));
    const query = recipients
      ? sb.rpc('list_zalo_recipient_status', { p_category: selectedCategory || null, p_batch: selectedBatch, p_offset: itemOffset, p_class: classView || null,p_state:errorsOnly?'errors':null })
      : historyMode ? sb.rpc('list_zalo_send_batches', { p_category: selectedCategory, p_offset: batchOffset })
      : sb.rpc('get_zalo_send_overview');
    const [result, dispatch, automatic,runtime] = await Promise.all([query,
      sb.rpc('get_mindup_zalo_dispatch_status'),
      sb.rpc('control_automatic_tuition', { p_action: 'status' }),
      sb.rpc('get_zalo_sender_runtime')
    ]);
    if (request !== revision || !dialog.open) return;
    content.removeAttribute('aria-busy');
    sender=runtime.data?.protocol===1?runtime.data:null;
    if(sender?.server_now)senderClockOffset=Date.parse(sender.server_now)-Date.now();renderSender();
    dialog.querySelector('[data-global]').innerHTML = [
      dispatch.data&&!sender ? button(dispatch.data.paused ? 'Tiếp tục hàng gửi chung' : 'Tạm dừng hàng gửi chung', 'global', dispatch.data.paused ? 'resume' : 'pause') : '',
      dispatch.data?.paused && dispatch.data.reason ? `<span>${escape(dispatch.data.reason)}</span>` : '',
      automatic.data ? button(automatic.data.paused ? 'Bật nhắc học phí tự động' : 'Dừng nhắc học phí tự động', 'automatic', automatic.data.paused ? 'resume' : 'pause') : ''
    ].join('');
    if (result.error) { content.textContent = 'Không tải được đợt gửi. ' + result.error.message; return; }
    if (recipients) { items = result.data || []; content.innerHTML = batchDetails(); }
    else if (historyMode) { rows = result.data || []; content.innerHTML = batchList(); }
    else {
      overview = result.data || [];
      content.innerHTML = overviewList();
    }
    content.querySelectorAll('table').forEach(table=>{
      const headers=Array.from(table.querySelectorAll('thead th'),th=>th.textContent);
      table.querySelectorAll('tbody tr').forEach(row=>Array.from(row.cells).forEach((cell,index)=>cell.dataset.label=headers[index]||'Thao tác'));
    });
  }

  async function onClick(event) {
    const target = event.target.closest('button[data-command]');
    if (!target || busy) return;
    const command = target.dataset.command;
    const value = target.dataset.value;
    if (command === 'close') return dialog.close();
    if (command === 'category') {
      categoryView = value;
      const row = overview.find(entry => entry.category === value);
      batch = ['evaluation','absence','receipt','other'].includes(value) ? null : row?.batch_key || null;
      classView = null;
      historyMode = false;
      itemOffset = 0;
      return load();
    }
    if (command === 'class') { classView = value || null; itemOffset = 0; return load(); }
    if (command === 'open') { batch = value; itemOffset = 0; return load(); }
    if (command === 'back') { batch = null; historyMode = true; batchOffset = 0; return load(); }
    if (command === 'home') { batch = categoryView = classView = null; historyMode = false; return load(); }
    if (command === 'refresh') return load();
    if(command==='sender-schedule')return openSchedule();
    if(command==='filter-errors'){errorsOnly=!errorsOnly;itemOffset=0;return load();}
    if(command==='sender-cancel'&&!confirm('Hủy toàn bộ phần chưa gửi trong hàng đợi của tài khoản, kể cả các tin chờ thử lại? Tin đã gửi và tin đang gửi được giữ nguyên.'))return;
    if (command === 'page') {
      if (batch || (categoryView && !historyMode)) itemOffset += Number(value);
      else batchOffset += Number(value);
      return load();
    }
    if (command === 'thread') { location.href = `messages.html?user=${encodeURIComponent(value)}`; return; }
    const item = value && items.find(row => row.id === value);
    const bulkRetry = command === 'retry' && !value;
    const ambiguous = command === 'retry' && item?.status === 'uncertain';
    if (ambiguous && !confirm('Bạn đã kiểm tra hội thoại Zalo và xác nhận phần này chưa được gửi?')) return;
    if (command === 'replaceMissing' && !confirm('Bạn đã kiểm tra hội thoại Zalo và xác nhận phụ huynh chưa nhận thông báo này? Hệ thống sẽ tính lại công nợ và xếp một lượt mới cho riêng phụ huynh này.')) return;
    if (command === 'repairQr' && !confirm('Bạn đã kiểm tra hội thoại và xác nhận phụ huynh chưa nhận ảnh QR?')) return;
    if (command === 'skip' && !confirm(value ? 'Bỏ qua lượt gửi này?' : 'Bỏ qua các lượt chưa gửi trong đợt?')) return;
    if (bulkRetry && !confirm('Gửi lại các lượt lỗi và chưa xác nhận trong đợt? Chỉ tiếp tục nếu bạn đã kiểm tra trên Zalo rằng các phần chưa xác nhận chưa đến người nhận.')) return;
    busy = true;
    target.disabled = true;
    try {
      if(command.startsWith('sender-')){
        await controlSender(command.slice(7));
      }else if (command === 'wake') {
        const response = await fetch('http://127.0.0.1:3456/api/check-work', { method: 'POST', signal: AbortSignal.timeout(8000) });
        const result = await response.json();
        if (!response.ok || !result.accepted) throw new Error(result.error || 'Bot chưa nhận tín hiệu.');
        status('Bot đã nhận tín hiệu kiểm tra.');
      } else if (command === 'replaceMissing') {
        const { error } = await sb.rpc('replace_unconfirmed_tuition_notice', { p_job: value });
        if (error) throw error;
        status('Đã xếp một lượt học phí mới.');
      } else if (command === 'repairQr') {
        const { data, error } = await sb.rpc('request_tuition_qr_repair', { p_job_id: value });
        if (error) throw error;
        status(data ? 'Đã xếp hàng gửi bù QR.' : 'QR đã gửi hoặc học phí đã thay đổi.');
      } else if (command === 'global' || command === 'automatic') {
        const { error } = await (command === 'global'
          ? sb.rpc('set_mindup_zalo_dispatch_paused', { p_paused: value === 'pause' })
          : sb.rpc('control_automatic_tuition', { p_action: value }));
        if (error) throw error;
        status('Đã cập nhật trạng thái.');
      } else {
        const { data, error } = await sb.rpc('control_zalo_send_batch', { p_batch: item?.batch_key || batch, p_action: command, p_job: value || null, p_checked: bulkRetry || !!ambiguous });
        if (error) throw error;
        status(data ? `${actions[command]}: đã cập nhật ${data} lượt.` : 'Không có lượt đủ điều kiện cho thao tác này.');
      }
      await load();
    } catch (error) { status(error.message || 'Không thực hiện được thao tác.'); }
    finally { busy = false; target.disabled = false; }
  }

  window.ZaloSendBatches = {
    async configure(client, profile) {
      if (!profile || ['parent', 'student'].includes(profile.role)) return;
      if (profile.role !== 'admin') {
        const { data, error } = await client.rpc('can_manage_zalo_send_batches');
        if (error || data !== true) return;
      }
      sb = client;
      document.getElementById('zaloBatchesEntry').hidden = false;
      const params = new URLSearchParams(location.search);
      if (params.get('zaloBatches') === '1') this.open(params.get('batch'), params.get('category'));
    },
    open(batchKey, category) {
      if (!sb) return;
      if (!dialog) makeDialog();
      batch = batchKey || null;
      categoryView = batch && category && labels[category] ? category : null;
      classView = null;
      historyMode = false;
      batchOffset = itemOffset = 0;
      errorsOnly=false;
      status('');
      if (!dialog.open) dialog.showModal();
      clearInterval(countdownTimer);countdownTimer=setInterval(updateCountdown,1000);
      clearInterval(timer);
      timer = setInterval(() => {
        if (dialog.open && !busy && !document.hidden && !dialog.querySelector('details[open]') && !dialog.querySelector('[data-content]').contains(document.activeElement)) load();
      }, 15000);
      load();
    }
  };
})();
