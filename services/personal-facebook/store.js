"use strict";
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const templates = require('./templates');
const workflows = require('../../personal-facebook-workflows');
const shared = new Set(['material','mistake','challenge','curiosity','recap']);
const tables = ['types','slots','plans','weeks','attachments','posts','jobs'];
const today = () => new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Ho_Chi_Minh',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
function addDays(day, n) { const d=new Date(day+'T12:00:00Z'); d.setUTCDate(d.getUTCDate()+n); return d.toISOString().slice(0,10); }
function monday(day) { return addDays(day,-((new Date(day+'T12:00:00Z').getUTCDay()+6)%7)); }
function validDate(day) { return /^\d{4}-\d{2}-\d{2}$/.test(day)&&Number.isFinite(Date.parse(day))&&addDays(day,0)===day; }
function assert(condition,message) { if (!condition) throw Error(message); }
const fields = (source,keys) => Object.fromEntries(keys.filter(k=>Object.hasOwn(source,k)).map(k=>[k,source[k]]));
const normalize = s => String(s||'').normalize('NFD').replace(/\p{Diacritic}/gu,'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
const genericLesson = name => /^(on\s+(tap|thi|kiem tra)|kiem tra|thi |chua bai|tong on)/i.test(normalize(name));
function updatedVersion(old){return new Date(Math.max(Date.now(),(Date.parse(old)||0)+1)).toISOString();}
function createStore(root) {
  fs.mkdirSync(root,{recursive:true});
  const files=path.join(root,'files'); fs.mkdirSync(files,{recursive:true});
  const db=new DatabaseSync(path.join(root,'editorial.sqlite'));
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL)');
  for(const t of tables) db.exec(`CREATE TABLE IF NOT EXISTS ${t}(id TEXT PRIMARY KEY, data TEXT NOT NULL CHECK(json_valid(data)))`);
  const all=t=>db.prepare(`SELECT data FROM ${t}`).all().map(r=>JSON.parse(r.data));
  const get=(t,id)=>{const r=db.prepare(`SELECT data FROM ${t} WHERE id=?`).get(id);return r&&JSON.parse(r.data);};
  const put=(t,obj)=>{db.prepare(`INSERT INTO ${t}(id,data) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data`).run(obj.id,JSON.stringify(obj));return obj;};
  const remove=(t,id)=>db.prepare(`DELETE FROM ${t} WHERE id=?`).run(id);
  function tx(fn){if(db.isTransaction)return fn();db.exec('BEGIN IMMEDIATE');try{const value=fn();db.exec('COMMIT');return value;}catch(e){db.exec('ROLLBACK');throw e;}}
  function seed(){tx(()=>{
    for(const template of templates) if(!all('types').some(t=>t.slug===template.slug)) put('types',{id:randomUUID(),...template});
    for(let i=0;i<7;i++) if(!all('slots').some(s=>s.weekday===i+1)) put('slots',{id:randomUUID(),weekday:i+1,type_id:all('types').find(t=>t.slug===templates[i].slug).id,publish_time:'12:00',enabled:true});
  });}
  function migrate(data){tx(()=>{
    for(const t of templates){const old=data.types.find(x=>x.slug===t.slug);if(old)put('types',{...old,...t,id:old.id,active:old.active});}
    for(const t of data.types)if(!get('types',t.id))put('types',t);
    for(const s of data.slots)put('slots',{...s,publish_time:s.publish_time.startsWith('19:30')?'12:00':s.publish_time});
    for(const p of data.plans)put('plans',{...p,publish_time:p.slot_id&&p.publish_time.startsWith('19:30')?'12:00':p.publish_time});
    for(const p of data.posts)put('posts',p);
  });seed();}
  function ensureWeek(day,lessons=[]){
    assert(validDate(day)&&monday(day)===day,'Ngày đầu tuần không hợp lệ');
    return tx(()=>{
      let scope=get('weeks',day);
      if(!scope||(!scope.manual&&(!scope.topic||genericLesson(scope.topic)))){
        const used=new Set(all('weeks').map(w=>normalize(w.grade+' '+w.topic)));
        const eligible=lessons.filter(l=>l.session_date<=today()&&l.session_date<addDays(day,7)&&!genericLesson(l.lesson_name));
        const lesson=eligible.find(l=>!used.has(normalize(l.grade+' '+l.lesson_name)));
        scope={id:day,topic:lesson?.lesson_name||'',grade:lesson?.grade||'',lesson_date:lesson?.session_date||'',lesson_id:lesson?.session_id||'',manual:false};put('weeks',scope);
      }
      for(const slot of all('slots')){
        const type=get('types',slot.type_id),date=addDays(day,slot.weekday-1);
        if(!slot.enabled||!type?.active||all('plans').some(p=>p.slot_id===slot.id&&p.plan_date===date))continue;
        put('plans',{id:randomUUID(),slot_id:slot.id,plan_date:date,publish_time:slot.publish_time,type_id:type.id,topic:'',instruction:'',reference_links:'',status:'planned',updated_at:new Date().toISOString()});
      }
      const items=all('plans').filter(p=>p.plan_date>=day&&p.plan_date<=addDays(day,6)).sort((a,b)=>a.publish_time.localeCompare(b.publish_time));
      return {scope,types:all('types').sort((a,b)=>a.name.localeCompare(b.name,'vi')),slots:all('slots').sort((a,b)=>a.weekday-b.weekday),items,attachments:all('attachments').filter(a=>items.some(p=>p.id===a.plan_id))};
    });
  }
  function savePlan(input){const old=input.id&&get('plans',input.id);assert(!input.id||old,'Không tìm thấy bài');assert(!old||old.updated_at===input.updated_at,'Bài đã thay đổi. Hãy mở lại.');
    const p={...old,...fields(input,['type_id','plan_date','publish_time','topic','instruction','reference_links','status','material_spec','editorial_details','auto_generate']),id:old?.id||randomUUID(),updated_at:updatedVersion(old?.updated_at)};
    assert(validDate(p.plan_date)&&/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(p.publish_time)&&get('types',p.type_id),'Ngày, giờ hoặc loại bài không hợp lệ');
    assert(!old?.slot_id||p.plan_date===old.plan_date,'Không thể đổi ngày của lịch cố định');
    p.editorial_details=workflows.sanitize(get('types',p.type_id).slug,p.editorial_details);
    assert(['planned','prepared','cancelled'].includes(p.status),'Trạng thái không hợp lệ');
    const changed=old&&(['type_id','topic','instruction','reference_links','material_spec'].some(key=>JSON.stringify(old[key]??'')!==JSON.stringify(p[key]??''))||JSON.stringify(workflows.sanitize(get('types',old.type_id)?.slug,old.editorial_details))!==JSON.stringify(p.editorial_details));
    return tx(()=>{if(changed||p.status==='cancelled'||old?.publish_time!==p.publish_time)p.weekly_pending=false;put('plans',p);if(changed||p.status==='cancelled')invalidateMaterialDependents(p);if(old){for(const post of all('posts').filter(post=>post.plan_id===p.id&&['draft','approved'].includes(post.status))){if(p.status==='cancelled')put('posts',{...post,status:'cancelled',plan_stale:true,updated_at:updatedVersion(post.updated_at)});else if(changed)put('posts',{...post,status:'draft',plan_stale:true,updated_at:updatedVersion(post.updated_at)});else if(p.plan_date!==old.plan_date||p.publish_time!==old.publish_time)put('posts',{...post,scheduled_at:`${p.plan_date}T${p.publish_time.slice(0,5)}:00+07:00`,updated_at:updatedVersion(post.updated_at)});}}return p;});}
  function saveType(input){const old=input.id&&get('types',input.id);assert(!input.id||old,'Không tìm thấy loại bài');assert(typeof input.name==='string'&&input.name.trim(),'Cần tên loại bài');return put('types',{...old,...fields(input,['name','description','output_format','source_guide','generation_prompt','review_prompt','color','active']),id:old?.id||randomUUID(),slug:old?.slug||randomUUID()});}
  function saveSlots(list){return tx(()=>list.map(input=>{const old=get('slots',input.id);assert(old&&get('types',input.type_id)&&/^([01]\d|2[0-3]):[0-5]\d$/.test(input.publish_time),'Lịch mẫu không hợp lệ');return put('slots',{...old,...fields(input,['type_id','publish_time','enabled'])});}));}
  function saveScope(input){assert(validDate(input.id)&&monday(input.id)===input.id,'Tuần không hợp lệ');const old=get('weeks',input.id);assert(old,'Không tìm thấy tuần');const scope={...old,topic:String(input.topic||'').trim(),grade:String(input.grade||'').trim(),manual:true};return tx(()=>{put('weeks',scope);if(scope.topic!==old.topic||scope.grade!==old.grade){const plans=all('plans').filter(p=>monday(p.plan_date)===scope.id&&shared.has(get('types',p.type_id)?.slug));const ids=new Set(plans.map(p=>p.id));for(const p of plans)if(p.weekly_pending)put('plans',{...p,weekly_pending:false});for(const p of all('posts').filter(p=>ids.has(p.plan_id)&&['draft','approved'].includes(p.status)))put('posts',{...p,status:'draft',plan_stale:true,updated_at:updatedVersion(p.updated_at)});}return scope;});}
  function saveWeekly(input){
    const old=get('weeks',input.id);
    assert(old&&old.topic===input.previous_topic&&old.grade===input.previous_grade,'Chuyên đề đã thay đổi. Hãy tải lại tuần.');
    assert(/^(6|7|8|9|10|11|12)$/.test(String(input.grade))&&String(input.topic||'').trim(),'Cần chọn khối và nhập chuyên đề.');
    assert(Array.isArray(input.plans)&&input.plans.length<=7&&new Set(input.plans.map(p=>p.id)).size===input.plans.length,'Danh sách bài trong tuần không hợp lệ.');
    return tx(()=>{
      const scope=saveScope(input),saved=[];
      for(const change of input.plans){
        const p=get('plans',change.id),type=p&&get('types',p.type_id);
        assert(p?.slot_id&&monday(p.plan_date)===scope.id&&type?.active,'Bài không thuộc lịch tuần đang sửa.');
        assert(!all('posts').some(post=>post.plan_id===p.id&&post.status==='published'),'Bài đã đăng. Hãy tải lại tuần.');
        assert(p.updated_at===change.updated_at,'Bài đã thay đổi. Hãy tải lại tuần.');
        const material_spec=type.slug==='material'?(change.material_spec?.mode==='natural'?{mode:'natural'}:{...change.material_spec,grade:scope.grade}):p.material_spec;
        if(type.slug==='material'&&material_spec.mode!=='natural')assert(Number.isInteger(material_spec.count)&&material_spec.count>=3&&material_spec.count<=20&&Number.isInteger(material_spec.duration)&&material_spec.duration>=15&&material_spec.duration<=180,'Số câu hoặc thời lượng tài liệu không hợp lệ.');
        const plan=savePlan({id:p.id,updated_at:p.updated_at,instruction:String(change.instruction||'').trim(),reference_links:String(change.reference_links||'').trim(),topic:shared.has(type.slug)?'':String(change.topic||'').trim(),publish_time:change.publish_time,editorial_details:change.editorial_details,material_spec,status:change.selected?'planned':p.status});
        saved.push(put('plans',{...plan,auto_generate:false,weekly_selected:change.selected===true,weekly_pending:change.selected===true,weekly_error:''}));
      }
      return {scope,plans:saved};
    });
  }
  function invalidateMaterialDependents(plan){
    if(get('types',plan.type_id)?.slug!=='material'||plan.plan_date!==addDays(monday(plan.plan_date),1))return;
    const related=new Set(all('plans').filter(p=>monday(p.plan_date)===monday(plan.plan_date)&&['mistake','challenge','recap'].includes(get('types',p.type_id)?.slug)).map(p=>p.id));
    for(const p of all('posts').filter(p=>related.has(p.plan_id)&&['draft','approved'].includes(p.status)))put('posts',{...p,status:'draft',plan_stale:true,updated_at:updatedVersion(p.updated_at)});
  }
  function attach(planId,name,mime,buffer,id=randomUUID()){
    assert(get('plans',planId),'Không tìm thấy bài');assert(buffer.length>0&&buffer.length<=20*1024*1024,'Tệp vượt giới hạn');
    assert(/^[a-f0-9-]{36}$/i.test(id)&&/\.(pdf|docx?|jpe?g|png|webp|txt)$/i.test(name),'Tệp không hợp lệ');
    const same=all('attachments').find(a=>a.plan_id===planId&&a.file_name===path.basename(name)&&a.file_size===buffer.length&&fs.existsSync(path.join(files,a.id))&&fs.readFileSync(path.join(files,a.id)).equals(buffer));if(same)return same;
    const dest=path.join(files,id);fs.writeFileSync(dest,buffer,{flag:'wx'});
    try{return tx(()=>{const a=put('attachments',{id,plan_id:planId,file_name:path.basename(name),mime_type:mime,file_size:buffer.length,created_at:new Date().toISOString()});markPlanStale(planId);return a;});}catch(e){fs.unlinkSync(dest);throw e;}
  }
  function markPlanStale(planId){const plan=get('plans',planId);if(plan?.weekly_pending)put('plans',{...plan,weekly_pending:false});if(plan)invalidateMaterialDependents(plan);for(const p of all('posts').filter(p=>p.plan_id===planId&&['draft','approved'].includes(p.status)))put('posts',{...p,status:'draft',plan_stale:true,updated_at:updatedVersion(p.updated_at)});}
  function removeAttachment(id){const a=get('attachments',id);assert(a,'Không tìm thấy tài liệu');tx(()=>{remove('attachments',id);markPlanStale(a.plan_id);});const file=path.join(files,id);if(/^[a-f0-9-]{36}$/i.test(id)&&fs.existsSync(file))fs.unlinkSync(file);}
  function historyPosts(){return all('posts').filter(p=>p.status!=='cancelled'&&!p.plan_stale).map(p=>({...fields(p,['title','category','content','status','scheduled_at','published_url','reference_links','author','image_note','quote','question']),questions:p.material_source?.questions?.map(q=>q.question_text)||[]}));}
  function tuesdayMaterial(plan){
    const week=monday(plan.plan_date);
    const material=all('plans').filter(p=>p.plan_date===addDays(week,1)&&get('types',p.type_id)?.slug==='material'&&p.status!=='cancelled').sort((a,b)=>Number(Boolean(b.slot_id))-Number(Boolean(a.slot_id))||String(b.updated_at).localeCompare(String(a.updated_at)))[0];
    const materialPost=material&&all('posts').filter(p=>p.plan_id===material.id&&p.status!=='cancelled'&&!p.plan_stale&&p.material_source).sort((a,b)=>String(b.created_at).localeCompare(String(a.created_at)))[0];
    return {material,materialPost};
  }
  function history(plan){
    assert(plan,'Không tìm thấy kế hoạch');const t=get('types',plan.type_id),week=monday(plan.plan_date),scope=get('weeks',week);
    const {material,materialPost}=tuesdayMaterial(plan);
    return {scope:shared.has(t?.slug)?scope:null,tuesday:material?{topic:materialPost?.material_source?.topic||material.topic||scope?.topic,grade:materialPost?.material_source?.grade||scope?.grade,instruction:material.instruction,reference_links:material.reference_links,files:all('attachments').filter(a=>a.plan_id===material.id).map(a=>a.file_name),questions:materialPost?.material_source?.questions||[]}:null,posts:historyPosts(),plans:all('plans').filter(p=>p.id!==plan.id&&p.status!=='cancelled'&&p.topic).map(p=>({topic:p.topic,date:p.plan_date,type:get('types',p.type_id)?.name}))};
  }
  function savePost(input){
    const old=input.id&&get('posts',input.id);assert(!input.id||old,'Không tìm thấy bài');assert(!old||old.updated_at===input.updated_at,'Bài đã thay đổi. Hãy tải lại.');
    assert(!old||old.status!=='published','Bài đã đăng được lưu làm lịch sử.');
    const p={...old,...fields(input,['title','category','content','reference_links','author','image_note','scheduled_at','published_url','status']),id:old?.id||randomUUID(),kind:old?.kind||'post',created_at:old?.created_at||new Date().toISOString(),updated_at:updatedVersion(old?.updated_at)};
    assert(p.title?.trim()&&p.content?.trim(),'Cần tiêu đề và nội dung');assert(['draft','approved','published','cancelled'].includes(p.status),'Trạng thái không hợp lệ');
    if(p.category==='Kiến thức thú vị'&&['approved','published'].includes(p.status))assert(!workflows.containsLatex(p.content),'Caption còn mã LaTeX. Hãy chỉnh công thức thành văn bản dễ đọc trước khi duyệt.');
    if(p.plan_stale&&['approved','published'].includes(p.status))throw Error('Yêu cầu trong lịch đã thay đổi. Hãy tạo bài mới theo yêu cầu hiện tại.');
    if(p.status==='published'){const url=new URL(p.published_url);assert(url.protocol==='https:'&&/^(www\.|m\.|web\.)?facebook\.com$/.test(url.hostname)&&url.pathname!=='/','Cần link bài viết Facebook hợp lệ');assert(!old||old.status==='approved','Cần duyệt trước khi xác nhận đăng');p.published_at=new Date().toISOString();}
    const edited=old&&['title','category','content','reference_links','author','image_note'].some(key=>String(old[key]||'')!==String(p[key]||''));
    if(edited&&['approved','published'].includes(p.status))throw Error('Nội dung thay đổi, hãy lưu nháp trước khi duyệt.');
    if(edited&&old.review_score){p.review_stale=true;p.review_edited_at=p.updated_at;}
    if(old?.status==='cancelled'&&p.status==='approved')throw Error('Khôi phục bài về nháp trước khi duyệt.');
    return put('posts',p);
  }
  return {db,files,all,get,put,remove,tx,seed,migrate,ensureWeek,savePlan,saveType,saveSlots,saveScope,saveWeekly,savePost,attach,removeAttachment,history,historyPosts,tuesdayMaterial};
}
module.exports={createStore,today,monday,addDays};
