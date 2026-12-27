'use strict';
const fs=require('node:fs'), path=require('node:path'), {randomUUID}=require('node:crypto');
const root=path.join(process.env.LOCALAPPDATA||'','PostDeskVN');
function profiles(){
 const data=JSON.parse(fs.readFileSync(path.join(root,'v2','settings.json'),'utf8'));
 return Object.entries(data.accounts).filter(([id])=>/^[a-f0-9]{32}$/.test(id)).map(([id,[name,text]])=>({id,name,text}));
}
function valid(link){
 try{
  const u=new URL(link);
  return u.protocol==='https:'&&!u.username&&!u.password&&['www.facebook.com','facebook.com','m.facebook.com','web.facebook.com'].includes(u.host)&&
    (/^\/(?:share\/(?:[prv]\/)?|(?:groups\/|pages\/)?[\w.-]+\/(?:posts|permalink|videos)\/|posts\/|reel\/|videos\/)[\w.-]+\/?$/.test(u.pathname)||
     (/^\/(permalink.php|story.php|photo.php|watch|photo)\/?$/.test(u.pathname)&&['story_fbid','fbid','v'].some(k=>/^\w+$/.test(u.searchParams.get(k)||''))));
 }catch{return false;}
}
function controller({list=profiles,launch=id=>require('playwright').chromium.launchPersistentContext(path.join(root,id),{channel:'chrome',headless:false,viewport:{width:980,height:820}})}={}){
 let state={stage:'idle'},ctx,page,post,canonical,busy=false,timer,shareButton,sharePreview;
 const update=v=>(state={...v,nonce:randomUUID()});
 async function close(){
  clearTimeout(timer);
  if(ctx)await ctx.close().catch(()=>{});
  ctx=page=post=shareButton=sharePreview=null;
 }
 function expire(){
  clearTimeout(timer);
  timer=setTimeout(async()=>{if(busy)return expire();busy=true;await close();update({stage:'idle',message:'Đã đóng hồ sơ sau 5 phút.'});busy=false;},300000);
  timer.unref();
 }
 async function unique(loc){
  const visible=loc.filter({visible:true});
  if(await visible.count()!==1)throw Error('ambiguous');
  return visible.elementHandle({timeout:1800});
 }
 const editor=()=>unique(post.locator('[contenteditable=true][role=textbox]').filter({visible:true}).and(page.locator('[aria-label*="bình luận" i],[aria-label*="comment" i]')));
 const button=async re=>{
  const b=await unique(post.getByRole('button',{name:re}));
  if(await b.evaluate(e=>!!e.closest('[role=article]')||e.getAttribute('aria-pressed')==='true'))throw Error('unsafe');
  return b;
 };
 async function open(input){
  const profile=list().find(p=>p.id===input.id);
  if(!profile||!valid(input.link))throw Error('bad link');
  ctx=await launch(profile.id);
  page=ctx.pages()[0]||await ctx.newPage();
  page.setDefaultTimeout(3500);
  await page.goto(input.link,{waitUntil:'domcontentloaded',timeout:28000});
  await page.waitForTimeout(3000);
  canonical=page.url();
  if(!valid(canonical)||new URL(canonical).pathname.startsWith('/share/'))throw Error('redirect');
  const boxes=page.locator('[role=dialog] [role=textbox][contenteditable=true]:visible').and(page.locator('[aria-label*="bình luận" i],[aria-label*="comment" i]'));
  await boxes.first().waitFor({timeout:7000});
  const box=await unique(boxes);
  await box.evaluate(e=>e.closest('[role=dialog]').setAttribute('data-postdesk-active','1'));
  post=page.locator('[data-postdesk-active="1"]');
  const title=(await post.innerText()).split('\n').filter(x=>x.trim()&&x!=='Facebook').slice(0,4).join(' ').slice(0,230);
  if(!title)throw Error('no title');
  return {stage:'comment',id:profile.id,name:profile.name,title,link:canonical,text:profile.text};
 }
 async function act(input,prev){
  if(input.action==='close'){await close();return {stage:'idle'};}
  if(input.action==='open')return open(input);
  if(!page||page.url()!==canonical||!(await post.isVisible()))throw Error('page changed');
  if(input.action==='skip')return {...prev,stage:{comment:'like',like:'share',share:'done',confirm:'done'}[prev.stage],message:'Đã bỏ qua bước này.',preview:null};
  if(prev.stage==='comment'){
   const text=input.text?.trim();
   if(!text||text.length>2000)throw Error('invalid comment');
   const box=await editor();
   if((await box.innerText()).trim())throw Error('draft exists');
   const matches=post.locator('[role=article]').filter({hasText:text});
   const before=await matches.count();
   await box.fill(text);
   if(page.url()!==canonical||(await box.innerText()).trim()!==text)throw Error('draft');
   await box.press('Enter');
   await matches.nth(before).waitFor({timeout:9000});
   return {...prev,stage:'like',message:'Đã thấy bình luận trong bài. Hãy kiểm tra trước khi tiếp tục.'};
  }
  if(prev.stage==='like'){
   const b=await button(/^(Bày tỏ cảm xúc Thích về bài|Like this post|Like$|Thích$)/i);
   await b.click();
   await post.getByRole('button',{name:/^(Gỡ|Bỏ thích|Unlike|Remove (like|reaction))/i}).first().waitFor({timeout:6500});
   return {...prev,stage:'share',message:'Facebook đã đổi trạng thái Thích.'};
  }
  if(prev.stage==='share'){
   const b=await button(/^(Chia sẻ bài viết|Share this post|Share$|Chia sẻ$)/i);
   await b.click();
   const buttons=page.getByRole('button',{name:/^(Chia sẻ ngay|Share now)$/i});
   await buttons.first().waitFor();
   shareButton=await unique(buttons);

   sharePreview=await shareButtonForPanel(shareButton);
   return {...prev,stage:'confirm',preview:sharePreview,message:'Kiểm tra người đăng và đối tượng nhận. Nếu không rõ, hãy bỏ qua.'};
  }
  if(prev.stage==='confirm'){
   if(!shareButton||!(await shareButton.isVisible())||await shareButtonForPanel(shareButton)!==sharePreview)throw Error('changed');
   await shareButton.click();
   await page.waitForTimeout(1300);
   return {...prev,stage:'done',preview:null,message:'Đã nhấn Chia sẻ ngay. Kiểm tra kết quả trên Facebook.'};
  }
  throw Error('unknown');
 }
 async function shareButtonForPanel(b){
  const text=await b.evaluate(e=>e.closest('[role=dialog],[role=menu]')?.innerText.trim());
  if(!text||text.length>1600||text.split('\n').length<2||!/^(Chia sẻ ngay|Share now)$/im.test(text))throw Error('no preview');
  return text;
 }
 function read(){return {profiles:list(),state};}
 function submit(input){
  const prev=state;
  const allowed={idle:['open'],comment:['comment','skip','close'],like:['like','skip','close'],share:['share','skip','close'],confirm:['confirm','skip','close'],done:['close'],error:['close']};
  if(busy||!input||input.nonce!==state.nonce||!allowed[state.stage]?.includes(input.action))throw Error('Bước đã đổi. Hãy tải lại trạng thái.');
  busy=true;
  update({stage:'waiting',name:prev.name||list().find(p=>p.id===input.id)?.name,message:'Đang chờ Chrome trên laptop…'});
  void act(input,prev).then(update).catch(async()=>{
   await close();
   update({stage:'error',name:state.name,message:input.action==='open'?'Không mở được bài. Kiểm tra link, đăng nhập và đóng Chrome đang dùng hồ sơ này.':'Không xác minh được kết quả. Kiểm tra Facebook trước khi thử lại để tránh đăng trùng.'});
  }).finally(()=>{busy=false;if(ctx)expire();});
  return {state};
 }
 update({stage:'idle'});
 return {read,submit};
}
module.exports={controller,valid};
