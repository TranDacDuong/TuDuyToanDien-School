'use strict';
const SAFE_RETRY = '[retryable:not-sent] ';
function uncertain(error) {
  if (error?.notSent === true) return false;
  return error?.deliveryUncertain === true || /uncertain|timeout|timed out|network|fetch failed|econn|socket|connection|abort|reset|no.*message.*id|missing.*message/i.test(String(error?.message || error));
}
function failureDetail(error) {
  const message = String(error?.message || error);
  if(error?.deferred)return ('[deferred:sender] '+message).slice(0,500);
  return ((uncertain(error) ? '' : SAFE_RETRY) + message).slice(0, 500);
}
async function withDeadline(operation, ms, { notSent = false, label = 'Zalo send' } = {}) {
  let timer;
  try {
    return await Promise.race([Promise.resolve().then(operation), new Promise((_, reject) => {
      timer = setTimeout(() => {const error = new Error(`${label} timeout (${ms}ms)`);error.notSent = notSent;error.deliveryUncertain = !notSent;reject(error);}, ms);
    })]);
  } finally { clearTimeout(timer); }
}
async function prepareWithDeadline(operation, ms = 90000) {
  let expired = false;
  try { return await withDeadline(async () => {
    const result = await operation();
    if (expired) {await result?.cleanup?.();throw new Error('Preparation completed after deadline');}
    return result;
  }, ms, {notSent:true,label:'Media preparation'}); }
  catch (error) {expired=true;error.notSent=true;throw error;}
}
module.exports = { SAFE_RETRY, uncertain, failureDetail, withDeadline, prepareWithDeadline };
