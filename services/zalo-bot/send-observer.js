'use strict';
// A missing HTTP acknowledgement is not permission to publish the message again.
// Only a live self event with the same private thread, exact text and send window
// can supply the missing receipt. History catch-up is never evidence for a new send.
class SendObserver {
 constructor({clock=Date.now,waitMs=20000}={}) {this.clock=clock;this.waitMs=waitMs;this.pending=new Set();}
 begin(message,uid,type=0) {
  const text=typeof message==='string'?message:message?.msg;
  if(type!==0||typeof text!=='string'||!text||message?.attachments?.length)return null;
  const item={text,uid:String(uid),started:this.clock(),id:null};this.pending.add(item);return item;
 }
 observe(message,isHistory=false) {
  if(isHistory||!message?.isSelf||message.type!==0)return;
  const d=message.data||{},ts=Number(d.ts),id=String(d.msgId||'');
  if(!/^\d+$/.test(id)||id==='0'||typeof d.content!=='string'||!Number.isFinite(ts))return;
  const matches=[...this.pending].filter(p=>p.uid===String(message.threadId)&&p.text===d.content&&ts>=p.started-1000&&ts<=this.clock()+1000);
  if(matches.length===1){matches[0].id=id;matches[0].resolve?.(id);}
 }
 async receipt(item) {
  if(!item)return null;if(item.id)return item.id;
  let timer;try{return await new Promise(resolve=>{item.resolve=resolve;timer=setTimeout(()=>resolve(null),this.waitMs);});}
  finally{clearTimeout(timer);item.resolve=null;}
 }
 end(item){if(item)this.pending.delete(item);}
}
module.exports={SendObserver};
