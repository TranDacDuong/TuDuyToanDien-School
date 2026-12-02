-- Apply after SQL bounded Zalo delivery retries.sql. Does not replay existing jobs.
BEGIN;
CREATE TABLE IF NOT EXISTS public.zalo_sender_runtime (
 id int PRIMARY KEY CHECK(id=1),state text NOT NULL DEFAULT 'running' CHECK(state IN('running','paused','cooldown','scheduled','cancelled')),
 resume_at timestamptz,reason text,empty_streak int NOT NULL DEFAULT 0,cooldown_level int NOT NULL DEFAULT 0,
 revision bigint NOT NULL DEFAULT 0,last_result_at timestamptz,updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.zalo_sender_runtime(id) VALUES(1) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS public.zalo_sender_outcomes (
 id uuid PRIMARY KEY,kind text NOT NULL CHECK(kind IN('sent','empty','limited','failed','uncertain')),
 detail text,created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.zalo_sender_runtime ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.zalo_sender_outcomes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.zalo_sender_runtime,public.zalo_sender_outcomes FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.zalo_sender_can_run()
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE s public.zalo_sender_runtime;
BEGIN
 PERFORM 1 FROM public.mindup_zalo_dispatch_control WHERE id=1 FOR UPDATE;
 SELECT * INTO s FROM public.zalo_sender_runtime WHERE id=1 FOR UPDATE;
 IF s.state IN('cooldown','scheduled') AND s.resume_at<=now() THEN
  UPDATE public.zalo_sender_runtime SET state='running',resume_at=NULL,empty_streak=0,
   reason='Đã đến giờ tiếp tục',revision=revision+1,updated_at=now() WHERE id=1 RETURNING * INTO s;
 END IF;
 RETURN s.state='running';
END;$$;
REVOKE ALL ON FUNCTION public.zalo_sender_can_run() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.zalo_sender_can_run() TO service_role;

CREATE OR REPLACE FUNCTION public.get_zalo_sender_runtime()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
 IF auth.role() IS DISTINCT FROM 'service_role' AND NOT public.is_admin_actor() THEN RAISE EXCEPTION 'Admin required'; END IF;
 PERFORM public.zalo_sender_can_run();
 RETURN (SELECT to_jsonb(s)||jsonb_build_object('server_now',now(),'protocol',1,
  'waiting_retries',(SELECT count(*) FROM public.zalo_delivery_retry_jobs WHERE state='waiting'),
  'next_retry_at',(SELECT min(retry_at) FROM public.zalo_delivery_retry_jobs WHERE state='waiting')) FROM public.zalo_sender_runtime s WHERE id=1);
END;$$;
REVOKE ALL ON FUNCTION public.get_zalo_sender_runtime() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.get_zalo_sender_runtime() TO authenticated,service_role;

CREATE OR REPLACE FUNCTION public.record_zalo_sender_outcome(p_id uuid,p_kind text,p_detail text DEFAULT '')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE s public.zalo_sender_runtime; n int;wait_minutes int;
BEGIN
 IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'Service role required'; END IF;
 IF p_id IS NULL OR p_kind NOT IN('sent','empty','limited','failed','uncertain') THEN RAISE EXCEPTION 'Invalid outcome'; END IF;
 PERFORM public.zalo_sender_can_run();
 SELECT * INTO s FROM public.zalo_sender_runtime WHERE id=1 FOR UPDATE;
 INSERT INTO public.zalo_sender_outcomes(id,kind,detail) VALUES(p_id,p_kind,left(p_detail,500)) ON CONFLICT DO NOTHING;
 GET DIAGNOSTICS n=ROW_COUNT;
 IF n=0 THEN RETURN public.get_zalo_sender_runtime(); END IF;
 -- Replayed old outcomes cannot reopen or extend a manual pause/cancellation.
 IF s.state='running' THEN
  IF p_kind IN('empty','limited') THEN
   s.empty_streak:=s.empty_streak+1;
   IF s.empty_streak>=3 OR p_kind='limited' THEN
    wait_minutes:=CASE WHEN s.cooldown_level=0 THEN 15 ELSE 60 END;
    UPDATE public.zalo_sender_runtime SET state='cooldown',resume_at=now()+make_interval(mins=>wait_minutes),
     reason=CASE WHEN p_kind='limited' THEN 'Zalo báo giới hạn gửi' ELSE '3 phản hồi rỗng liên tiếp; nghi luồng gửi đang bị hạn chế' END,
     empty_streak=0,cooldown_level=cooldown_level+1,revision=revision+1,last_result_at=now(),updated_at=now() WHERE id=1;
   ELSE UPDATE public.zalo_sender_runtime SET empty_streak=s.empty_streak,last_result_at=now(),updated_at=now() WHERE id=1;END IF;
  ELSE UPDATE public.zalo_sender_runtime SET empty_streak=0,last_result_at=now(),updated_at=now() WHERE id=1;END IF;
 ELSE UPDATE public.zalo_sender_runtime SET last_result_at=now() WHERE id=1; END IF;
 RETURN public.get_zalo_sender_runtime();
END;$$;
REVOKE ALL ON FUNCTION public.record_zalo_sender_outcome(uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.record_zalo_sender_outcome(uuid,text,text) TO service_role;

CREATE OR REPLACE FUNCTION public.control_zalo_sender(p_action text,p_revision bigint,p_resume_at timestamptz DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE s public.zalo_sender_runtime;
BEGIN
 IF NOT public.is_admin_actor() THEN RAISE EXCEPTION 'Admin required'; END IF;
 -- Same lock order as the claims before changing any individual queue rows.
 PERFORM 1 FROM public.mindup_zalo_dispatch_control WHERE id=1 FOR UPDATE;
 SELECT * INTO s FROM public.zalo_sender_runtime WHERE id=1 FOR UPDATE;
 IF p_revision IS DISTINCT FROM s.revision THEN RAISE EXCEPTION 'Trạng thái đã thay đổi; hãy tải lại trước khi thao tác';END IF;
 IF p_action NOT IN('resume','pause','schedule','cancel') OR p_action IS NULL THEN RAISE EXCEPTION 'Invalid action'; END IF;
 IF p_action='schedule' AND (p_resume_at IS NULL OR p_resume_at<=now() OR p_resume_at>now()+interval '7 days') THEN
  RAISE EXCEPTION 'Chọn giờ tiếp tục trong tương lai, tối đa 7 ngày';END IF;
 UPDATE public.zalo_sender_runtime SET state=CASE p_action WHEN 'resume' THEN 'running' WHEN 'pause' THEN 'paused' WHEN 'schedule' THEN 'scheduled' ELSE 'cancelled' END,
  resume_at=CASE WHEN p_action='schedule' THEN p_resume_at END,empty_streak=0,
  reason=CASE p_action WHEN 'resume' THEN 'Quản trị viên tiếp tục gửi' WHEN 'pause' THEN 'Quản trị viên tạm dừng' WHEN 'schedule' THEN 'Đã hẹn giờ tiếp tục' ELSE 'Đã hủy phần chưa gửi trong hàng đợi' END,
  revision=revision+1,updated_at=now() WHERE id=1;
 IF p_action IN('resume','schedule') THEN
  UPDATE public.mindup_zalo_dispatch_control SET paused=false WHERE id=1;
  UPDATE public.zalo_automation_state SET paused=false,reason=NULL WHERE id=1;
 END IF;
 IF p_action='cancel' THEN
  IF to_regclass('public.message_campaigns') IS NOT NULL THEN
   EXECUTE 'UPDATE public.message_campaigns SET state=''cancelled'',updated_at=now() WHERE state IN(''scheduled'',''paused'')';
  END IF;
  UPDATE public.zalo_outbox SET status='cancelled',error_message='Quản trị viên hủy phần còn lại',updated_at=now() WHERE status='pending';
  UPDATE public.zalo_tuition_receipts SET status='cancelled',error_message='Quản trị viên hủy phần còn lại',updated_at=now() WHERE status='pending';
  UPDATE public.zalo_tuition_deliveries SET status='cancelled',error_message='Quản trị viên hủy phần còn lại',updated_at=now() WHERE status IN('queued','not_found','not_friend','invited','greeted');
  UPDATE public.tuition_notice_jobs SET status='cancelled',error_message='Quản trị viên hủy phần còn lại',updated_at=now() WHERE status='queued';
  UPDATE public.automatic_tuition_reminders SET status='cancelled',error_message='Quản trị viên hủy phần còn lại',updated_at=now() WHERE status='queued';
  UPDATE public.zalo_delivery_retry_jobs SET state='closed',updated_at=now() WHERE state='waiting';
 END IF;
 RETURN public.get_zalo_sender_runtime();
END;$$;
REVOKE ALL ON FUNCTION public.control_zalo_sender(text,bigint,timestamptz) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.control_zalo_sender(text,bigint,timestamptz) TO authenticated;

-- Gate existing claims/slot reservations, retaining their own ACL/content/quiet-hours checks.
DO $patch$ DECLARE sig text;target regprocedure;source text;anchor text;returns_set boolean;
BEGIN
 FOREACH sig IN ARRAY ARRAY['claim_tuition_notification(boolean)','claim_automatic_tuition_reminder(date,integer)',
  'claim_next_mindup_zalo_dispatch(integer,integer,integer)','claim_mindup_zalo_message()',
  'claim_zalo_tuition_receipt()','claim_zalo_tuition_delivery()',
  'reserve_mindup_zalo_dispatch_slot(integer,integer,integer)',
  'reserve_automatic_tuition_dispatch_slot(uuid,uuid,integer,integer,integer)'] LOOP
  target:=to_regprocedure('public.'||sig);IF target IS NULL THEN CONTINUE; END IF;
  source:=pg_get_functiondef(target);
  IF position('zalo_sender_recovery_guard' IN source)>0 THEN CONTINUE;END IF;
  anchor:='IF auth.role() IS DISTINCT FROM ''service_role'' THEN RAISE EXCEPTION ''Service role required''; END IF;';
  IF position(anchor IN source)=0 THEN RAISE EXCEPTION 'Unknown sender claim authorization: %',sig;END IF;
  SELECT proretset INTO returns_set FROM pg_proc WHERE oid=target;
  EXECUTE replace(source,anchor,anchor||E'\n IF NOT public.zalo_sender_can_run() THEN RETURN'||CASE WHEN returns_set THEN '' ELSE ' NULL' END||E'; END IF; -- zalo_sender_recovery_guard\n');
 END LOOP;
END;$patch$;

DO $$DECLARE source text;BEGIN
 IF to_regprocedure('public.list_tuition_notification_rows(date)') IS NOT NULL THEN
  source:=pg_get_functiondef('public.list_tuition_notification_rows(date)'::regprocedure);
  IF position('bounded_retry_display' IN source)=0 THEN
   source:=replace(source,'j.status=''uncertain'' AND j.scan_pass=1',
    'EXISTS(SELECT 1 FROM public.zalo_delivery_retry_jobs retry WHERE retry.queue=''tuition_notice_jobs'' AND retry.job_id=j.id AND retry.state=''waiting'') /* bounded_retry_display */');
   EXECUTE source;
  END IF;
 END IF;
END;$$;

-- Enrich the existing permission-scoped/paginated recipient list, without exposing raw tables.
DO $$ BEGIN
 IF to_regprocedure('public.list_zalo_recipient_status(text,text,integer,text,text)') IS NOT NULL
  AND to_regprocedure('public.list_zalo_recipient_status_before_recovery(text,text,integer,text,text)') IS NULL THEN
  ALTER FUNCTION public.list_zalo_recipient_status(text,text,integer,text,text) RENAME TO list_zalo_recipient_status_before_recovery;
 END IF;
END;$$;
CREATE OR REPLACE FUNCTION public.list_zalo_recipient_status(p_category text,p_batch text DEFAULT NULL,p_offset integer DEFAULT 0,p_state text DEFAULT NULL,p_class text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
DECLARE rows jsonb;
BEGIN
 rows:=public.list_zalo_recipient_status_before_recovery(p_category,p_batch,p_offset,p_state,p_class);
 RETURN (SELECT coalesce(jsonb_agg(e.value||jsonb_build_object('retry_state',r.state,'retry_at',r.retry_at,
  'awaiting_second_scan',coalesce(r.state='waiting',false)) ORDER BY e.ordinality),'[]')
  FROM jsonb_array_elements(rows) WITH ORDINALITY e(value,ordinality)
  LEFT JOIN public.zalo_delivery_retry_jobs r ON r.job_id=(e.value->>'id')::uuid
   AND r.queue=CASE e.value->>'queue' WHEN 'web' THEN 'zalo_outbox' WHEN 'notice' THEN 'tuition_notice_jobs'
    WHEN 'receipt' THEN 'zalo_tuition_receipts' WHEN 'tuition' THEN 'zalo_tuition_deliveries' WHEN 'automatic_tuition' THEN 'automatic_tuition_reminders' END);
END;$$;
REVOKE ALL ON FUNCTION public.list_zalo_recipient_status(text,text,integer,text,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.list_zalo_recipient_status(text,text,integer,text,text) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
