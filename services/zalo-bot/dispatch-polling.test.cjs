const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const {nextDispatchDelay}=require('./dispatch-polling');
test('idle tuition must never put the shared campaign queue to sleep for an hour',()=>{
 for(const retryAfterMs of [3600000,10000,undefined])assert.equal(nextDispatchDelay({retryAfterMs}),10000);
 assert.equal(nextDispatchDelay({yieldUnifiedTurn:true}),500);
 assert.equal(nextDispatchDelay({sharedRetryMs:3600000,subscribed:true}),3600000);
 assert.equal(nextDispatchDelay({sharedRetryMs:3600000,subscribed:false}),120000);
 assert.equal(nextDispatchDelay({sharedRetryMs:3600000,tuitionRetryMs:10000,subscribed:true}),10000);
 assert.equal(nextDispatchDelay({sharedRetryMs:300000,subscribed:true}),300000);
 const server=fs.readFileSync(require.resolve('./server.js'),'utf8');
 assert.doesNotMatch(server,/Number\(tuition\.retryAfterMs\)/);
});
