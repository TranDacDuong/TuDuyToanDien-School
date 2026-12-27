const {test}=require('node:test');
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {controller,valid}=require('./postdesk');
test('Only post links on Facebook',()=>{
 assert(valid('https://www.facebook.com/share/p/abc/'));
 for(const u of ['https://facebook.com.example.org/posts/1','https://example.org','https://facebook.com/l.php','http://facebook.com/posts/1'])assert(!valid(u));
});
test('Mobile gestures only, one-use steps, second profile; offline fixture',async()=>{
 const browser=await chromium.launch({channel:'chrome'});
 try{
  const profiles=[1,2,3,4,5].map(n=>({id:String(n),name:'Hồ sơ '+n,text:'Mẫu '+n}));
  let actions=[];
  const service=controller({list:()=>profiles,launch:async()=>{
   const ctx=await browser.newContext();
   await ctx.exposeFunction('logAction',x=>actions.push(x));
   await ctx.route('**/*',route=>route.fulfill({contentType:'text/html; charset=utf-8',body:`<div role="dialog">Bài viết thử
    <div role="textbox" contenteditable="true" aria-label="Viết bình luận..." onkeydown="if(event.key==='Enter'){event.preventDefault();document.querySelector('article').innerText=this.innerText;logAction(this.innerText)}"></div>
    <article role="article"></article><button onclick="logAction('like');this.innerText='Gỡ thích'">Thích</button>
    <button onclick="logAction('options');document.querySelector('section').hidden=false">Chia sẻ</button></div>
    <section hidden role="dialog">Bạn bè<button style="display:block" onclick="logAction('share')">Chia sẻ ngay</button></section>`}));
   return ctx;
  }});
  const phone=await browser.newPage({viewport:{width:360,height:740},hasTouch:true,isMobile:true});
  await phone.setContent(require('fs').readFileSync('personal-facebook.html','utf8').replace(/<script[^>]*><\/script>/g,''));
  await phone.exposeFunction('facebookLocal',(_,input)=>input?service.submit(input):service.read());
  await phone.addScriptTag({path:'personal-facebook-postdesk.js'});
  const panel=phone.locator('#pd-panel');
  const tap=async name=>panel.getByRole('button',{name,exact:true}).tap({timeout:12000});
  await panel.locator('summary').tap();
  await panel.locator('[data-list] label').first().waitFor();
  await panel.locator('input[type=url]').fill('https://www.facebook.com/posts/123');
  await tap('Chọn tất cả');await tap('Mở hồ sơ đầu tiên');
  await panel.locator('textarea').waitFor();
  assert.equal(await panel.locator('textarea').inputValue(),'Mẫu 1');
  assert.deepEqual(actions,[]);
  const nonce=service.read().state.nonce;
  await tap('Gửi bình luận');
  assert.throws(()=>service.submit({nonce,action:'comment',text:'duplicate'}));
  await tap('Thích bài viết');await tap('Xem tùy chọn chia sẻ');
  await panel.getByText(/Bạn bè/).waitFor({timeout:7000});
  assert.deepEqual(actions,['Mẫu 1','like','options']);
  await tap('Chia sẻ ngay');
  await tap('Đóng và mở hồ sơ tiếp theo (4)');
  await panel.locator('textarea').waitFor({timeout:12000});
  assert.equal(await panel.locator('textarea').inputValue(),'Mẫu 2');
  assert.deepEqual(actions,['Mẫu 1','like','options','share']);
  assert(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth&&el.getBoundingClientRect().right<=360));
  await tap('Đóng hồ sơ và dừng');
  await panel.locator('[data-open]').waitFor();
 }finally{await browser.close()}
});
