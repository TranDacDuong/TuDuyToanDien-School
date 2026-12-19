begin;
create table if not exists public.personal_facebook_posts (
 id uuid primary key default gen_random_uuid(),
 owner_id uuid not null default auth.uid() references auth.users(id),
 title text not null check (length(trim(title)) > 0),
 category text not null,
 content text not null check (length(trim(content)) > 0),
 image_note text not null default '',
 scheduled_at timestamptz not null,
 status text not null default 'draft' check (status in ('draft','approved','published','cancelled')),
 approved_at timestamptz,
 published_at timestamptz,
 published_url text,
 updated_at timestamptz not null default now(),
 created_at timestamptz not null default now()
);
alter table public.personal_facebook_posts enable row level security;
revoke all on public.personal_facebook_posts from anon;
grant select, insert, update on public.personal_facebook_posts to authenticated;
drop policy if exists personal_facebook_owner on public.personal_facebook_posts;
create policy personal_facebook_owner on public.personal_facebook_posts
 for all to authenticated
 using (owner_id = auth.uid() and exists (select 1 from public.users u where u.id=auth.uid() and u.role::text='admin'))
 with check (owner_id = auth.uid() and exists (select 1 from public.users u where u.id=auth.uid() and u.role::text='admin'));
create or replace function public.personal_facebook_post_guard()
returns trigger language plpgsql set search_path = public as $$
begin
 if tg_op = 'INSERT' then
   if new.status <> 'draft' then raise exception 'Bài mới phải ở trạng thái nháp'; end if;
   new.approved_at := null;
   new.published_at := null;
   new.published_url := null;
 else
   if old.status = 'published' then raise exception 'Bài đã đăng không thể chỉnh sửa'; end if;
   if new.owner_id <> old.owner_id then raise exception 'Không thể đổi chủ sở hữu'; end if;
   if (new.title,new.category,new.content,new.image_note,new.scheduled_at) is distinct from
      (old.title,old.category,old.content,old.image_note,old.scheduled_at) then
      new.status := 'draft';
   end if;
   if new.status = 'published' then
     if old.status <> 'approved' or old.scheduled_at > now() then raise exception 'Bài chưa được duyệt hoặc chưa đến giờ đăng'; end if;
     if coalesce(new.published_url,'') !~ '^https://([a-zA-Z0-9-]+[.])?facebook[.]com/' then raise exception 'Cần liên kết bài đăng Facebook hợp lệ'; end if;
     new.published_at := now();
   else
     new.published_at := null;
     new.published_url := null;
   end if;
   if new.status = 'approved' and old.status <> 'approved' then
     new.approved_at := now();
   elsif new.status in ('draft','cancelled') then
     new.approved_at := null;
   else
     new.approved_at := old.approved_at;
   end if;
 end if;
 new.updated_at := now();
 return new;
end;
$$;
drop trigger if exists personal_facebook_post_guard on public.personal_facebook_posts;
create trigger personal_facebook_post_guard before insert or update on public.personal_facebook_posts
for each row execute function public.personal_facebook_post_guard();
commit;
