BEGIN;
CREATE OR REPLACE FUNCTION public.queue_tuition_notice_zalo_command(p_uid text,p_month date,p_external_id text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE parent uuid; job uuid; request_id text; batch uuid; prior public.tuition_notice_jobs;
BEGIN
 IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'Service role required'; END IF;
 IF p_uid IS NULL OR p_external_id IS NULL OR p_uid!~'^[0-9]{1,30}$' OR p_external_id!~'^[0-9]{1,40}$'
  THEN RAISE EXCEPTION 'Invalid self command'; END IF;
 PERFORM 1 FROM public.mindup_zalo_dispatch_control WHERE id=1 FOR UPDATE;
 SELECT l.audience_user_id INTO parent FROM public.zalo_verified_links l
 JOIN public.users u ON u.id=l.audience_user_id AND u.role::text='parent'
 WHERE l.zalo_uid=p_uid AND l.enabled;
 IF parent IS NULL THEN RAISE EXCEPTION 'Cuộc trò chuyện chưa liên kết đúng phụ huynh'; END IF;
 request_id:='zalo-command:'||p_uid||':'||p_external_id;
 SELECT * INTO prior FROM public.tuition_notice_jobs WHERE request_key=request_id;
 IF FOUND THEN
  RETURN jsonb_build_object('queued',CASE WHEN prior.status IN ('queued','processing') AND NOT prior.paused THEN 1 ELSE 0 END,'id',prior.id);
 END IF;

 SELECT * INTO prior FROM public.tuition_notice_jobs
 WHERE parent_id=parent AND month=p_month AND status<>'cancelled'
   AND coalesce(payload->>'kind','')<>'attendance_report' AND request_key NOT LIKE 'overdue-auto:%'
 ORDER BY CASE status WHEN 'processing' THEN 0 WHEN 'queued' THEN 1 WHEN 'uncertain' THEN 2 ELSE 3 END,
   created_at DESC,id LIMIT 1 FOR UPDATE;
 IF FOUND THEN
  batch:=prior.batch_id;
  IF prior.paused THEN
   RETURN jsonb_build_object('queued',0,'id',prior.id,'reason','Lượt học phí đang tạm dừng trong đợt.');
  ELSIF prior.status IN ('queued','processing') THEN
   RETURN jsonb_build_object('queued',1,'id',prior.id);
  ELSIF prior.status='uncertain' THEN
   IF prior.next_part=0 AND NOT prior.part_started AND coalesce(jsonb_array_length(prior.acknowledgements),0)=0
      AND prior.error_message='Chưa tìm thấy hoặc chưa liên kết Zalo phụ huynh'
      AND EXISTS(SELECT 1 FROM public.zalo_parent_contacts c JOIN public.users u ON u.id=c.parent_id
          WHERE c.parent_id=parent AND c.zalo_uid=p_uid AND c.phone=regexp_replace(u.phone,'[^0-9]','','g')
            AND (c.status='friend' OR c.greeting_sent_at IS NOT NULL))
   THEN
    UPDATE public.tuition_notice_jobs SET status='cancelled',
      error_message='Thay bằng lệnh học phí trong cùng đợt sau khi xác minh liên kết Zalo',updated_at=now() WHERE id=prior.id;
   ELSE
    RETURN jsonb_build_object('queued',0,'id',prior.id,'reason','Lượt học phí cần đối soát trong đợt trước.');
   END IF;
  END IF;
 END IF;
 IF batch IS NULL THEN
  SELECT batch_id INTO batch FROM public.tuition_notice_jobs
  WHERE month=p_month AND source='automatic' AND coalesce(payload->>'kind','')<>'attendance_report'
    AND request_key NOT LIKE 'overdue-auto:%'
  ORDER BY coalesce((payload->>'automatic_slot')::int,0) DESC,created_at DESC,id LIMIT 1;
 END IF;
 job:=public.enqueue_tuition_notice_internal(parent,p_month,NULL,'command',request_id,
   coalesce(batch,md5('tuition-command-month:'||p_month)::uuid));
 RETURN jsonb_build_object('queued',CASE WHEN job IS NULL THEN 0 ELSE 1 END,'id',job,
   'reason',CASE WHEN job IS NULL THEN 'Không có học phí còn thiếu đủ điều kiện gửi.' END);
END; $$;

DO $migration$
DECLARE definition text;
BEGIN
 definition:=pg_get_functiondef('public.replace_unconfirmed_tuition_notice(uuid)'::regprocedure);
 IF strpos(definition,'retry_batch:=md5(retry_key)::uuid;')=0 THEN RAISE EXCEPTION 'Unexpected retry function'; END IF;
 EXECUTE replace(definition,'retry_batch:=md5(retry_key)::uuid;','retry_batch:=old_job.batch_id;');
END;
$migration$;
COMMIT;
