'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const sharp = require('sharp');

const escapeHtml = value => String(value).replace(/[&<>"']/g, character =>
  ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[character]));

function reportHtml(content) {
  if (typeof content !== 'string' || !content.trim() || content.length > 1900) {
    throw new Error('Nội dung tra cứu không hợp lệ.');
  }
  const [heading, ...sections] = content.trim().split(/\r?\n\s*\r?\n/);
  if (!/^MindUp · (LỊCH HỌC|ĐIỂM DANH THÁNG \d{2}\/\d{4}|NHẬN XÉT GẦN NHẤT)$/.test(heading)
      || !sections.length) throw new Error('Chưa nhận diện được báo cáo tra cứu.');
  const attendance = heading.includes('ĐIỂM DANH');
  const cards = sections.map(section => {
    const [name, ...lines] = section.split(/\r?\n/);
    const details = attendance ? lines.join(' ').split(' · ') : lines;
    return '<section><h2>'+escapeHtml(name)+'</h2><div class="'+(attendance ? 'attendance' : 'details')+'">'+
      details.map(line=>'<div class="entry">'+escapeHtml(line)+'</div>').join('')+'</div></section>';
  }).join('');
  return `<!doctype html><html lang="vi"><meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
  <style>
    *{box-sizing:border-box}body{margin:0;color:#172c43;font:22px/1.55 Arial,sans-serif}
    main{width:1000px;padding:40px;background:#edf3f8}
    header{padding:26px 30px;background:#153b53;border-radius:16px;color:white}
    .brand{font-size:20px;font-weight:700;color:#aee2dc;letter-spacing:1px}
    h1{font-size:32px;line-height:1.3;margin:8px 0 0}
    section{margin-top:20px;background:white;border:1px solid #d6e1eb;border-radius:14px;overflow:hidden;break-inside:avoid}
    h2{margin:0;padding:18px 24px;background:#e2efef;font-size:24px;overflow-wrap:anywhere}
    .details,.attendance{padding:14px 24px}
    .attendance{display:grid;grid-template-columns:1fr 1fr;gap:0 22px}
    .entry{padding:9px 0;border-bottom:1px solid #edf1f5;white-space:pre-wrap;overflow-wrap:anywhere}
    .entry:last-child{border-bottom:0}
  </style><main><header><div class="brand">MINDUP</div><h1>${escapeHtml(heading.replace('MindUp · ',''))}</h1></header>${cards}</main></html>`;
}

async function prepareLearningCommandMedia(content, options = {}) {
  const html = reportHtml(content);
  const directory = await fs.mkdtemp(path.join(options.tempRoot || os.tmpdir(), 'mindup-learning-'));
  const cleanup = () => fs.rm(directory, {recursive:true,force:true});
  let browser;
  try {
    const {chromium} = require('playwright');
    browser = await chromium.launch({headless:true,channel:options.browserChannel || (process.platform==='win32' ? 'msedge' : undefined)});
    const page = await browser.newPage({viewport:{width:1000,height:700},deviceScaleFactor:1});
    await page.route('**/*', route=>route.abort());
    await page.setContent(html, {waitUntil:'load',timeout:15000});
    await page.evaluate(()=>document.fonts.ready);
    const report = page.locator('main');
    const bounds = await report.boundingBox();
    if (!bounds || bounds.height>4096) throw new Error('Báo cáo quá dài để gửi trong một ảnh.');
    const file = path.join(directory,'report.png');
    await report.screenshot({path:file,type:'png',timeout:15000});
    const metadata = await sharp(file).metadata();
    if (metadata.format!=='png' || !metadata.width || !metadata.height) throw new Error('Không tạo được ảnh báo cáo.');
    return {text:'',attachments:[file],errors:[],cleanup};
  } catch(error) {
    await cleanup();
    throw error;
  } finally {
    await browser?.close();
  }
}

module.exports = {reportHtml,prepareLearningCommandMedia};
