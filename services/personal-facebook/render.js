"use strict";
const fs=require('node:fs');
const path=require('node:path');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const {chromium}=require('playwright');
const exec=promisify(execFile);
const escape=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])).replace(/\n/g,'<br>');
const mathjax=require.resolve('mathjax/es5/tex-svg.js');
const chrome=process.env.PERSONAL_FB_CHROME||'C:/Program Files/Google/Chrome/Application/chrome.exe';
const css=`*{box-sizing:border-box}body{margin:0;background:#fff;font-family:'Segoe UI',Arial,sans-serif;color:#172f47;line-height:1.55}header{border-top:7px solid #185aa5;border-bottom:1px solid #afc8d9;padding:18px 0;margin-bottom:24px}h1{font-size:30px;line-height:1.25;margin:12px 0}h2{font-size:21px;break-after:avoid}p{margin:8px 0;overflow-wrap:anywhere}article{break-inside:avoid;margin:0 0 20px}.brand{color:#185aa5;font-weight:700}.muted{font-size:13px;color:#52677b}mjx-container{max-width:100%} @page{size:A4;margin:17mm}.answers{break-before:page}.references{font-size:12px;line-height:1.35}.references p{break-inside:avoid;margin:4px 0}.references a{color:#185aa5;text-decoration:underline}.references h2{font-size:17px;margin:12px 0 4px}.document-footer{break-inside:avoid;margin:8px 0 0}`;
async function display(page,markup){
  await page.setContent('<!doctype html><meta charset="utf-8"><style>'+css+'</style>'+markup);
  await page.evaluate(()=>{window.MathJax={tex:{inlineMath:[['$','$'],['\\(','\\)']],displayMath:[['$$','$$'],['\\[','\\]']]},svg:{fontCache:'none'},startup:{typeset:false}}});
  await page.addScriptTag({path:mathjax});
  await page.evaluate(async()=>{await MathJax.startup.promise;await MathJax.typesetPromise();await document.fonts.ready;if(document.querySelector('mjx-merror,[data-mjx-error]'))throw Error('Có công thức LaTeX lỗi.');});
}
function materialHtml(draft,spec,answers){
  const references=(draft.sources||[]).map(s=>{const url=new URL(s.url);if(url.protocol!=='https:')throw Error('Nguồn tham khảo không hợp lệ');return `<p><a href="${escape(url.href)}">${escape(s.title)}</a> · ${escape(url.hostname)}</p>`;}).join('');
  const theory=draft.theory?.length?`<section><h2>Lý thuyết</h2>${draft.theory.map(s=>`<article><strong>${escape(s.title)}</strong><p>${escape(s.text)}</p></article>`).join('')}</section>`:'';
  const examples=draft.examples?.length?`<section><h2>Ví dụ minh họa</h2>${draft.examples.map((q,i)=>`<article><strong>Ví dụ ${i+1}</strong><p>${escape(q.question_text)}</p><p><strong>Đáp án:</strong> ${escape(q.answer)}</p><p>${escape(q.answer_text)}</p></article>`).join('')}</section>`:'';
  const questions=draft.questions.map((q,i)=>`${q.section&&q.section!==draft.questions[i-1]?.section?`<h2>${escape(q.section)}</h2>`:''}<article><strong>Bài ${i+1}</strong><p>${escape(q.question_text)}</p></article>`).join('');
  return `<header><div class="brand">MindUp · THẦY ĐẮC DƯƠNG</div><h1>${escape(draft.title)}</h1><div>Toán ${escape(spec.grade)} · ${draft.questions.length} câu${spec.duration>0?` · ${spec.duration} phút`:''}</div><p class="muted">${escape(draft.scope_note)}</p></header>`+theory+examples+questions+(answers?`<section class="answers"><h2>Đáp án và lời giải</h2>${draft.questions.map((q,i)=>`<article><strong>Bài ${i+1}</strong><p>${escape(q.answer)}</p><p>${escape(q.answer_text)}</p></article>`).join('')}</section>`:'')+(references?`<section class="references"><h2>Nguồn tham khảo</h2>${references}</section>`:'')+`<p class="muted document-footer">MindUp · mindup.edu.vn · Bản AI hỗ trợ biên soạn.</p>`;
}
async function renderMaterial(page,draft,spec,dir){
  const pdf=path.join(dir,'material.pdf'),docx=path.join(dir,'material.docx'),image=path.join(dir,'cover.jpg');
  await display(page,materialHtml(draft,spec,true));
  await page.pdf({path:pdf,format:'A4',printBackground:true,preferCSSPageSize:true});
  const markdown=[`# ${draft.title}`,`MindUp · Thầy Đắc Dương · Toán ${spec.grade}${spec.duration>0?` · ${spec.duration} phút`:''}`,draft.scope_note,
    ...(draft.theory?.length?['# Lý thuyết',...draft.theory.map(s=>`## ${s.title}\n\n${s.text}`)]:[]),
    ...(draft.examples?.length?['# Ví dụ minh họa',...draft.examples.map((q,i)=>`## Ví dụ ${i+1}\n\n${q.question_text}\n\n${q.answer}\n\n${q.answer_text}`)]:[]),
    ...draft.questions.map((q,i)=>`${q.section&&q.section!==draft.questions[i-1]?.section?`# ${q.section}\n\n`:''}## Bài ${i+1}\n\n${q.question_text}`),'# Đáp án và lời giải',...draft.questions.map((q,i)=>`## Bài ${i+1}\n\n${q.answer}\n\n${q.answer_text}`),...((draft.sources||[]).length?['# Nguồn tham khảo',...draft.sources.map(s=>`${s.title}\n\n${s.url}`)]:[])].join('\n\n');
  const md=path.join(dir,'material.md');fs.writeFileSync(md,markdown);
  await exec('python',['-c','import pypandoc,sys; pypandoc.convert_file(sys.argv[1],"docx",format="markdown+tex_math_dollars",outputfile=sys.argv[2])',md,docx],{windowsHide:true,timeout:60000});
  const preview=draft.questions[0].question_text.length+(draft.questions[1]?.question_text.length||0)<400?draft.questions.slice(0,2):draft.questions.slice(0,1);
  await display(page,`<div style="min-height:1080px;padding:70px;display:flex;flex-direction:column;background:#f4f8fc;border:14px solid #185aa5"><header><div class="brand" style="font-size:24px">MindUp · THẦY ĐẮC DƯƠNG</div><h1 style="font-size:48px">${escape(draft.title)}</h1><h2 style="font-size:28px">Toán ${escape(spec.grade)} · ${draft.questions.length} bài tập</h2></header><div style="flex:1;display:flex;flex-direction:column;justify-content:center;gap:22px">${preview.map((q,i)=>`<div style="background:#fff;border:1px solid #afc8d9;border-radius:16px;padding:28px;font-size:29px"><strong style="color:#185aa5">Bài ${i+1}</strong><p>${escape(q.question_text)}</p></div>`).join('')}</div><p style="margin-top:30px;font-size:20px;color:#52677b">PDF đầy đủ kèm lời giải · mindup.edu.vn</p></div>`);
  await page.screenshot({path:image,type:'jpeg',quality:90,fullPage:true});
  return {pdf,docx,image};
}
async function renderPost(page,draft,slug,dir){
  const image=path.join(dir,'cover.jpg');
  const isRecap=slug==='recap',parts=draft.image_lines.filter(Boolean);
  const layout=isRecap?`<div style="width:4px;height:36px;background:#185aa5;margin:auto"></div><div style="position:relative;display:grid;grid-template-columns:1fr 1fr;gap:22px 64px;background:linear-gradient(#185aa5,#185aa5) center/4px 100% no-repeat">${parts.map((line,i)=>`<div style="position:relative;background:#eaf2f9;border-radius:18px;border:2px solid #8fbbdb;padding:28px;font-size:30px"><span style="position:absolute;${i%2?'left':'right'}:-34px;top:50%;width:34px;height:3px;background:#185aa5"></span>${escape(line)}</div>`).join('')}</div>`:parts.map(line=>`<p style="font-size:37px;margin:20px 0">${escape(line)}</p>`).join('');
  await display(page,`<div style="min-height:1080px;padding:80px;display:flex;flex-direction:column;background:#f8fbff;border:18px solid #185aa5"><div class="brand" style="font-size:24px">THẦY ĐẮC DƯƠNG · MINDUP</div><div style="flex:1;display:flex;flex-direction:column;justify-content:center;padding:45px 0"><h1 style="font-size:${isRecap?53:60}px;margin:0 0 20px">${escape(draft.image_title||draft.title)}</h1>${layout}</div><p style="font-size:24px;color:#58728b;margin:0;padding-top:26px;border-top:1px solid #b9ccdd">${escape(draft.author||'MindUp · mindup.edu.vn')}</p></div>`);
  await page.screenshot({path:image,type:'jpeg',quality:92,fullPage:true});return {image};
}
async function render(job,dir){
  fs.mkdirSync(dir,{recursive:true});
  const browser=await chromium.launch({executablePath:chrome,headless:true});
  try{const page=await browser.newPage({viewport:{width:1080,height:1080},deviceScaleFactor:1});
    const draft=job.draft.question?{...job.draft,image_title:job.draft.question,image_lines:[]}:job.type.slug==='quote'&&job.draft.quote?{...job.draft,image_title:job.draft.quote,image_lines:[]}:job.draft;
    return job.material?await renderMaterial(page,draft,job.spec,dir):await renderPost(page,draft,job.type.slug,dir);
  }finally{await browser.close();}
}
module.exports={render};
