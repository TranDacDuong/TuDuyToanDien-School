"use strict";
const fs=require('node:fs');
const path=require('node:path');
const {spawn}=require('node:child_process');
function findCodex(){
  const base=path.join(process.env.LOCALAPPDATA,'OpenAI','Codex','bin');
  if(fs.existsSync(base)){
    const paths=fs.readdirSync(base).map(dir=>path.join(base,dir,'codex.exe')).filter(f=>fs.existsSync(f)).sort((a,b)=>fs.statSync(b).mtimeMs-fs.statSync(a).mtimeMs);
    if(paths.length)return paths[0];
  }
  return 'codex.exe';
}
async function runCodex({prompt,schema,workDir,images=[],search=false}){
  fs.mkdirSync(workDir,{recursive:true});
  const schemaPath=path.join(workDir,'schema.json'),resultPath=path.join(workDir,'result.json');
  fs.writeFileSync(schemaPath,JSON.stringify(schema));
  if(fs.existsSync(resultPath))fs.unlinkSync(resultPath);
  const args=[...(search?['--search']:[]),'exec','--cd',workDir,'--skip-git-repo-check','--ephemeral','--ignore-user-config','--no-subagents','--sandbox','read-only','--color','never','--output-schema',schemaPath,'--output-last-message',resultPath];
  for(const image of images)args.push('--image',image);
  args.push('-');
  await new Promise((resolve,reject)=>{
    const child=spawn(findCodex(),args,{cwd:workDir,windowsHide:true,stdio:['pipe','ignore','pipe']});
    let err='';
    const timeout=setTimeout(()=>{child.kill();reject(Error('Codex không trả kết quả trong 8 phút.'))},480000);
    child.stderr.on('data',chunk=>{err=(err+chunk.toString()).slice(-4000)});
    child.stdin.on('error',()=>{});
    child.once('error',error=>{clearTimeout(timeout);reject(error)});
    child.once('close',code=>{clearTimeout(timeout);if(code===0)resolve();else reject(Error('Codex lỗi '+code+' '+(err.match(/(?:ERROR|error):[^\r\n]*/)?.[0]||'Kiểm tra đăng nhập hoặc giới hạn sử dụng.')))});
    child.stdin.end(prompt);
  });
  return JSON.parse(fs.readFileSync(resultPath,'utf8'));
}
module.exports={runCodex,findCodex};
