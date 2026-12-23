"use strict";
(()=>{
const el=id=>document.getElementById(id),api=(...args)=>window.facebookLocal(...args);
let plan=null,planContext=null,editingSchedule=false,submitting=false,loadingJobs=false;
const labels={queued:'Đang chờ',running:'Đang xử lý',waiting_web:'Chờ kết quả ChatGPT',done:'Đã tạo · chờ duyệt',needs_review:'Chưa đạt kiểm duyệt',error:'Lỗi',cancelled:'Đã hủy'};
const stages={write:'Biên soạn',solve:'Giải độc lập',review:'Kiểm duyệt',revise:'Sửa sau phản biện',render:'Xuất ảnh / tài liệu'};
function feedback(id,value,error=false){el(id).textContent=value;el(id).className=error?'error':'muted';}
function localToday(){return new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Ho_Chi_Minh',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());}
function monday(day){const d=new Date(day+'T12:00:00Z');d.setUTCDate(d.getUTCDate()-((d.getUTCDay()+6)%7));return d.toISOString().slice(0,10);}
function clearPlan(){plan=null;planContext=null;el('jobClearPlan').hidden=true;el('jobSavePlan').hidden=true;el('jobPlanLabel').textContent='Tài liệu độc lập. Kết quả lưu trên laptop để duyệt.';}
el('jobClearPlan').onclick=clearPlan;
const defaultRequest=()=>window.FacebookWorkflows.materialDefault;
window.openMaterialJob=async(saved,scope)=>{plan=saved;planContext={grade:saved.material_spec?.grade||scope?.grade||'',topic:saved.topic||scope?.topic||''};el('jobInstruction').value=window.FacebookWorkflows.materialRequest(saved);el('jobFiles').value='';el('jobClearPlan').hidden=false;el('jobSavePlan').hidden=false;el('jobPlanLabel').textContent='Liên kết lịch đăng '+saved.plan_date;el('planDialog').close();el('jobTab').click();};
async function submit(provider){
  const form=el('newMaterialJob');if(submitting||!form.reportValidity())return;
  if(provider==='save'&&!plan){feedback('newJobStatus','Mở bài Tặng tài liệu trong lịch để lưu cấu hình.',true);return;}
  submitting=true;const buttons=[...form.querySelectorAll('button')];buttons.forEach(b=>b.disabled=true);
  feedback('newJobStatus','Đang đưa yêu cầu vào hàng đợi...');
  try{
    const context=planContext||window.PersonalFacebookPlanner?.materialContext?.()||{};
    const spec={mode:'natural',grade:context.grade||'',topic:context.topic||'',instruction:el('jobInstruction').value.trim()||defaultRequest(),provider};
    const files=[...el('jobFiles').files];if(files.some(f=>f.size===0||f.size>20*1024*1024))throw Error('Tệp trống hoặc vượt 20 MB');
    let target=plan;
    if(files.length&&!target){const day=localToday(),week=await api('week?week='+monday(day)),type=week.types.find(t=>t.slug==='material');target=await api('plan',{type_id:type.id,plan_date:day,publish_time:'20:30',topic:spec.topic,instruction:spec.instruction,reference_links:'',status:'planned',material_spec:{mode:'natural',grade:spec.grade}});}
    if(target){const material_spec={mode:'natural',grade:spec.grade};target=await api('plan',{id:target.id,updated_at:target.updated_at,topic:spec.topic,instruction:spec.instruction,material_spec,status:'planned',auto_generate:provider==='save'});if(plan)plan=target;for(const file of files)await api('upload?plan='+encodeURIComponent(target.id)+'&name='+encodeURIComponent(file.name),file,true);spec.plan_id=target.id;}
    if(provider==='save'){el('jobFiles').value='';feedback('newJobStatus','Đã lưu yêu cầu tài liệu.');return;}
    const job=await api('job',spec);el('jobFiles').value='';feedback('newJobStatus','Đã nhận yêu cầu · '+labels[job.status]);await loadJobs();
  }catch(e){feedback('newJobStatus',e.message,true);}finally{submitting=false;buttons.forEach(b=>b.disabled=false);}
}
el('newMaterialJob').onsubmit=e=>{e.preventDefault();void submit('codex');};el('jobWeb').onclick=()=>submit('web');
el('jobSavePlan').onclick=()=>submit('save');
function action(row,label,handler){const b=document.createElement('button');b.type='button';b.className='secondary';b.textContent=label;b.onclick=async()=>{b.disabled=true;try{await handler();await loadJobs();}catch(e){feedback('jobsStatus',e.message,true);}finally{b.disabled=false;}};row.append(b);}
async function webDialog(job){const request=await api('web-prompt?id='+encodeURIComponent(job.id)),d=document.createElement('dialog');d.className='planner-dialog';const h=document.createElement('h2');h.textContent='ChatGPT · '+stages[job.stage];const p=document.createElement('p');p.textContent='Mở cuộc trò chuyện mới, gửi yêu cầu và các tài liệu được liệt kê. Sao chép JSON trả về và dán bên dưới. '+request.files.join(', ');const prompt=document.createElement('textarea');prompt.value=request.prompt;prompt.readOnly=true;prompt.rows=8;const link=document.createElement('a');link.href='https://chatgpt.com/';link.target='_blank';link.rel='noopener';link.className='button';link.textContent='Mở ChatGPT';const output=document.createElement('textarea');output.rows=8;output.placeholder='Dán JSON từ ChatGPT';const status=document.createElement('p');d.append(h,p,prompt,link);action(d,'Sao chép yêu cầu',()=>navigator.clipboard.writeText(prompt.value));d.append(output,status);action(d,'Nhận kết quả',async()=>{try{await api('job-web-result',{id:job.id,result:output.value});d.close();}catch(e){status.textContent=e.message;}});action(d,'Đóng',()=>d.close());d.addEventListener('close',()=>d.remove());document.body.append(d);d.showModal();}
async function loadJobs(){if(loadingJobs)return;loadingJobs=true;try{
  const {jobs,settings,warnings,weeklyWaiting=[]}=await api('jobs');if(!editingSchedule){el('aiEnabled').checked=settings.enabled;el('aiHour').value=settings.hour;el('aiStartDate').value=settings.start_date||localToday();}if(warnings?.length)feedback('aiScheduleStatus',warnings.join(' · '),true);
  el('jobList').replaceChildren();feedback('jobsStatus',jobs.length+' yêu cầu AI đã lưu trên laptop');
  for(const waiting of weeklyWaiting){const row=document.createElement('article');row.className='post';const h=document.createElement('h3');h.textContent=waiting.type+' · '+waiting.date;const p=document.createElement('p');p.textContent=waiting.error||(waiting.pending?'Đã lưu yêu cầu, đang chờ đến lượt xử lý.':'');p.className=waiting.error?'error':'muted';row.append(h,p);el('jobList').append(row);}
  for(const j of jobs){const row=document.createElement('article');row.className='post';const h=document.createElement('h3');h.textContent=j.topic||j.type.name;const p=document.createElement('p');const label=j.status==='done'?(j.plan_stale?'Yêu cầu đã đổi · cần tạo lại':({draft:'Đã tạo · chờ duyệt',approved:'Đã duyệt',published:'Đã đăng',cancelled:'Đã hủy bài'}[j.post_status]||'Đã tạo')):labels[j.status];p.textContent=label+' · '+stages[j.stage]+' · vòng '+j.cycle+' · '+(j.provider==='codex'?'Codex':'ChatGPT thủ công');row.append(h,p);
    if(j.error){const e=document.createElement('p');e.className='error';e.textContent=j.error;row.append(e);}if(j.review){const e=document.createElement('p');e.textContent='Kiểm duyệt '+j.review.score+'/100 · '+j.review.feedback;row.append(e);}
    if(j.status==='waiting_web')action(row,'Chuyển yêu cầu / nhận kết quả',()=>webDialog(j));if(['queued','running','waiting_web'].includes(j.status))action(row,'Hủy',()=>api('job-action',{id:j.id,action:'cancel'}));if(j.status==='error')action(row,'Thử lại',()=>api('job-action',{id:j.id,action:'retry'}));if(['error','needs_review','cancelled'].includes(j.status))action(row,'Tạo lại theo yêu cầu hiện tại',()=>api('job-action',{id:j.id,action:'regenerate'}));if(j.status==='done')action(row,'Xem bài',()=>window.openFacebookPost(j.post_id,j.post_status));el('jobList').append(row);
  }
}catch(e){feedback('jobsStatus',e.message,true);}finally{loadingJobs=false;}}
el('aiSchedule').onchange=()=>{editingSchedule=true;};el('aiSchedule').onsubmit=async e=>{e.preventDefault();try{await api('ai-settings',{enabled:el('aiEnabled').checked,hour:el('aiHour').value,start_date:el('aiStartDate').value});editingSchedule=false;feedback('aiScheduleStatus','Đã lưu lịch AI.');}catch(error){feedback('aiScheduleStatus',error.message,true);}};
el('refreshJobs').onclick=loadJobs;el('jobTab').addEventListener('click',()=>{void loadJobs();if(!el('jobInstruction').value)el('jobInstruction').value=defaultRequest();});setInterval(()=>{if(!el('jobsWorkspace').hidden&&!document.hidden)void loadJobs();},5000);clearPlan();
})();
