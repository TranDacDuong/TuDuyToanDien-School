const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '..', 'tuition.js'), 'utf8');
const batches = fs.readFileSync(path.join(__dirname, '..', 'zalo-send-batches.js'), 'utf8');

function renderProgress(row) {
  const start = batches.indexOf('  function progress(');
  const end = batches.indexOf('  function overviewList(', start);
  return vm.runInNewContext(batches.slice(start, end) + '\nprogress(row)', { row });
}

test('durable queue reports confirmed deliveries separately from remaining work', () => {
  const html = renderProgress({sent: 4, total: 9, waiting: 2, processing: 1, errors: 1, uncertain: 1, skipped: 0});
  assert.match(html, /4\/9 đã gửi/);
  assert.match(html, /2 chờ · 1 đang gửi/);
  assert.match(html, /1 lỗi · 1 chưa xác nhận/);
});

test('the app explains a nonresponsive bot and links to durable delivery status', () => {
  assert.match(source, /Zalo Bot đang không phản hồi/);
  assert.match(source, /Web chưa kết nối được với Zalo Bot/);
  assert.match(source, /Xem các đợt gửi học phí/);
  assert.match(batches, /Đã tạm dừng thủ công/);
});

test('legacy combined counts remain labelled as combined and ambiguous retries require review', () => {
  const html = renderProgress({sent: 4, total: 6, waiting: 0, processing: 0, errors: 2, skipped: 0});
  assert.match(html, /2 lỗi hoặc chưa xác nhận/);
  assert.doesNotMatch(html, /0 chưa xác nhận/);
  assert.match(batches, /ambiguous && !confirm\(/);
});
