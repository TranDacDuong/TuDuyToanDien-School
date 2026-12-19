begin;
alter table public.personal_facebook_posts
  add column if not exists kind text not null default 'post' check (kind in ('post','comment')),
  add column if not exists source_text text not null default '',
  add column if not exists target_url text not null default '';
alter table public.personal_facebook_posts alter column scheduled_at drop not null;
create table if not exists public.personal_facebook_studio_devices (
  token_hash text primary key,
  owner_id uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);
alter table public.personal_facebook_studio_devices enable row level security;
revoke all on public.personal_facebook_studio_devices from public, anon, authenticated;

create or replace function public.personal_facebook_post_guard()
returns trigger language plpgsql set search_path = public as $$
begin
 if new.kind = 'comment' and length(trim(new.source_text)) = 0 then raise exception 'Cần nội dung bình luận gốc'; end if;
 if new.target_url <> '' and new.target_url !~ '^https://(www[.]|m[.]|web[.])?facebook[.]com/' then raise exception 'Liên kết Facebook không hợp lệ'; end if;
 if tg_op = 'INSERT' then
   if new.status <> 'draft' then raise exception 'Bài mới phải ở trạng thái nháp'; end if;
   new.approved_at := null;
   new.published_at := null;
   new.published_url := null;
 else
   if old.status = 'published' then raise exception 'Nội dung đã đăng không thể chỉnh sửa'; end if;
   if new.owner_id <> old.owner_id then raise exception 'Không thể đổi chủ sở hữu'; end if;
   if (new.title,new.category,new.content,new.image_note,new.scheduled_at,new.kind,new.source_text,new.target_url)
      is distinct from (old.title,old.category,old.content,old.image_note,old.scheduled_at,old.kind,old.source_text,old.target_url) then
      new.status := 'draft';
   end if;
   if new.status = 'published' then
     if old.status <> 'approved' or old.scheduled_at > now() then raise exception 'Bài chưa được duyệt hoặc chưa đến giờ đăng'; end if;
     if coalesce(new.published_url,'') !~ '^https://(www[.]|m[.]|web[.])?facebook[.]com/' then raise exception 'Cần liên kết Facebook hợp lệ'; end if;
     new.published_at := now();
   else
     new.published_at := null;
     new.published_url := null;
   end if;
   if new.status = 'approved' and old.status <> 'approved' then new.approved_at := now();
   elsif new.status in ('draft','cancelled') then new.approved_at := null;
   else new.approved_at := old.approved_at;
   end if;
 end if;
 new.updated_at := now();
 return new;
end;
$$;

create or replace function public.personal_facebook_studio_owner(p_token text)
returns uuid language sql security definer stable set search_path = '' as $$
 select d.owner_id from public.personal_facebook_studio_devices d
 join public.users u on u.id = d.owner_id and u.role::text = 'admin'
 where d.revoked_at is null and length(p_token) = 64
 and d.token_hash = encode(sha256(convert_to(p_token,'UTF8')),'hex')
$$;
revoke all on function public.personal_facebook_studio_owner(text) from public, anon, authenticated;

create or replace function public.personal_facebook_studio_sync(p_token text, p_drafts jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_owner uuid := public.personal_facebook_studio_owner(p_token); v_draft jsonb;
begin
 if v_owner is null then raise exception 'Thiết bị Studio chưa được cấp quyền'; end if;
 if jsonb_typeof(p_drafts) <> 'array' or jsonb_array_length(p_drafts)>100 then raise exception 'Dữ liệu không hợp lệ'; end if;
 for v_draft in select value from jsonb_array_elements(p_drafts) loop
   insert into public.personal_facebook_posts(id,owner_id,kind,title,category,content,image_note,source_text,target_url,scheduled_at,status)
   values ((v_draft->>'id')::uuid,v_owner,coalesce(v_draft->>'kind','post'),v_draft->>'title',coalesce(v_draft->>'category',''),v_draft->>'content',
       coalesce(v_draft->>'image_note',''),coalesce(v_draft->>'source_text',''),coalesce(v_draft->>'target_url',''),
       nullif(v_draft->>'scheduled_at','')::timestamptz,'draft')
   on conflict(id) do nothing;
 end loop;
 return coalesce((select jsonb_agg(to_jsonb(p) order by p.created_at desc)
                  from public.personal_facebook_posts p where p.owner_id=v_owner),'[]'::jsonb);
end;
$$;
revoke all on function public.personal_facebook_studio_sync(text,jsonb) from public;
grant execute on function public.personal_facebook_studio_sync(text,jsonb) to anon,authenticated;

create or replace function public.personal_facebook_studio_update(p_token text, p_id uuid, p_expected timestamptz, p_fields jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_owner uuid := public.personal_facebook_studio_owner(p_token); v_row public.personal_facebook_posts;
begin
 if v_owner is null then raise exception 'Thiết bị Studio chưa được cấp quyền'; end if;
 update public.personal_facebook_posts p set
 title=coalesce(p_fields->>'title',p.title),
 content=coalesce(p_fields->>'content',p.content),
 image_note=coalesce(p_fields->>'image_note',p.image_note),
 scheduled_at=case when p_fields ? 'scheduled_at' then nullif(p_fields->>'scheduled_at','')::timestamptz else p.scheduled_at end,
 target_url=coalesce(p_fields->>'target_url',p.target_url),
 status=coalesce(p_fields->>'status',p.status),
 published_url=case when p_fields ? 'published_url' then p_fields->>'published_url' else p.published_url end
 where p.owner_id=v_owner and p.id=p_id and p.updated_at=p_expected
 returning * into v_row;
 if not found then raise exception 'Nội dung thay đổi trên thiết bị khác. Hãy làm mới.'; end if;
 return to_jsonb(v_row);
end;
$$;
revoke all on function public.personal_facebook_studio_update(text,uuid,timestamptz,jsonb) from public;
grant execute on function public.personal_facebook_studio_update(text,uuid,timestamptz,jsonb) to anon,authenticated;
commit;
