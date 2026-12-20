/* Common encrypted framing used by the browser and the registered laptop. */
(function(root,factory){const value=factory();if(typeof module==='object'&&module.exports)module.exports=value;else root.FacebookTransport=value;})(globalThis,function(){
"use strict";
const CHUNK=120*1024,MAX_BYTES=32*1024*1024,MAX_FRAMES=Math.ceil(MAX_BYTES/CHUNK);
const encoder=new TextEncoder(),decoder=new TextDecoder('utf-8',{fatal:true});
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function b64(bytes){let value='';for(let i=0;i<bytes.length;i+=0x8000)value+=String.fromCharCode(...bytes.subarray(i,i+0x8000));return btoa(value);}
function unb64(value){if(typeof value!=='string')throw Error('Dữ liệu không hợp lệ');const raw=atob(value);return Uint8Array.from(raw,c=>c.charCodeAt(0));}
async function keyPair(){const pair=await crypto.subtle.generateKey({name:'ECDH',namedCurve:'P-256'},false,['deriveKey']);const publicKey=b64(new Uint8Array(await crypto.subtle.exportKey('raw',pair.publicKey)));return {privateKey:pair.privateKey,publicKey};}
async function secret(privateKey,publicKey){const key=await crypto.subtle.importKey('raw',unb64(publicKey),{name:'ECDH',namedCurve:'P-256'},false,[]);return crypto.subtle.deriveKey({name:'ECDH',public:key},privateKey,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);}
function aad(frame){return encoder.encode(JSON.stringify(['mindup-facebook-v1',frame.session,frame.id,frame.direction,frame.index,frame.total,frame.publicKey]));}
function valid(frame,direction){return frame&&frame.direction===direction&&uuid.test(frame.session)&&uuid.test(frame.id)&&typeof frame.publicKey==='string'&&frame.publicKey.length===88&&Number.isInteger(frame.total)&&frame.total>=1&&frame.total<=MAX_FRAMES&&Number.isInteger(frame.index)&&frame.index>=0&&frame.index<frame.total&&typeof frame.iv==='string'&&frame.iv.length===16&&typeof frame.data==='string'&&frame.data.length<=Math.ceil((CHUNK+16)/3)*4;}
async function* frames(value,key,meta){const bytes=encoder.encode(JSON.stringify(value));if(bytes.length>MAX_BYTES)throw Error('Dữ liệu vượt giới hạn truyền từ xa');const total=Math.max(1,Math.ceil(bytes.length/CHUNK));for(let index=0;index<total;index++){const iv=crypto.getRandomValues(new Uint8Array(12));const frame={...meta,index,total};const data=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad(frame)},key,bytes.subarray(index*CHUNK,(index+1)*CHUNK));yield {...frame,iv:b64(iv),data:b64(new Uint8Array(data))};}}
async function decrypt(frame,key){return new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:unb64(frame.iv),additionalData:aad(frame)},key,unb64(frame.data)));}
function assembly(total){return {total,parts:new Map(),size:0,created:Date.now()};}
function add(assembly,index,bytes){if(assembly.parts.has(index))return null;assembly.parts.set(index,bytes);assembly.size+=bytes.length;if(assembly.size>MAX_BYTES)throw Error('Dữ liệu vượt giới hạn');if(assembly.parts.size!==assembly.total)return null;const buffer=new Uint8Array(assembly.size);let offset=0;for(let i=0;i<assembly.total;i++){const part=assembly.parts.get(i);buffer.set(part,offset);offset+=part.length;}return JSON.parse(decoder.decode(buffer));}
return {CHUNK,MAX_BYTES,MAX_FRAMES,b64,unb64,keyPair,secret,frames,valid,decrypt,assembly,add};
});
