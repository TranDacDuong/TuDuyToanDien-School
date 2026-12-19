begin;
alter table public.personal_facebook_posts
 add column if not exists review_rounds integer not null default 0,
 add column if not exists review_score integer,
 add column if not exists review_note text not null default '',
 add column if not exists revision_status text not null default 'idle' check (revision_status in ('idle','queued','running','done','error')),
 add column if not exists revision_instruction text not null default '',
 add column if not exists image_kind text not null default '' check (image_kind in ('','illustration','photo'));
create table if not exists public.personal_facebook_media (
 post_id uuid primary key references public.personal_facebook_posts(id) on delete cascade,
 data_url text not null check (length(data_url) <= 900000 and data_url ~ '^data:image/jpeg;base64,[A-Za-z0-9+/=]+$'),
 updated_at timestamptz not null default now()
);
alter table public.personal_facebook_media enable row level security;
revoke all on public.personal_facebook_media from anon, authenticated;
grant select on public.personal_facebook_media to authenticated;
drop policy if exists personal_facebook_media_read on public.personal_facebook_media;
create policy personal_facebook_media_read on public.personal_facebook_media for select to authenticated
 using(exists(select 1 from public.personal_facebook_posts p join public.users u on u.id=p.owner_id
 where p.id=post_id and p.owner_id=auth.uid() and u.role::text='admin'));

create or replace function public.personal_facebook_attach_image(p_id uuid,p_expected timestamptz,p_image_data text,p_kind text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_row public.personal_facebook_posts;
begin
 if p_kind not in ('photo','illustration') then raise exception 'Loại ảnh không hợp lệ'; end if;
 update public.personal_facebook_posts p set image_kind=p_kind,status='draft'
 where p.id=p_id and p.owner_id=auth.uid() and p.updated_at=p_expected
 and p.kind='post' and p.status<>'published' and exists(select 1 from public.users u where u.id=auth.uid() and u.role::text='admin')
 returning * into v_row;
 if not found then raise exception 'Bài đã thay đổi hoặc không có quyền'; end if;
 insert into public.personal_facebook_media(post_id,data_url) values(p_id,p_image_data)
 on conflict(post_id) do update set data_url=excluded.data_url,updated_at=now();
 return to_jsonb(v_row);
end;
$$;
revoke all on function public.personal_facebook_attach_image(uuid,timestamptz,text,text) from public,anon;
grant execute on function public.personal_facebook_attach_image(uuid,timestamptz,text,text) to authenticated;

create or replace function public.personal_facebook_studio_review(p_token text,p_id uuid,p_expected timestamptz,p_phase text,p_fields jsonb,p_image_data text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_owner uuid := public.personal_facebook_studio_owner(p_token); v_row public.personal_facebook_posts;
begin
 if v_owner is null then raise exception 'Thiết bị Studio chưa được cấp quyền'; end if;
 if p_phase not in ('running','done','error') then raise exception 'Trạng thái không hợp lệ'; end if;
 update public.personal_facebook_posts p set
 title=coalesce(p_fields->>'title',p.title),content=coalesce(p_fields->>'content',p.content),
 image_note=coalesce(p_fields->>'image_note',p.image_note),
 review_rounds=coalesce((p_fields->>'review_rounds')::integer,p.review_rounds),
 review_score=coalesce((p_fields->>'review_score')::integer,p.review_score),
 review_note=coalesce(p_fields->>'review_note',p.review_note),
 revision_status=p_phase,
 image_kind=case when p_image_data is not null and p.image_kind <> 'photo' then 'illustration' else p.image_kind end,
 status='draft'
 where p.id=p_id and p.owner_id=v_owner and p.updated_at=p_expected and p.status='draft'
 returning * into v_row;
 if not found then raise exception 'Bài đã thay đổi hoặc được duyệt. Hãy kiểm tra lại.'; end if;
 if p_phase='done' and p_image_data is not null and v_row.image_kind='illustration' then
   insert into public.personal_facebook_media(post_id,data_url) values(p_id,p_image_data)
   on conflict(post_id) do update set data_url=excluded.data_url,updated_at=now();
 end if;
 return to_jsonb(v_row);
end;
$$;
revoke all on function public.personal_facebook_studio_review(text,uuid,timestamptz,text,jsonb,text) from public;
grant execute on function public.personal_facebook_studio_review(text,uuid,timestamptz,text,jsonb,text) to anon,authenticated;
create or replace function public.personal_facebook_quality_guard()
returns trigger language plpgsql set search_path = '' as $$
begin
 if new.status='approved' and old.status is distinct from new.status and new.revision_status in ('queued','running') then
   raise exception 'Codex đang kiểm duyệt, hãy chờ hoàn thành';
 end if;
 return new;
end;
$$;
drop trigger if exists personal_facebook_quality_guard on public.personal_facebook_posts;
create trigger personal_facebook_quality_guard before update on public.personal_facebook_posts
 for each row execute function public.personal_facebook_quality_guard();
commit;
