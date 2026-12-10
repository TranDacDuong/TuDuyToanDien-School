const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),http=require('node:http');
const {chromium}=require('@playwright/test');
test('phone can open composer and campaign status from a conversation, without local bot or real sends',async t=>{
 const strip=s=>s.replace(/<script\b[^>]*>[\s\S]*?<\/script>/g,'');
 const stub=`<script>
 window.calls=[];
 window.sender={protocol:1,state:'cooldown',reason:'3 phản hồi rỗng liên tiếp',resume_at:new Date(Date.now()+900000).toISOString(),revision:1,server_now:new Date().toISOString(),waiting_retries:2};
 window.sb={rpc:async(name,args)=>{calls.push({name,args});let data=true;
 if(name==='message_automation_console')data={campaigns:[{id:'campaign',name:'Thông báo đổi địa điểm trung tâm',author:'Admin',send_at:'2026-12-02T05:00:00Z',state:'scheduled',recurrence:'once',total:188,sent:62,failed:119,pending:7}],classes:[{id:'class',name:'Toán 9'}]};
 if(name==='preview_message_campaign')data=[{parent_id:'parent',parent_name:'Phụ huynh thử nghiệm',students:'An và Bình',classes:'Toán 9',linked:true,content:'Thông báo An và Bình'}];
 if(name==='get_mindup_zalo_dispatch_status')data={paused:false};
 if(name==='control_automatic_tuition')data={paused:false};
 if(name==='get_zalo_sender_runtime')data=sender;
 if(name==='control_zalo_sender'){if(args.p_revision!==sender.revision)throw Error('Stale revision');sender={...sender,revision:sender.revision+1,state:({resume:'running',pause:'paused',schedule:'scheduled',cancel:'cancelled'})[args.p_action],resume_at:args.p_resume_at,reason:'Đã cập nhật'};data=sender;}
 if(name==='get_zalo_send_overview')data=[{category:'campaign',batch_key:'campaign:batch',title:'Thông báo đổi địa điểm trung tâm',total:188,sent:62,waiting:7,processing:0,errors:0,uncertain:119,skipped:0}];
 if(name==='list_zalo_recipient_status')data=[{id:'job',queue:'web',category:'campaign',batch_key:'campaign:batch',title:'Thông báo đổi địa điểm trung tâm',parent_name:'Phụ huynh thử nghiệm',student_name:'An',status:'uncertain',error_message:'Chưa có xác nhận gửi',body:'Thông báo địa điểm mới để phụ huynh đưa con đến học.'}];
 return {data,error:null};}};
 </script>`;
 const main=strip(fs.readFileSync('messages.html','utf8')).replace('</body>',stub+`<script src="message-automations-entry.js"></script><script src="zalo-send-batches.js"></script><script>MessageAutomations.configure({role:'admin'});ZaloSendBatches.configure(sb,{role:'admin'});document.documentElement.classList.add('mobile-chat-open');</script></body>`);
 const editor=strip(fs.readFileSync('message-automations.html','utf8')).replace('</body>',stub+'<script src="message-automations.js"></script></body>');
 const server=http.createServer((req,res)=>{
  const file=new URL(req.url,'http://localhost').pathname.slice(1);
  if(file==='messages.html'||file==='message-automations.html'){res.setHeader('Content-Type','text/html; charset=utf-8');return res.end(file==='messages.html'?main:editor);}
  if(!['message-automations-entry.js','message-automations.js','message-automations.css','zalo-send-batches.js','messages-workspace.css','theme.css'].includes(file)){res.writeHead(404);return res.end();}
  res.setHeader('Content-Type',file.endsWith('.js')?'application/javascript; charset=utf-8':'text/css; charset=utf-8');res.end(fs.readFileSync(file));
 });await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
 const browser=await chromium.launch({headless:true,channel:'msedge'});t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.route('https://**/*',r=>r.abort());await page.goto(`http://127.0.0.1:${server.address().port}/messages.html`);
 for(const width of [360,390,430]){
  await page.setViewportSize({width,height:844});
  for(const id of ['messageAutomationsEntry','zaloBatchesEntry']){
   const entry=page.locator('#'+id);await entry.waitFor({state:'visible'});
   const b=await entry.boundingBox();
   // Chromium may report a 44 CSS pixel target as 43.999998 during a transition.
   assert.ok(b&&b.x>=0&&b.x+b.width<=width+1&&b.height>=44-0.001,JSON.stringify({id,width,b}));
  }
 }
 await page.getByRole('button',{name:'Trạng thái đợt gửi',exact:true}).click();await page.getByText('62/188 đã gửi',{exact:true}).waitFor();
 await page.getByRole('button',{name:'Tiếp tục ngay',exact:true}).click();await page.getByText('Đang cho phép gửi',{exact:true}).waitFor();
 await page.getByRole('button',{name:'Tạm dừng',exact:true}).click();await page.getByText('Đã tạm dừng thủ công',{exact:true}).waitFor();
 await page.getByRole('button',{name:'Hẹn tiếp tục',exact:true}).click();await page.locator('input[name=resumeAt]').fill('2030-12-02T15:30');
 await page.getByRole('button',{name:'Lưu giờ tiếp tục',exact:true}).click();await page.getByText('Đã hẹn giờ tiếp tục',{exact:true}).waitFor();
 assert.equal(await page.evaluate(()=>calls.filter(c=>c.name==='control_zalo_sender').at(-1).args.p_resume_at),'2030-12-02T08:30:00.000Z');
 page.on('dialog',d=>d.accept());await page.getByRole('button',{name:'Hủy phần còn lại',exact:true}).click();await page.getByText('Đã hủy phần còn lại',{exact:true}).waitFor();
 assert.ok(await page.locator('.zalo-batches').evaluate(e=>e.scrollWidth<=e.clientWidth+1));
 await page.getByRole('button',{name:'Xem đợt',exact:true}).click();await page.getByText('Chưa có xác nhận gửi',{exact:true}).waitFor();
 await page.getByRole('button',{name:'Xem tin lỗi',exact:true}).click();
 await page.waitForFunction(()=>calls.some(c=>c.name==='list_zalo_recipient_status'&&c.args.p_state==='errors'));
 assert.equal(await page.locator('.zalo-batches td').first().getAttribute('data-label'),'Người nhận');
 assert.ok(await page.locator('.zalo-batches').evaluate(e=>e.scrollWidth<=e.clientWidth+1));
 await page.screenshot({path:'scratch/mobile-campaign-status.png'});
 await page.getByRole('button',{name:'Đóng',exact:true}).click();
 await page.getByRole('button',{name:'Soạn tin theo mẫu',exact:true}).click();
 const frame=page.frameLocator('iframe[title="Tin nhắn tự động"]');await frame.getByRole('button',{name:'Tạo tin nhắn',exact:true}).click();
 await frame.locator('#recipients .recipient').waitFor();await frame.locator('#selectAll').click();
 await frame.locator('#campaignName').fill('Thông báo nghỉ lễ');await frame.locator('#template').fill('Kính gửi PH của #ten_hoc_sinh.');
 assert.equal(await frame.locator('#previewText').innerText(),'Kính gửi PH của An và Bình.');
 assert.ok(await frame.locator('#editor').evaluate(e=>e.scrollWidth<=e.clientWidth+1));
 await frame.locator('#publish').scrollIntoViewIfNeeded();assert.equal(await frame.locator('#publish').isVisible(),true);
 await page.screenshot({path:'scratch/mobile-campaign-composer.png'});
 assert.equal(await page.evaluate(()=>calls.some(c=>/save|control_message_campaign/.test(c.name))),false);
 assert.equal(await frame.locator('body').evaluate(()=>calls.some(c=>/save|control_message_campaign/.test(c.name))),false);
 assert.deepEqual(errors,[]);
});
