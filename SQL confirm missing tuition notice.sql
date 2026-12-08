BEGIN;
CREATE OR REPLACE FUNCTION public.replace_unconfirmed_tuition_notice(p_job uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE old_job public.tuition_notice_jobs; new_job uuid; retry_key text; retry_batch uuid;
BEGIN
 IF auth.uid() IS NULL OR NOT public.can_manage_zalo_send_batches() THEN
  RAISE EXCEPTION 'Không có quyền xử lý lượt gửi';
 END IF;
 PERFORM 1 FROM public.mindup_zalo_dispatch_control WHERE id=1 FOR UPDATE;
 SELECT * INTO old_job FROM public.tuition_notice_jobs WHERE id=p_job FOR UPDATE;
 IF NOT FOUND OR NOT public.can_manage_zalo_send_item('notice',old_job.parent_id,NULL) THEN
  RAISE EXCEPTION 'Không tìm thấy lượt gửi trong phạm vi quản lý';
 END IF;
 retry_key:='manual-confirmed-retry:'||p_job;
 SELECT id INTO new_job FROM public.tuition_notice_jobs WHERE request_key=retry_key;
 IF new_job IS NOT NULL THEN RETURN new_job; END IF;
 IF old_job.status<>'uncertain' OR old_job.paused OR old_job.next_part<>0
  OR coalesce(jsonb_array_length(old_job.acknowledgements),0)<>0
  OR coalesce(old_job.error_message,'') NOT LIKE 'Zalo returned no message id; verify delivery before retrying%'
  OR old_job.request_key LIKE 'manual-confirmed-retry:%'
 THEN RAISE EXCEPTION 'Chỉ gửi lại một lần cho lượt chưa xác nhận bất kỳ phần tin nào'; END IF;

 UPDATE public.tuition_notice_jobs SET status='cancelled',updated_at=now(),
  history=history||jsonb_build_array(jsonb_build_object('kind','operator_confirmed_missing','by',auth.uid(),'at',now(),'error',error_message))
 WHERE id=p_job;
 retry_batch:=md5(retry_key)::uuid;
 new_job:=public.enqueue_tuition_notice_internal(old_job.parent_id,old_job.month,old_job.student_filter,
   'manual',retry_key,retry_batch);
 IF new_job IS NULL THEN RAISE EXCEPTION 'Không tạo được lượt mới: đã có lượt khác hoặc không còn học phí đủ điều kiện'; END IF;
 RETURN new_job;
END; $$;
REVOKE ALL ON FUNCTION public.replace_unconfirmed_tuition_notice(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.replace_unconfirmed_tuition_notice(uuid) TO authenticated;
COMMIT;
