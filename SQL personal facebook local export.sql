-- Temporary read-only export for the existing registered central laptop.
create or replace function public.personal_fb_local_export(p_token text,p_post uuid default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare v_owner uuid:=public.personal_facebook_studio_owner(p_token);
begin
 if v_owner is null then raise exception 'Không có quyền'; end if;
 if p_post is not null then
   if not exists(select 1 from public.personal_facebook_posts where id=p_post and owner_id=v_owner) then raise exception 'Không có quyền'; end if;
   return jsonb_build_object('image',(select data_url from public.personal_facebook_media where post_id=p_post),'pdf',(select pdf_data from public.personal_facebook_material_files where post_id=p_post));
 end if;
 return jsonb_build_object(
 'types',coalesce((select jsonb_agg(to_jsonb(t)) from public.personal_fb_content_types t where owner_id=v_owner),'[]'::jsonb),
 'slots',coalesce((select jsonb_agg(to_jsonb(t)) from public.personal_fb_weekly_slots t where owner_id=v_owner),'[]'::jsonb),
 'plans',coalesce((select jsonb_agg(to_jsonb(t)) from public.personal_fb_plan_items t where owner_id=v_owner),'[]'::jsonb),
 'attachments',coalesce((select jsonb_agg(to_jsonb(t)) from public.personal_fb_plan_attachments t where owner_id=v_owner),'[]'::jsonb),
 'posts',coalesce((select jsonb_agg(to_jsonb(t)) from public.personal_facebook_posts t where owner_id=v_owner),'[]'::jsonb));
end;
$$;
revoke all on function public.personal_fb_local_export(text,uuid) from public;
grant execute on function public.personal_fb_local_export(text,uuid) to anon,authenticated;
