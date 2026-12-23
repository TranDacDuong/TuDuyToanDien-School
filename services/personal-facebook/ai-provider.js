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
async function generateCodexImage({question,illustration,workDir,feedback='',heading='Em có mắc lỗi này không?'}){
  const started=Date.now();
  const result=await runCodex({workDir,schema:{type:'object',properties:{image_path:{type:'string'},error:{type:'string'}},required:['image_path','error'],additionalProperties:false},prompt:[
    'Gọi công cụ tạo ảnh tích hợp image_gen để sinh trực tiếp một ảnh raster mới. Không dùng HTML, SVG, canvas, ảnh chụp từ mã, công cụ vẽ lập trình hoặc ảnh tải từ mạng. Trả đường dẫn tuyệt đối của ảnh thật vừa được công cụ lưu vào generated_images. Nếu công cụ không khả dụng, để image_path trống và ghi lỗi.',
    illustration?'Tạo ảnh vuông minh họa khoa học/Toán học rõ ràng, thực tế, dễ hiểu khi xem trên điện thoại. Tập trung vào một hiện tượng hoặc ứng dụng, hình ảnh đẹp nhưng giản dị, tối đa vài nhãn ngắn nếu cần. Tránh chữ dài, biểu đồ số liệu tự bịa, chi tiết kỹ thuật sai, logo và ảnh mang tính giả mạo tư liệu. Đây là minh họa AI, không giả danh ảnh chụp từ bài nguồn.':'Thiết kế ảnh vuông, nền trắng trơn, chữ đen, kiểu chữ rõ ràng, khoảng trắng rộng. Chỉ có dòng nhỏ '+JSON.stringify(heading)+' và nguyên văn đề bài bên dưới, trình bày công thức đúng ký hiệu toán học. Không thêm màu sắc, họa tiết, logo, đáp án, lời giải hoặc gợi ý.',
    illustration?'Nội dung đã kiểm chứng và mô tả ảnh: '+JSON.stringify(illustration):'Đề bài chính xác (LaTeX phải được hiển thị thành công thức, không in mã LaTeX): '+JSON.stringify(question),
    feedback?'Sửa lỗi ảnh trước: '+feedback:''
  ].filter(Boolean).join('\n\n')});
  if(!result.image_path||!path.isAbsolute(result.image_path))throw Error('ChatGPT chưa tạo được ảnh: '+(result.error||'Không nhận được đường dẫn ảnh'));
  const base=fs.realpathSync(path.join(process.env.CODEX_HOME||path.join(process.env.USERPROFILE||require('node:os').homedir(),'.codex'),'generated_images'));
  const source=fs.realpathSync(result.image_path),relative=path.relative(base,source),stat=fs.statSync(source);
  if(!relative||relative.startsWith('..'+path.sep)||path.isAbsolute(relative)||!stat.isFile()||stat.mtimeMs<started-2000||stat.size<=0||stat.size>20*1024*1024)throw Error('Không xác minh được ảnh mới do công cụ tạo ảnh lưu.');
  const bytes=fs.readFileSync(source);let ext;
  if(bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))ext='.png';
  else if(bytes[0]===255&&bytes[1]===216&&bytes[2]===255)ext='.jpg';
  else if(bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP')ext='.webp';
  else throw Error('Công cụ chưa trả ảnh PNG, JPEG hoặc WebP hợp lệ.');
  const output=path.join(workDir,'generated'+ext);fs.copyFileSync(source,output);return output;
}
module.exports={runCodex,findCodex,generateCodexImage};
