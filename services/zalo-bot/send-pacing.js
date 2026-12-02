'use strict';
const {withDeadline} = require('./delivery-policy');
const {uncertain} = require('./delivery-policy');
const {requireSendAcknowledgement} = require('./send-acknowledgement');
const {randomUUID}=require('node:crypto');

// One lane for every SDK message, including text, QR, receipts and group jobs.
// Save the deadline on disk so reconnects/restarts cannot reset the interval.
function createSendPacer({ readDeadline, writeDeadline, clock = Date.now, random = Math.random,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
  let tail = Promise.resolve();
  return function pace(operation) {
    const result = tail.then(async () => {
      let remaining;
      while ((remaining = Number(readDeadline() || 0) - clock()) > 0) await sleep(remaining);
      const gap = 10000 + Math.floor(Math.max(0, Math.min(1, random())) * 2000);
      writeDeadline(clock() + gap);
      try { return await operation(); }
      finally { writeDeadline(clock() + gap); }
    });
    tail = result.catch(() => {});
    return result;
  };
}

function installSendPacing(api, pace, {beforeDispatch,onOutcome,observer}={}) {
  if(typeof api.uploadAttachment==='function') {
    const upload=api.uploadAttachment;
    api.uploadAttachment=async function(...args) {
      let timer;
      try {return await Promise.race([upload.apply(api,args),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Timeout khi tải ảnh lên Zalo; chưa phát tin')),45000);})]);}
      finally {clearTimeout(timer);}
    };
  }
  const original = api.sendMessage;
  api.sendMessage = function (message, threadId, type, beforeSend) {
    return pace(async () => {
      if(beforeDispatch)await beforeDispatch();
      if (beforeSend) {
        try { await withDeadline(beforeSend, 20000, {notSent:true,label:'Final delivery check'}); }
        catch(error) { error.notSent=true; throw error; }
      }
      if(!onOutcome)return withDeadline(() => original.call(api, message, threadId, type), 45000);
      const attemptId=randomUUID(),check=observer?.begin(message,threadId,type??0);
      let response;
      try {
        response=await withDeadline(() => original.call(api, message, threadId, type), 45000);
        const count=typeof message==='object'&&message.attachments?(Array.isArray(message.attachments)?message.attachments.length:1):0;
        try{requireSendAcknowledgement(response,count);}
        catch(error){error.emptyResponse=true;throw error;}
        await onOutcome({id:attemptId,kind:'sent'});
        return response;
      }catch(error){
        const isLimited=/rate.?limit|quota|too many|429|giới hạn|thao tác quá nhiều|tạm khóa|vượt quá.*(request|yêu cầu|số lần)/i.test(String(error.message||error));
        if(uncertain(error)){
          const id=await observer?.receipt(check);
          if(id){await onOutcome({id:attemptId,kind:'sent'});return {message:{msgId:id},attachment:[]};}
        }
        const kind=isLimited?'limited':error.emptyResponse?'empty':uncertain(error)?'uncertain':'failed';
        await onOutcome({id:attemptId,kind,detail:((error.code!=null?'['+error.code+'] ':'')+String(error.message||error)).slice(0,500)});
        throw error;
      }finally{observer?.end(check);}
    });
  };
  return api;
}

function fetchWithDeadline(url,options={}) {
  return fetch(url,{...options,signal:options.signal?AbortSignal.any([options.signal,AbortSignal.timeout(45000)]):AbortSignal.timeout(45000)});
}
module.exports = { createSendPacer, installSendPacing, fetchWithDeadline };
