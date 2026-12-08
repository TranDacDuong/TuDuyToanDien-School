(() => {
  const source = document.getElementById('operationalSource');
  const status = document.getElementById('operationalStatus');
  const list = document.getElementById('operationalList');
  const previous = document.getElementById('operationalPrev');
  const next = document.getElementById('operationalNext');
  const labels = { command: 'Lệnh học phí Zalo', zalo: 'Lượt gửi Zalo', print: 'Máy in' };
  const pageSize = 50;
  let offset = 0;
  let request = 0;

  function describe(detail) {
    if (detail?.startsWith('Zalo returned no message id')) {
      return 'Zalo không trả mã xác nhận. Kiểm tra hội thoại trước khi quyết định gửi lại.';
    }
    return detail || 'Chưa ghi nhận nguyên nhân.';
  }

  async function load() {
    const current = ++request;
    previous.disabled = next.disabled = true;
    list.replaceChildren();
    status.textContent = 'Đang tải lỗi…';
    try {
      const { data, error } = await window.sb.rpc('list_system_operational_errors', {
        p_source: source.value || null, p_offset: offset
      });
      if (current !== request) return;
      if (error) throw error;
      status.textContent = data.length ? `Trang ${offset / pageSize + 1} · ${data.length} mục` : 'Không có lỗi trên trang này.';
      for (const entry of data) {
        const item = document.createElement('li');
        const title = document.createElement('strong');
        const detail = document.createElement('p');
        item.style.marginBottom = '12px';
        title.textContent = [labels[entry.source], entry.subject,
          new Date(entry.occurred_at).toLocaleString('vi-VN')].filter(Boolean).join(' · ');
        detail.textContent = describe(entry.detail);
        item.append(title, detail);
        list.append(item);
      }
      next.disabled = data.length < pageSize;
    } catch (error) {
      if (current === request) status.textContent = `Không tải được danh sách lỗi: ${error.message || 'Kiểm tra kết nối.'}`;
    } finally {
      if (current === request) previous.disabled = offset === 0;
    }
  }

  source.onchange = () => { offset = 0; void load(); };
  document.getElementById('operationalReload').onclick = () => { offset = 0; void load(); };
  previous.onclick = () => { offset = Math.max(0, offset - pageSize); void load(); };
  next.onclick = () => { offset += pageSize; void load(); };
  window.SystemOperationalErrors = { load };
})();
