BEGIN;
CREATE OR REPLACE FUNCTION public.queue_tuition_notice_zalo_command(p_uid text,p_month date,p_external_id text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE parent uuid; job uuid; request_id text;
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
 IF NOT EXISTS(SELECT 1 FROM public.tuition_notice_jobs WHERE request_key=request_id)
  AND EXISTS(SELECT 1 FROM public.zalo_parent_contacts c JOIN public.users u ON u.id=c.parent_id
   WHERE c.parent_id=parent AND c.zalo_uid=p_uid AND c.phone=regexp_replace(u.phone,'[^0-9]','','g')
    AND (c.status='friend' OR c.greeting_sent_at IS NOT NULL))
 THEN
  -- This failure is set during claim, before the first send can start.
  UPDATE public.tuition_notice_jobs SET status='cancelled',error_message='Thay bằng lệnh học phí sau khi xác minh liên kết Zalo',updated_at=now()
  WHERE parent_id=parent AND month=p_month AND status='uncertain' AND scan_pass=1 AND NOT paused
    AND next_part=0 AND NOT part_started
    AND error_message='Chưa tìm thấy hoặc chưa liên kết Zalo phụ huynh';
 END IF;
 job:=public.enqueue_tuition_notice_internal(parent,p_month,NULL,'command',request_id,md5(request_id)::uuid);
 RETURN jsonb_build_object('queued',CASE WHEN job IS NULL THEN 0 ELSE 1 END,'id',job,
  'reason',CASE WHEN job IS NOT NULL THEN NULL
    WHEN EXISTS(SELECT 1 FROM public.tuition_notice_jobs WHERE parent_id=parent AND month=p_month AND
      (status IN('queued','processing') OR (status='uncertain' AND scan_pass=1)))
    THEN 'Đã có yêu cầu học phí chờ xử lý hoặc cần đối soát.'
    ELSE 'Không có học phí còn thiếu đủ điều kiện gửi.' END);
END; $$;
COMMIT;
