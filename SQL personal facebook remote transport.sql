-- Only a current registered laptop can advertise its ephemeral public key.
-- Editorial contents and private encryption keys are never stored here.
begin;
create table if not exists public.personal_fb_remote_route (
 owner_id uuid primary key references auth.users(id),
 topic text not null unique check(topic ~ '^personal-fb:[a-f0-9]{64}$'),
 public_key text not null check(length(public_key)=88 and public_key ~ '^[A-Za-z0-9+/]+={0,2}$'),
 updated_at timestamptz not null default now()
);
alter table public.personal_fb_remote_route enable row level security;
revoke all on public.personal_fb_remote_route from public,anon,authenticated;
create or replace function public.personal_fb_remote_register(p_token text,p_topic text,p_public_key text)
returns uuid language plpgsql security definer set search_path='' as $$
declare v_owner uuid:=public.personal_facebook_studio_owner(p_token);
begin
 if v_owner is null or not exists(select 1 from public.personal_fb_local_owners where owner_id=v_owner) then raise exception 'Thiết bị chưa được cấp quyền';end if;
 insert into public.personal_fb_remote_route(owner_id,topic,public_key) values(v_owner,p_topic,p_public_key)
 on conflict(owner_id) do update set topic=excluded.topic,public_key=excluded.public_key,updated_at=now();
 return v_owner;
end;
$$;
revoke all on function public.personal_fb_remote_register(text,text,text) from public;
grant execute on function public.personal_fb_remote_register(text,text,text) to anon,authenticated;
create or replace function public.personal_fb_remote_config()
returns jsonb language plpgsql security definer stable set search_path='' as $$
declare v_owner uuid:=auth.uid();v_route public.personal_fb_remote_route;
begin
 if v_owner is null or not exists(select 1 from public.users where id=v_owner and role::text='admin') then raise exception 'Chỉ quản trị viên được truy cập';end if;
 select * into v_route from public.personal_fb_remote_route where owner_id=v_owner;
 if not found then raise exception 'Laptop trung tâm chưa đăng ký kết nối từ xa';end if;
 return jsonb_build_object('owner_id',v_route.owner_id,'topic',v_route.topic,'public_key',v_route.public_key);
end;
$$;
revoke all on function public.personal_fb_remote_config() from public,anon;
grant execute on function public.personal_fb_remote_config() to authenticated;
commit;
