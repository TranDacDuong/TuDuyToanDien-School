begin;
create table if not exists public.personal_fb_content_types (
 id uuid primary key default gen_random_uuid(),
 owner_id uuid not null default auth.uid() references auth.users(id),
 slug text not null, name text not null, description text not null default '',
 output_format text not null default '', source_guide text not null default '',
 generation_prompt text not null default '', review_prompt text not null default '',
 color text not null default '#185ba9', active boolean not null default true,
 unique(owner_id,slug), unique(owner_id,id)
);
create table if not exists public.personal_fb_weekly_slots (
 id uuid primary key default gen_random_uuid(),
 owner_id uuid not null default auth.uid() references auth.users(id),
 weekday smallint not null check(weekday between 1 and 7),
 publish_time time not null default '19:30',
 type_id uuid not null, enabled boolean not null default true,
 unique(owner_id,weekday), unique(owner_id,id),
 foreign key(owner_id,type_id) references public.personal_fb_content_types(owner_id,id)
);
create table if not exists public.personal_fb_plan_items (
 id uuid primary key default gen_random_uuid(),
 owner_id uuid not null default auth.uid() references auth.users(id),
 slot_id uuid, plan_date date not null, publish_time time not null,
 type_id uuid not null, topic text not null default '', instruction text not null default '',
 reference_links text not null default '',
 status text not null default 'planned' check(status in ('planned','prepared','cancelled')),
 created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
 unique(owner_id,id), unique(owner_id,plan_date,slot_id),
 foreign key(owner_id,type_id) references public.personal_fb_content_types(owner_id,id),
 foreign key(owner_id,slot_id) references public.personal_fb_weekly_slots(owner_id,id)
);
create table if not exists public.personal_fb_plan_attachments (
 id uuid primary key default gen_random_uuid(),
 owner_id uuid not null default auth.uid() references auth.users(id),
 plan_id uuid not null, storage_path text not null unique,
 file_name text not null, mime_type text not null default '', file_size bigint not null check(file_size>0 and file_size<=20971520),
 created_at timestamptz not null default now(),
 foreign key(owner_id,plan_id) references public.personal_fb_plan_items(owner_id,id),
 check(split_part(storage_path,'/',1)=owner_id::text and split_part(storage_path,'/',2)=plan_id::text)
);
do $$ declare t text;
begin
 foreach t in array array['personal_fb_content_types','personal_fb_weekly_slots','personal_fb_plan_items','personal_fb_plan_attachments'] loop
  execute format('alter table public.%I enable row level security',t);
  execute format('revoke all on public.%I from public,anon,authenticated',t);
  execute format('grant select,insert,update on public.%I to authenticated',t);
  execute format('drop policy if exists personal_fb_owner_admin on public.%I',t);
  execute format('create policy personal_fb_owner_admin on public.%I for all to authenticated using (owner_id=auth.uid() and exists(select 1 from public.users u where u.id=auth.uid() and u.role::text=''admin'')) with check (owner_id=auth.uid() and exists(select 1 from public.users u where u.id=auth.uid() and u.role::text=''admin''))',t);
 end loop;
end $$;
grant delete on public.personal_fb_plan_attachments to authenticated;

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
 values('personal-fb-briefs','personal-fb-briefs',false,20971520,array['application/pdf','application/msword','application/vnd.openxmlformats-officedocument.wordprocessingml.document','image/jpeg','image/png','image/webp','text/plain'])
 on conflict(id) do nothing;
drop policy if exists personal_fb_brief_read on storage.objects;
create policy personal_fb_brief_read on storage.objects for select to authenticated using(
 bucket_id='personal-fb-briefs' and split_part(name,'/',1)=auth.uid()::text
 and exists(select 1 from public.users u where u.id=auth.uid() and u.role::text='admin')
);
drop policy if exists personal_fb_brief_upload on storage.objects;
create policy personal_fb_brief_upload on storage.objects for insert to authenticated with check(
 bucket_id='personal-fb-briefs' and split_part(name,'/',1)=auth.uid()::text
 and exists(select 1 from public.personal_fb_plan_items p where p.owner_id=auth.uid() and p.id::text=split_part(name,'/',2))
 and exists(select 1 from public.users u where u.id=auth.uid() and u.role::text='admin')
);
drop policy if exists personal_fb_brief_delete on storage.objects;
create policy personal_fb_brief_delete on storage.objects for delete to authenticated using(
 bucket_id='personal-fb-briefs' and split_part(name,'/',1)=auth.uid()::text
 and exists(select 1 from public.users u where u.id=auth.uid() and u.role::text='admin')
);

create or replace function public.personal_fb_ensure_plan(p_week date)
returns void language plpgsql security invoker set search_path='' as $$
begin
 if not exists(select 1 from public.users where id=auth.uid() and role::text='admin') then raise exception 'Không có quyền';end if;
 if extract(isodow from p_week)<>1 then raise exception 'Ngày đầu tuần phải là thứ Hai';end if;
 insert into public.personal_fb_content_types(owner_id,slug,name,description,output_format,source_guide,generation_prompt,review_prompt,color) values
 (auth.uid(),'quote','Châm ngôn học tập','Khởi động tuần mới','Ảnh châm ngôn, caption ngắn','Nguồn câu nói xác minh được hoặc câu tự viết ghi rõ là nguyên văn của người biên soạn.','Chọn một ý sâu sắc về việc học; trình bày tự nhiên và thiết kế ảnh nhận diện cá nhân, tránh khẩu hiệu sáo rỗng.','Kiểm chứng tác giả, nguồn, ngữ cảnh; không gán tên danh nhân khi thiếu căn cứ; kiểm tra chữ trên ảnh.','#2074a5'),
 (auth.uid(),'material','Tặng tài liệu','Kho tài liệu miễn phí','PDF đề, đáp án/lời giải, ảnh trang đề','Tên các bài học gần nhất của lớp Toán; file và phạm vi do giáo viên cung cấp.','ChatGPT tạo tài liệu hoặc đề mới theo khối, đúng phạm vi, phân hóa độ khó, giải chi tiết. Tạo PDF có tên giáo viên và nhận diện MindUp.','Giải độc lập từng câu, đối chiếu đáp án, kiểm tra số câu, chương trình, định dạng công thức, nguồn và ảnh; nêu rõ phạm vi chưa xác minh.','#19744d'),
 (auth.uid(),'mistake','Sai lầm thường gặp','Góc sửa sai','Ảnh sai/đúng, lời giải thích ngắn','Chuyên đề vừa học; lỗi ghi nhận thực tế nếu giáo viên cung cấp.','Chọn lỗi có ý nghĩa chuyên môn, giải thích điều kiện và nguyên nhân, minh họa một phản ví dụ. Nếu là ví dụ giả định, ghi rõ.','Kiểm tra mệnh đề và điều kiện xác định; không đánh tráo lỗi giả định thành lỗi của học sinh thật.','#c05b35'),
 (auth.uid(),'challenge','Thử thách tư duy','Bài toán hoặc câu hỏi logic','Ảnh đề bài, lời giải riêng','Bài toán gốc hoặc nguồn bài toán được phép sử dụng; phù hợp độ tuổi.','Tạo hoặc chọn một bài có ý tưởng, đủ giả thiết, không tầm thường; chuẩn bị lời giải độc lập để công bố sau.','Giải lại đa phương pháp nếu phù hợp, kiểm tra nghiệm và điều kiện; ảnh không tiết lộ đáp án.','#7454aa'),
 (auth.uid(),'method','Phương pháp học tập','Mỗi tuần một phương pháp','Ảnh hoặc minh họa, caption cách áp dụng','Nghiên cứu giáo dục, nguồn chuyên môn đáng tin; trải nghiệm thật nếu được cung cấp.','ChatGPT nghiên cứu một phương pháp cụ thể, đề xuất cách áp dụng thực tế, tránh lời khuyên chung hoặc phóng đại.','Kiểm tra nguồn, giới hạn bằng chứng và tính áp dụng. Không tự nhận trải nghiệm của giáo viên.','#447a83'),
 (auth.uid(),'curiosity','Kiến thức thú vị','Kiến thức ngoài sách giáo khoa','Ảnh/sơ đồ ứng dụng, caption kèm nguồn','Plus Maths, NRICH, nguồn khoa học chính thống và ảnh có quyền sử dụng.','ChatGPT tìm một ứng dụng Toán hoặc khoa học thú vị, giải thích rõ mối liên hệ, sử dụng nguồn và ảnh minh họa có phép.','Xác minh sự kiện, thuật ngữ, phép tính, nguồn ảnh và quyền sử dụng; tránh sao chép nguyên văn.','#9b7532'),
 (auth.uid(),'recap','Tổng kết kiến thức','Chuẩn bị tuần mới','Checklist, sơ đồ tư duy, công thức','Tên bài học thực tế trong tuần theo khối; ghi chú giáo viên.','Tổng hợp những nội dung thực sự đã học, chọn công thức và bài tập cần ôn, tạo checklist có thể sử dụng.','Kiểm tra phạm vi và công thức; không bịa nội dung chưa dạy; ghi rõ khối và thời gian tham chiếu.','#265c89'),
 (auth.uid(),'achievement','Thành tích học sinh','Chỉ khi có kết quả thật','Ảnh thật được phép và caption','Thông tin, ảnh, giấy tờ thành tích do giáo viên xác nhận.','Soạn bài chúc mừng chân thực, tôn trọng riêng tư học sinh.','Xác minh kết quả, điều kiện công khai và ảnh.','#b18438'),
 (auth.uid(),'enrollment','Tuyển sinh','Khi có lịch tuyển sinh thực tế','Thông báo, poster hoặc ảnh lớp thật','Lịch, mức học phí, địa điểm và giáo viên đã xác nhận.','Soạn thông báo đúng thông tin thực tế, chỉ rõ đối tượng học.','Kiểm tra lịch, giá, địa chỉ, hình thức; không tạo ưu đãi giả.','#bd6c3d'),
 (auth.uid(),'class_story','Câu chuyện lớp học','Khi có câu chuyện thật','Ảnh thật, caption','Ảnh, ghi chú, tình huống đã xảy ra và được phép chia sẻ.','Biên tập chân thành, tự nhiên, giữ giọng người viết.','Không dựng hội thoại, sự kiện hay cảm xúc. Kiểm tra quyền riêng tư.','#416d8f'),
 (auth.uid(),'mindup','Hoạt động MindUp','Khi có sự kiện thực tế','Ảnh thật hoặc thông báo','Thông tin sự kiện, ảnh và thời điểm đã xác minh.','Biên tập nội dung hoạt động ngắn gọn, rõ sự kiện.','Kiểm tra sự kiện, ảnh và các thông tin công khai.','#367968')
 on conflict(owner_id,slug) do nothing;
 insert into public.personal_fb_weekly_slots(owner_id,weekday,type_id)
 select auth.uid(),x.day,t.id from (values (1,'quote'),(2,'material'),(3,'mistake'),(4,'challenge'),(5,'method'),(6,'curiosity'),(7,'recap')) x(day,slug)
 join public.personal_fb_content_types t on t.owner_id=auth.uid() and t.slug=x.slug
 on conflict(owner_id,weekday) do nothing;
 insert into public.personal_fb_plan_items(owner_id,slot_id,plan_date,publish_time,type_id)
 select auth.uid(),s.id,p_week+(s.weekday-1),s.publish_time,s.type_id
 from public.personal_fb_weekly_slots s join public.personal_fb_content_types t on t.id=s.type_id
 where s.owner_id=auth.uid() and s.enabled and t.active
 on conflict(owner_id,plan_date,slot_id) do nothing;
end;
$$;
revoke all on function public.personal_fb_ensure_plan(date) from public,anon;
grant execute on function public.personal_fb_ensure_plan(date) to authenticated;
commit;
