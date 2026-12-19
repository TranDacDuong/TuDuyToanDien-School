begin;
alter table public.personal_facebook_posts
 add column if not exists material_source jsonb,
 add column if not exists material_ready boolean not null default false;
create table if not exists public.personal_facebook_material_files (
 post_id uuid primary key references public.personal_facebook_posts(id) on delete cascade,
 pdf_data text not null check (length(pdf_data) <= 4000000 and pdf_data ~ '^data:application/pdf;base64,[A-Za-z0-9+/=]+$'),
 updated_at timestamptz not null default now()
);
alter table public.personal_facebook_material_files enable row level security;
revoke all on public.personal_facebook_material_files from public,anon,authenticated;
grant select on public.personal_facebook_material_files to authenticated;
drop policy if exists personal_facebook_material_read on public.personal_facebook_material_files;
create policy personal_facebook_material_read on public.personal_facebook_material_files for select to authenticated
 using(exists(select 1 from public.personal_facebook_posts p join public.users u on u.id=p.owner_id
 where p.id=post_id and p.owner_id=auth.uid() and u.role::text='admin'));

create or replace function public.personal_facebook_material_owner(p_token text)
returns uuid language sql security definer stable set search_path = '' as $$
 select case when p_token is not null then public.personal_facebook_studio_owner(p_token)
 else (select id from public.users where id=auth.uid() and role::text='admin') end
$$;
revoke all on function public.personal_facebook_material_owner(text) from public,anon,authenticated;

create or replace function public.personal_facebook_material_topics(p_token text default null,p_min integer default 5)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
 if public.personal_facebook_material_owner(p_token) is null then raise exception 'Không có quyền'; end if;
 return coalesce((select jsonb_agg(to_jsonb(x) order by x.grade,x.topic) from (
 select t.id,t.name as topic,s.name as subject,g.name as grade,count(*) as question_count
 from public.question_bank q join public.topics t on t.id=q.topic_id join public.subjects s on s.id=t.subject_id join public.grades g on g.id=s.grade_id
 where lower(s.name) like '%toán%' and coalesce(q.hidden,false)=false and q.answer_status='reviewed'
 and coalesce(q.word_import_review_status,'reviewed') not in ('pending','needs_attention')
 and coalesce(q.difficulty,0)>=p_min and length(trim(coalesce(q.question_text,'')))>15
 and nullif(q.question_img,'') is null and q.question_text not like '%[[WIMG:%' and q.question_text not like '%[[WTABLE:%'
 and q.question_type::text in ('essay','short_answer')
 group by t.id,t.name,s.name,g.name having count(*)>=1
 ) x),'[]'::jsonb);
end;
$$;
revoke all on function public.personal_facebook_material_topics(text,integer) from public;
grant execute on function public.personal_facebook_material_topics(text,integer) to anon,authenticated;

create or replace function public.personal_facebook_material_create(p_token text,p_topic uuid,p_count integer,p_min integer,p_scheduled timestamptz,p_instruction text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare v_owner uuid:=public.personal_facebook_material_owner(p_token); v_source jsonb; v_questions jsonb; v_topic record; v_post public.personal_facebook_posts;
begin
 if v_owner is null then raise exception 'Không có quyền'; end if;
 if p_count not between 3 and 12 or p_min not between 1 and 10 then raise exception 'Số câu hoặc độ khó không hợp lệ'; end if;
 select t.id,t.name as topic,s.name as subject,g.name as grade into v_topic from public.topics t join public.subjects s on s.id=t.subject_id join public.grades g on g.id=s.grade_id where t.id=p_topic and lower(s.name) like '%toán%';
 if not found then raise exception 'Chuyên đề Toán không hợp lệ'; end if;
 select jsonb_agg(to_jsonb(x)) into v_questions from (
 select q.id,q.question_text,q.question_type::text as question_type,q.difficulty,q.answer,q.answer_text
 from public.question_bank q where q.topic_id=p_topic and coalesce(q.hidden,false)=false and q.answer_status='reviewed'
 and coalesce(q.word_import_review_status,'reviewed') not in ('pending','needs_attention')
 and coalesce(q.difficulty,0)>=p_min and length(trim(coalesce(q.question_text,'')))>15
 and nullif(q.question_img,'') is null and q.question_text not like '%[[WIMG:%' and q.question_text not like '%[[WTABLE:%'
 and q.question_type::text in ('essay','short_answer')
 order by q.difficulty asc,q.id limit p_count
 ) x;
 if coalesce(jsonb_array_length(v_questions),0)<p_count then raise exception 'Chuyên đề không đủ câu hỏi đã kiểm duyệt theo độ khó đã chọn'; end if;
 v_source:=jsonb_build_object('topic_id',v_topic.id,'topic',v_topic.topic,'subject',v_topic.subject,'grade',v_topic.grade,'questions',v_questions,'selected_at',now());
 insert into public.personal_facebook_posts(owner_id,title,category,content,scheduled_at,material_source,revision_status,revision_instruction,review_note)
 values(v_owner,v_topic.grade||' · '||v_topic.topic,'Bộ bài tập theo chương trình','Đang chuẩn bị phiếu bài tập từ ngân hàng MindUp.',p_scheduled,v_source,'queued',left(coalesce(p_instruction,''),3000),'Đang chờ Codex kiểm tra tài liệu và viết caption.')
 returning * into v_post;
 return to_jsonb(v_post);
end;
$$;
revoke all on function public.personal_facebook_material_create(text,uuid,integer,integer,timestamptz,text) from public;
grant execute on function public.personal_facebook_material_create(text,uuid,integer,integer,timestamptz,text) to anon,authenticated;

create or replace function public.personal_facebook_material_finish(p_token text,p_id uuid,p_expected timestamptz,p_fields jsonb,p_pdf text,p_preview text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare v_owner uuid:=public.personal_facebook_studio_owner(p_token); v_row public.personal_facebook_posts;
begin
 if v_owner is null then raise exception 'Thiết bị chưa được cấp quyền'; end if;
 update public.personal_facebook_posts p set title=p_fields->>'title',content=p_fields->>'content',
 image_note=coalesce(p_fields->>'image_note',''),review_rounds=(p_fields->>'review_rounds')::integer,
 review_score=(p_fields->>'review_score')::integer,review_note=p_fields->>'review_note',revision_status='done',
 material_ready=true,image_kind=case when p.image_kind='photo' then 'photo' else 'illustration' end,status='draft'
 where p.id=p_id and p.owner_id=v_owner and p.updated_at=p_expected and p.status='draft' and p.material_source is not null
 returning * into v_row;
 if not found then raise exception 'Bản nháp đã thay đổi'; end if;
 insert into public.personal_facebook_material_files(post_id,pdf_data) values(p_id,p_pdf)
 on conflict(post_id) do update set pdf_data=excluded.pdf_data,updated_at=now();
 if v_row.image_kind='illustration' then
 insert into public.personal_facebook_media(post_id,data_url) values(p_id,p_preview)
 on conflict(post_id) do update set data_url=excluded.data_url,updated_at=now();
 end if;
 return to_jsonb(v_row);
end;
$$;
revoke all on function public.personal_facebook_material_finish(text,uuid,timestamptz,jsonb,text,text) from public;
grant execute on function public.personal_facebook_material_finish(text,uuid,timestamptz,jsonb,text,text) to anon,authenticated;
commit;
