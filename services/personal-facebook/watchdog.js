"use strict";
const fs=require('node:fs');
const path=require('node:path');
const {spawn}=require('node:child_process');
const root=path.join(process.env.LOCALAPPDATA,'MindUp','FacebookStudio','local-editorial');
(async()=>{
  try{const response=await fetch('http://127.0.0.1:17390/health',{signal:AbortSignal.timeout(3000)});if((await response.json()).app==='MindUp Facebook Local')return;}catch{}
  fs.mkdirSync(root,{recursive:true});
  const out=fs.openSync(path.join(root,'server-output.log'),'a'),err=fs.openSync(path.join(root,'server-error.log'),'a');
  const child=spawn(process.execPath,[path.join(__dirname,'server.js')],{cwd:__dirname,detached:true,windowsHide:true,stdio:['ignore',out,err]});
  child.unref();fs.closeSync(out);fs.closeSync(err);
})().catch(e=>{console.error(e.message);process.exitCode=1;});
