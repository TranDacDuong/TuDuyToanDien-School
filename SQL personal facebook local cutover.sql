-- Remove the owner's cloud copies only if the verified export still matches.
create table if not exists public.personal_fb_local_owners(owner_id uuid primary key references auth.users(id));
alter table public.personal_fb_local_owners enable row level security;
revoke all on public.personal_fb_local_owners from public,anon,authenticated;
create or replace function public.personal_fb_require_local()
returns trigger language plpgsql security definer set search_path='' as $$
begin
 if exists(select 1 from public.personal_fb_local_owners where owner_id=new.owner_id) then
   raise exception 'Facebook cá nhân lưu trên laptop trung tâm';
 end if;
 return new;
end;
$$;
do $$ declare t text;begin
 foreach t in array array['personal_facebook_posts','personal_fb_content_types','personal_fb_weekly_slots','personal_fb_plan_items','personal_fb_plan_attachments'] loop
  execute format('drop trigger if exists personal_fb_require_local on public.%I',t);
  execute format('create trigger personal_fb_require_local before insert or update on public.%I for each row execute function public.personal_fb_require_local()',t);
 end loop;
end $$;
create or replace function public.personal_fb_local_cutover(p_token text,p_expected jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare v_owner uuid:=public.personal_facebook_studio_owner(p_token); v_current jsonb;
begin
 if v_owner is null then raise exception 'Không có quyền';end if;
 lock table public.personal_fb_content_types,public.personal_fb_weekly_slots,public.personal_fb_plan_items,public.personal_fb_plan_attachments,public.personal_facebook_posts,public.personal_facebook_media,public.personal_facebook_material_files in share row exclusive mode;
 v_current:=public.personal_fb_local_export(p_token,null);
 if not (v_current @> p_expected and p_expected @> v_current) then raise exception 'Dữ liệu đã thay đổi, hãy xuất lại trước khi chuyển';end if;
 if jsonb_array_length(v_current->'attachments')<>0 or exists(select 1 from storage.objects where bucket_id='personal-fb-briefs' and split_part(name,'/',1)=v_owner::text) then raise exception 'Còn tệp Storage cần chuyển';end if;
 delete from public.personal_facebook_media where post_id in(select id from public.personal_facebook_posts where owner_id=v_owner);
 delete from public.personal_facebook_material_files where post_id in(select id from public.personal_facebook_posts where owner_id=v_owner);
 delete from public.personal_facebook_posts where owner_id=v_owner;
 delete from public.personal_fb_plan_items where owner_id=v_owner;
 delete from public.personal_fb_weekly_slots where owner_id=v_owner;
 delete from public.personal_fb_content_types where owner_id=v_owner;
 insert into public.personal_fb_local_owners(owner_id) values(v_owner) on conflict do nothing;
 return public.personal_fb_local_export(p_token,null);
end;
$$;
revoke all on function public.personal_fb_local_cutover(text,jsonb) from public;
grant execute on function public.personal_fb_local_cutover(text,jsonb) to anon,authenticated;
