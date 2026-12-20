"use strict";
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const T=require('../../personal-facebook-transport');
test('encrypted request and response framing works for large files in either direction',async()=>{
  const laptop=await T.keyPair(),phone=await T.keyPair();
  const sender=await T.secret(phone.privateKey,laptop.publicKey),receiver=await T.secret(laptop.privateKey,phone.publicKey);
  const value={body:T.b64(crypto.getRandomValues(new Uint8Array(60000))).repeat(8),endpoint:'upload?plan=test',jwt:'test'};
  const meta={session:randomUUID(),id:randomUUID(),direction:'request',publicKey:phone.publicKey};
  const frames=[];for await(const frame of T.frames(value,sender,meta))frames.push(frame);
  assert.ok(frames.length>1);assert.ok(frames.every(f=>T.valid(f,'request')));
  const assembly=T.assembly(frames.length);let result;for(const frame of frames.reverse()){const v=T.add(assembly,frame.index,await T.decrypt(frame,receiver));if(v)result=v;}
  assert.deepEqual(result,value);assert.equal(T.add(assembly,frames[0].index,await T.decrypt(frames[0],receiver)),null);
  await assert.rejects(T.decrypt({...frames[0],id:randomUUID()},receiver));
  const other=await T.keyPair();await assert.rejects(T.decrypt(frames[0],await T.secret(other.privateKey,laptop.publicKey)));
});
