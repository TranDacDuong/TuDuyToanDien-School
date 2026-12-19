begin;
drop function if exists public.personal_facebook_material_topics(text,integer);
drop function if exists public.personal_facebook_material_create(text,uuid,integer,integer,timestamptz,text);

create or replace function public.personal_facebook_recent_math_lessons(p_token text default null,p_days integer default 14,p_limit integer default 50)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
 if public.personal_facebook_material_owner(p_token) is null then raise exception 'Không có quyền'; end if;
 return coalesce((select jsonb_agg(to_jsonb(x) order by x.session_date desc,x.session_id) from (
   select cs.id as session_id,l.id as lesson_id,l.name as lesson_name,cs.session_date,c.class_name,g.name as grade,s.name as subject
   from public.class_sessions cs join public.lessons l on l.id=cs.lesson_id
   join public.classes c on c.id=cs.class_id join public.grades g on g.id=c.grade_id
   join public.subjects s on s.id=c.subject_id
   where coalesce(c.hidden,false)=false and lower(s.name) like '%toán%'
   and c.class_name !~* '(^|[^[:alnum:]])test([^[:alnum:]]|$)'
   and cs.session_date >= (now() at time zone 'Asia/Ho_Chi_Minh')::date-greatest(1,least(p_days,60))
   and (cs.session_date < (now() at time zone 'Asia/Ho_Chi_Minh')::date
     or (cs.session_date=(now() at time zone 'Asia/Ho_Chi_Minh')::date and cs.ends_at<=now()))
   and length(trim(l.name))>=4 and l.name !~* '^(buổi|bài|tiết)[[:space:]]*[0-9]+[[:space:]]*$'
   order by cs.session_date desc, cs.ends_at desc nulls last, cs.id limit greatest(1,least(p_limit,200))
 ) x),'[]'::jsonb);
end;
$$;
revoke all on function public.personal_facebook_recent_math_lessons(text,integer,integer) from public;
grant execute on function public.personal_facebook_recent_math_lessons(text,integer,integer) to anon,authenticated;

create or replace function public.personal_facebook_ai_material_request(p_token text,p_spec jsonb,p_scheduled timestamptz)
returns jsonb language plpgsql security definer set search_path='' as $$
declare v_owner uuid:=public.personal_facebook_material_owner(p_token); v_post public.personal_facebook_posts; v_count integer; v_lessons jsonb; v_spec jsonb:=p_spec;
begin
 if v_owner is null then raise exception 'Không có quyền'; end if;
 v_count:=(p_spec->>'count')::integer;
 if jsonb_typeof(p_spec->'lesson_ids')='array' and jsonb_array_length(p_spec->'lesson_ids')>0 then
   select jsonb_agg(value) into v_lessons
   from jsonb_array_elements(public.personal_facebook_recent_math_lessons(p_token,60,200))
   where value->>'session_id' in (select jsonb_array_elements_text(p_spec->'lesson_ids'));
   if coalesce(jsonb_array_length(v_lessons),0)<>jsonb_array_length(p_spec->'lesson_ids') then raise exception 'Buổi học đã thay đổi hoặc ngoài phạm vi gần đây'; end if;
   if (select count(distinct value->>'grade') from jsonb_array_elements(v_lessons))<>1 then raise exception 'Chọn các buổi học cùng khối'; end if;
   v_spec:=p_spec || jsonb_build_object('grade',v_lessons->0->>'grade','subject',v_lessons->0->>'subject',
     'topic',(select string_agg(distinct value->>'lesson_name','; ') from jsonb_array_elements(v_lessons)),'lessons',v_lessons);
 end if;
 if v_count not between 3 and 20 or length(coalesce(trim(v_spec->>'topic'),''))<3 or length(coalesce(v_spec->>'grade',''))>60 or length(p_spec::text)>60000 then raise exception 'Yêu cầu tài liệu không hợp lệ'; end if;
 insert into public.personal_facebook_posts(owner_id,title,category,content,scheduled_at,material_source,revision_status,revision_instruction,review_note)
 values(v_owner,coalesce(v_spec->>'subject','Toán')||' '||coalesce(v_spec->>'grade','')||' · '||left(v_spec->>'topic',160),'Đề luyện tập AI','Đang chuẩn bị đề luyện tập mới.',p_scheduled,
 jsonb_build_object('origin','ai','grade',v_spec->>'grade','subject',v_spec->>'subject','topic',v_spec->>'topic','spec',v_spec,'questions','[]'::jsonb),
 'queued',left(coalesce(v_spec->>'instruction',''),3000),'Đang chờ AI tạo đề, giải và kiểm tra.')
 returning * into v_post;
 return to_jsonb(v_post);
end;
$$;
revoke all on function public.personal_facebook_ai_material_request(text,jsonb,timestamptz) from public;
grant execute on function public.personal_facebook_ai_material_request(text,jsonb,timestamptz) to anon,authenticated;

create or replace function public.personal_facebook_material_finish(p_token text,p_id uuid,p_expected timestamptz,p_fields jsonb,p_pdf text,p_preview text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare v_owner uuid:=public.personal_facebook_studio_owner(p_token); v_row public.personal_facebook_posts;
begin
 if v_owner is null then raise exception 'Thiết bị chưa được cấp quyền'; end if;
 if jsonb_typeof(p_fields->'material_source'->'questions')<>'array' then raise exception 'Thiếu đề luyện tập'; end if;
 update public.personal_facebook_posts p set title=p_fields->>'title',content=p_fields->>'content',
 image_note=coalesce(p_fields->>'image_note',''),review_rounds=(p_fields->>'review_rounds')::integer,
 review_score=(p_fields->>'review_score')::integer,review_note=p_fields->>'review_note',revision_status='done',
 material_source=coalesce(p_fields->'material_source',p.material_source),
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
commit;
