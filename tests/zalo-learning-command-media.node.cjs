const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const sharp=require('../services/zalo-bot/node_modules/sharp');
const {reportHtml,prepareLearningCommandMedia}=require('../services/zalo-bot/learning-command-media');

test('learning report escapes content and rejects unsupported messages',()=>{
  const html=reportHtml('MindUp · NHẬN XÉT GẦN NHẤT\n\nHọc sinh A — Toán\n<img src="https://example.com"> & nhận xét');
  assert.ok(html.includes('&lt;img'));
  assert.ok(!html.includes('<img'));
  for(const content of ['', 'Other\n\nPrivate', 'x'.repeat(1901)]) assert.throws(()=>reportHtml(content));
});
test('all three commands render one readable PNG and clean up private images',async()=>{
  const cases=[
    'MindUp · LỊCH HỌC\n\nNguyễn Minh Anh — Toán 9\nT2 18:00–19:30 · Phòng 1 (Cơ sở Hà Nội)\nT5 18:00–19:30 · Phòng 1\n\nNguyễn Minh Anh — Vật lý 9\nT7 15:00–16:30 · Phòng 2',
    'MindUp · ĐIỂM DANH THÁNG 11/2026\n\nNguyễn Minh Anh — Toán 9\n02/11 Có mặt · 05/11 Vắng · 09/11 Học bù · 12/11 Học thử\n\nNguyễn Minh Anh — Vật lý 9\n07/11 Có mặt · 14/11 Có mặt',
    'MindUp · NHẬN XÉT GẦN NHẤT\n\nNguyễn Minh Anh — Toán 9 (28/11/2026)\nEm nắm vững kiến thức phương trình. Cần trình bày rõ các bước biến đổi và kiểm tra điều kiện của nghiệm.',
  ];
  const preview=path.join(os.tmpdir(),'mindup-learning-preview');
  await fs.mkdir(preview,{recursive:true});
  for(const [index,content] of cases.entries()){
    const media=await prepareLearningCommandMedia(content);
    assert.equal(media.text,'');
    assert.equal(media.attachments.length,1);
    const meta=await sharp(media.attachments[0]).metadata();
    assert.equal(meta.width,1000);
    assert.ok(meta.height>200 && meta.height<=4096);
    await fs.copyFile(media.attachments[0],path.join(preview,index+'.png'));
    await media.cleanup();
    await assert.rejects(()=>fs.stat(media.attachments[0]),/ENOENT/);
  }
  console.log('Synthetic previews: '+preview);
});
