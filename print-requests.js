(() => {
  const client = window.sb;
  const form = document.querySelector('#request');
  const message = document.querySelector('#message');
  const jobs = document.querySelector('#jobs');
  const refresh = document.querySelector('#refresh');
  const files = client.storage.from('mindup-print-pdfs');
  const transit = client.storage.from('mindup-print-transit');
  const formats = {
    pdf: 'application/pdf',
    doc: 'application/msword',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  };
  const states = {
    draft: 'Chưa gửi', pending: 'Chờ duyệt', approved: 'Đã duyệt theo luồng in thủ công',
    queued: 'Đang chờ laptop', printing: 'Laptop đang xử lý', review: 'Cần kiểm tra máy in',
    submitted: 'Đã gửi lệnh in', cancelled: 'Đã hủy'
  };
  let user;
  let admin;

  function read(result) {
    if (result.error) throw result.error;
    return result.data;
  }

  async function advance(id, action) {
    if (action === 'queue_legacy') {
      read(await client.rpc('queue_legacy_print_request', { p_id: id }));
      return;
    }
    if (action === 'approve' || action === 'cancel_queued') {
      const rows = read(await client.rpc('manage_automatic_print', {
        p_id: id, p_action: action === 'approve' ? 'approve' : 'cancel'
      }));
      if (!rows.length) throw new Error('Yêu cầu đã đổi trạng thái. Hãy làm mới danh sách.');
      return;
    }
    read(await client.rpc('advance_print_request', { p_id: id, p_action: action }));
  }

  async function run(button, work) {
    button.disabled = true;
    message.textContent = '';
    try {
      await work();
    } catch (error) {
      const code = typeof error.code === 'string' && /^[a-z0-9_]{1,60}$/i.test(error.code) ? error.code : '';
      message.textContent = [error.message || 'Không thể thực hiện yêu cầu.', code && `Mã lỗi ${code}`]
        .filter(Boolean).join(' · ');
    } finally {
      button.disabled = false;
    }
  }

  function addButton(container, label, work) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.onclick = () => run(button, work);
    container.append(button);
  }

  async function preview(job) {
    const tab = window.open('about:blank', '_blank');
    if (!tab) throw new Error('Hãy cho phép mở tab mới để xem PDF.');
    tab.opener = null;
    try {
      const pdf = read(await files.download(job.id + '.pdf'));
      const url = URL.createObjectURL(new Blob([pdf], { type: 'application/pdf' }));
      tab.location.replace(url);
      const timer = setInterval(() => {
        if (!tab.closed) return;
        URL.revokeObjectURL(url);
        clearInterval(timer);
      }, 2000);
    } catch (error) {
      tab.close();
      throw error;
    }
  }

  async function load() {
    const rows = read(await client.from('print_requests').select('*')
      .neq('status', 'draft').order('created_at', { ascending: false }).limit(100));
    jobs.replaceChildren();
    if (!rows.length) jobs.textContent = 'Chưa có yêu cầu in.';
    for (const job of rows) {
      const card = document.createElement('article');
      const title = document.createElement('strong');
      title.textContent = job.filename;
      const details = document.createElement('p');
      details.textContent = [
        states[job.status], new Date(job.created_at).toLocaleString('vi-VN'),
        job.copies + ' bản', job.pages ? 'Trang ' + job.pages : 'Tất cả các trang',
        job.duplex ? 'Hai mặt' : 'Một mặt', job.note, job.print_detail
      ].filter(Boolean).join(' · ');
      if (job.status === 'queued' && Date.now() - Date.parse(job.created_at) >= 120000) {
        const delay = document.createElement('span');
        delay.textContent = 'Laptop chưa nhận lệnh sau hơn 2 phút. Kiểm tra laptop trung tâm và trình nhận lệnh in trước khi gửi lại.';
        details.append(document.createElement('br'), delay);
      }
      const actions = document.createElement('div');
      actions.className = 'actions';
      const change = async (action) => {
        await advance(job.id, action);
        await load();
      };
      if (!job.document_format && job.status !== 'cancelled') addButton(actions, 'Xem PDF', () => preview(job));
      if (job.status === 'pending') {
        addButton(actions, 'Hủy', () => change('cancel'));
      }
      if (admin && job.status === 'queued' && !job.document_format) {
        addButton(actions, 'Hủy lệnh đang chờ', () => change('cancel_queued'));
      }
      if (admin && job.status === 'approved' && job.approved_by === user.id) {
        const instructions = document.createElement('p');
        instructions.textContent = 'Mở PDF trên laptop trung tâm, chọn In và nhập các tùy chọn trên. Sau khi Windows nhận lệnh, bấm xác nhận bên dưới.';
        card.append(title, details, instructions, actions);
        addButton(actions, 'Gửi tới laptop để in', async () => {
          if (window.confirm('Chỉ gửi nếu tài liệu này chưa được in. Gửi lệnh tới laptop?')) {
            await change('queue_legacy');
          }
        });
        addButton(actions, 'Xác nhận đã gửi lệnh in', () => change('submitted'));
        addButton(actions, 'Hủy trước khi in', () => change('cancel'));
      } else {
        card.append(title, details, actions);
      }
      jobs.append(card);
    }
  }

  form.onsubmit = (event) => {
    event.preventDefault();
    void run(event.submitter, async () => {
      const fields = new FormData(form);
      const file = fields.get('document');
      const format = file.name.split('.').pop().toLowerCase();
      const signatures = { pdf: '255044462d', doc: 'd0cf11e0a1b11ae1', docx: '504b0304' };
      const header = Array.from(new Uint8Array(await file.slice(0, 8).arrayBuffer()),
        byte => byte.toString(16).padStart(2, '0')).join('');
      if (!Object.hasOwn(formats, format) || file.size > 20 * 1024 * 1024 ||
          !header.startsWith(signatures[format])) {
        throw new Error('Hãy chọn PDF, DOC hoặc DOCX hợp lệ, dung lượng tối đa 20 MB.');
      }
      const pages = fields.get('pages').trim();
      if (pages && !pages.split(',').every(part => {
        const match = part.trim().match(/^([1-9][0-9]*)(?: *- *([1-9][0-9]*))?$/);
        return match && (!match[2] || Number(match[2]) >= Number(match[1]));
      })) throw new Error('Nhập phạm vi trang theo mẫu 1-3, 5.');
      const job = read(await client.from('print_requests').insert({
        filename: file.name, copies: Number(fields.get('copies')), pages,
        duplex: fields.get('sides') === 'two', document_format: format, document_bytes: file.size
      }).select('id').single());
      try {
        read(await transit.upload(job.id + '.' + format, file, { contentType: formats[format] }));
        read(await client.rpc('submit_direct_print', { p_id: job.id }));
      } catch (error) {
        const current = await client.from('print_requests').select('status').eq('id', job.id).single();
        if (current.error) throw new Error('Chưa xác minh được kết quả gửi. Hãy làm mới danh sách trước khi gửi lại.');
        if (current.data.status === 'draft') {
          const cleanup = await transit.remove([job.id + '.' + format]);
          if (!cleanup.error) await advance(job.id, 'cancel').catch(() => {});
          throw error;
        }
      }
      form.reset();
      message.textContent = 'Đã gửi lệnh in tới hàng đợi laptop.';
      await load();
    });
  };

  refresh.onclick = () => run(refresh, load);
  void run(refresh, async () => {
    user = read(await client.auth.getUser()).user;
    if (!user) throw new Error('Hãy đăng nhập MindUp để sử dụng.');
    if (!read(await client.rpc('can_request_print'))) throw new Error('Mục này dành cho giáo viên và quản trị viên.');
    admin = read(await client.rpc('is_admin_actor'));
    await load();
    form.hidden = false;
    form.style.removeProperty('display');
  });
})();
