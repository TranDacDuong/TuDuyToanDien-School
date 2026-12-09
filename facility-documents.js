(() => {
  const host = document.getElementById('facilityDocumentsApp');
  const bucketName = 'facility-documents';
  host.innerHTML = `
    <h2>Hồ sơ cơ sở</h2>
    <div class="facility-actions">
      <button type="button" data-action="new" class="btn btn-outline">Hồ sơ mới</button>
      <button type="button" data-action="reload" class="btn btn-outline">Tải lại</button>
    </div>
    <label>Hồ sơ đã lưu<select data-field="saved"><option value="">Chọn hồ sơ</option></select></label>
    <label>Mẫu điền sẵn<select data-field="template"><option value="">Chọn mẫu</option></select></label>
    <form>
      <label>Tên hồ sơ<input data-field="title" maxlength="160" required></label>
      <label>Nội dung<textarea data-field="body" maxlength="60000" rows="16"></textarea></label>
      <div class="facility-actions">
        <button class="btn btn-primary" type="submit">Lưu hồ sơ</button>
        <button class="btn btn-outline" type="button" data-action="print">Xem và in A4</button>
      </div>
    </form>
    <h3>Tệp đính kèm</h3>
    <div class="facility-actions">
      <input aria-label="Chọn tệp đính kèm" type="file" multiple accept=".pdf,.jpg,.jpeg,.png,.docx">
      <button type="button" class="btn btn-outline" data-action="upload">Tải lên</button>
    </div>
    <ul data-field="files"></ul>
    <p role="status"></p>`;
  const field = name => host.querySelector(`[data-field="${name}"]`);
  const action = name => host.querySelector(`[data-action="${name}"]`);
  const status = host.querySelector('[role=status]');
  const input = host.querySelector('input[type=file]');
  const form = host.querySelector('form');
  const table = () => window.sb.from('facility_documents');
  const bucket = () => window.sb.storage.from(bucketName);
  const columns = 'id,title,body,updated_at';
  let records = [];
  let current = null;
  let dirty = false;
  let busy = false;

  function option(select, value, label) {
    select.add(new Option(label, value));
  }

  facilityDocumentTemplates.forEach((item, index) => option(field('template'), String(index), item.title));

  async function work(operation) {
    if (busy) return;
    busy = true;
    for (const element of host.querySelectorAll('button,input,textarea,select')) element.disabled = true;
    status.textContent = 'Đang xử lý…';
    try {
      status.textContent = (await operation()) || '';
    } catch (error) {
      status.textContent = error.message || 'Không thể hoàn tất thao tác.';
    } finally {
      for (const element of host.querySelectorAll('button,input,textarea,select')) element.disabled = false;
      busy = false;
    }
  }

  function choose(record, template) {
    current = record || null;
    field('title').value = record?.title || template?.title || '';
    field('body').value = record?.body || template?.body || '';
    field('saved').value = record?.id || '';
    if (!template) field('template').value = '';
    input.value = '';
    dirty = Boolean(template);
    field('files').replaceChildren();
  }

  async function listRecords() {
    const {data,error} = await table().select('id,title,updated_at').order('updated_at', {ascending:false});
    if (error) throw error;
    records = data;
    const select = field('saved');
    select.replaceChildren(new Option('Chọn hồ sơ', ''));
    for (const row of records) option(select, row.id, row.title);
    select.value = current?.id || '';
  }

  async function listFiles() {
    field('files').replaceChildren();
    if (!current) return;
    const {data,error} = await bucket().list(current.id, {limit:100, sortBy:{column:'name',order:'asc'}});
    if (error) throw error;
    for (const file of data) {
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn btn-outline';
      button.textContent = file.name.slice(file.name.indexOf('_') + 1);
      button.onclick = () => work(async () => {
        const {data,error} = await bucket().download(`${current.id}/${file.name}`);
        if (error) throw error;
        const url = URL.createObjectURL(data);
        const link = document.createElement('a');
        link.href = url;
        link.download = button.textContent;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
        return 'Đã tải tệp.';
      });
      item.append(button);
      field('files').append(item);
    }
  }

  function discard() {
    return !dirty || confirm('Bỏ các thay đổi chưa lưu?');
  }

  field('saved').onchange = () => {
    const id = field('saved').value;
    field('saved').value = current?.id || '';
    if (!discard()) return;
    void work(async () => {
      if (!id) { choose(null); return; }
      const {data,error} = await table().select(columns).eq('id', id).single();
      if (error) throw error;
      choose(data);
      await listFiles();
      return 'Cập nhật lần cuối ' + new Date(data.updated_at).toLocaleString('vi-VN');
    });
  };
  field('template').onchange = () => {
    const index = field('template').value;
    if (!index) return;
    if (discard()) choose(null, facilityDocumentTemplates[Number(index)]);
    else field('template').value = '';
  };
  action('new').onclick = () => { if (discard()) choose(null); };
  action('reload').onclick = () => work(async () => {
    await listRecords();
    if (!current || dirty) return 'Đã tải lại danh sách hồ sơ.';
    const {data,error} = await table().select(columns).eq('id', current.id).single();
    if (error) throw error;
    choose(data);
    await listFiles();
    return 'Đã cập nhật hồ sơ.';
  });
  form.oninput = () => { dirty = true; };
  form.onsubmit = event => {
    event.preventDefault();
    void work(async () => {
      const title = field('title').value.trim();
      if (!title) throw new Error('Hãy nhập tên hồ sơ.');
      const dataToSave = {title, body:field('body').value};
      const query = current
        ? table().update({...dataToSave, updated_at:new Date().toISOString()})
          .eq('id',current.id).eq('updated_at',current.updated_at)
        : table().insert(dataToSave);
      const {data,error} = await query.select(columns).maybeSingle();
      if (error) throw error;
      if (!data) throw new Error('Hồ sơ đã được cập nhật ở thiết bị khác. Sao chép phần đang sửa trước khi tải bản mới.');
      current = data;
      dirty = false;
      await listRecords();
      await listFiles();
      return 'Đã lưu hồ sơ.';
    });
  };

  action('upload').onclick = () => work(async () => {
    if (!current) throw new Error('Hãy lưu hồ sơ trước khi đính kèm tệp.');
    const files = [...input.files];
    if (!files.length) throw new Error('Hãy chọn tệp.');
    let uploaded = 0;
    for (const file of files) {
      const safeName = file.name.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .replace(/đ/gi,'d').replace(/[^a-zA-Z0-9._ -]/g, '_').slice(0,130);
      const {error} = await bucket().upload(`${current.id}/${crypto.randomUUID()}_${safeName}`,file);
      if (error) {
        await listFiles();
        throw new Error(`Đã tải ${uploaded}/${files.length} tệp. ${file.name}: ${error.message}`);
      }
      uploaded++;
    }
    input.value = '';
    await listFiles();
    return `Đã tải lên ${uploaded} tệp.`;
  });

  action('print').onclick = () => {
    if (!field('title').value.trim()) { status.textContent = 'Hãy chọn mẫu hoặc nhập tên hồ sơ.'; return; }
    const preview = window.open('', '_blank');
    if (!preview) { status.textContent = 'Cho phép mở cửa sổ in rồi thử lại.'; return; }
    preview.opener = null;
    const doc = preview.document;
    doc.title = field('title').value;
    doc.documentElement.lang = 'vi';
    const style = doc.createElement('style');
    style.textContent = '@page{size:A4;margin:18mm}body{font:13pt "Times New Roman",serif;line-height:1.4;max-width:174mm;margin:20px auto;overflow-wrap:anywhere}header{text-align:center;font-weight:bold;margin-bottom:18px}p{margin:0 0 5px;white-space:pre-wrap}table{width:100%;border-collapse:collapse;margin:6px 0 12px}td,th{border:1px solid #333;padding:5px;text-align:left}tr{break-inside:avoid}@media print{button{display:none}body{margin:0}}';
    doc.head.append(style);
    const printButton = doc.createElement('button');
    printButton.textContent = 'In hồ sơ';
    printButton.onclick = () => preview.print();
    const header = doc.createElement('header');
    header.textContent = 'CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM';
    header.append(doc.createElement('br'),'Độc lập - Tự do - Hạnh phúc');
    doc.body.append(printButton, header);
    let grid = null;
    for (const line of field('body').value.split(/\r?\n/)) {
      if (line.includes(' | ')) {
        const first = !grid;
        if (first) { grid = doc.createElement('table'); doc.body.append(grid); }
        const row = grid.insertRow();
        for (const value of line.split(' | ')) {
          const cell = doc.createElement(first ? 'th' : 'td');
          cell.textContent = value;
          row.append(cell);
        }
      } else {
        grid = null;
        const paragraph = doc.createElement('p');
        paragraph.textContent = line || '\u00a0';
        doc.body.append(paragraph);
      }
    }
  };

  window.FacilityDocuments = {open: () => work(listRecords)};
})();
