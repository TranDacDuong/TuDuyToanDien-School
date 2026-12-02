-- Apply after SQL resume acknowledged notice parts.sql and the current tuition migrations.
-- Only NEW, explicitly proven-not-sent failures are enrolled. No historical replay.
BEGIN;
CREATE TABLE IF NOT EXISTS public.zalo_delivery_retry_jobs (
 queue text NOT NULL CHECK(queue IN('zalo_outbox','zalo_tuition_receipts','zalo_tuition_deliveries','tuition_notice_jobs','automatic_tuition_reminders')),
 job_id uuid NOT NULL, retry_at timestamptz NOT NULL DEFAULT now()+interval '5 minutes',
 state text NOT NULL DEFAULT 'waiting' CHECK(state IN('waiting','requeued','closed')),
 first_error text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(queue,job_id)
);
ALTER TABLE public.zalo_delivery_retry_jobs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.zalo_delivery_retry_jobs FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.zalo_delivery_retry_jobs TO service_role;

-- A manual pause reached just before the SDK call is a deferral, not a send attempt.
CREATE OR REPLACE FUNCTION public.defer_zalo_sender_job()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
 IF OLD.status='processing' AND NEW.status IN('failed','uncertain') AND position('[deferred:sender] ' IN NEW.error_message)>0 THEN
  NEW.status:=CASE WHEN TG_TABLE_NAME IN('zalo_outbox','zalo_tuition_receipts') THEN 'pending' ELSE 'queued' END;
  IF TG_TABLE_NAME='zalo_outbox' THEN NEW.locked_until:=NULL;NEW.attempts:=greatest(0,NEW.attempts-1);
  ELSE NEW.lease_until:=NULL;END IF;
  IF TG_TABLE_NAME='zalo_tuition_receipts' THEN NEW.attempts:=greatest(0,NEW.attempts-1);END IF;
  IF TG_TABLE_NAME IN('tuition_notice_jobs','automatic_tuition_reminders') THEN NEW.part_started:=false;NEW.token:=NULL;END IF;
 END IF;
 RETURN NEW;
END;$$;
REVOKE ALL ON FUNCTION public.defer_zalo_sender_job() FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.capture_zalo_delivery_retry()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
 IF NEW.status IN('failed','uncertain') AND OLD.status='processing'
   AND coalesce((to_jsonb(NEW)->>'attempts')::int,(to_jsonb(NEW)->>'scan_attempts')::int,1)<=1
   AND position('[retryable:not-sent] ' IN NEW.error_message)>0 THEN
   INSERT INTO public.zalo_delivery_retry_jobs(queue,job_id,first_error)
    VALUES(TG_TABLE_NAME,NEW.id,NEW.error_message) ON CONFLICT DO NOTHING;
 END IF;
 RETURN NEW;
END;$$;
REVOKE ALL ON FUNCTION public.capture_zalo_delivery_retry() FROM PUBLIC,anon,authenticated;
DO $$DECLARE tab text;BEGIN
 FOREACH tab IN ARRAY ARRAY['zalo_outbox','zalo_tuition_receipts','zalo_tuition_deliveries','tuition_notice_jobs','automatic_tuition_reminders'] LOOP
  EXECUTE format('DROP TRIGGER IF EXISTS bounded_delivery_retry ON public.%I',tab);
  EXECUTE format('DROP TRIGGER IF EXISTS defer_sender_job ON public.%I',tab);
  EXECUTE format('CREATE TRIGGER defer_sender_job BEFORE UPDATE OF status ON public.%I FOR EACH ROW EXECUTE FUNCTION public.defer_zalo_sender_job()',tab);
  EXECUTE format('CREATE TRIGGER bounded_delivery_retry AFTER UPDATE OF status ON public.%I FOR EACH ROW EXECUTE FUNCTION public.capture_zalo_delivery_retry()',tab);
 END LOOP;
END;$$;

CREATE OR REPLACE FUNCTION public.process_zalo_delivery_retries()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE r record; n int:=0; changed int; target text;
BEGIN
 IF NOT pg_try_advisory_xact_lock(hashtextextended('bounded-zalo-retries',0)) THEN RETURN 0; END IF;
 FOR r IN SELECT * FROM public.zalo_delivery_retry_jobs WHERE state='waiting' AND retry_at<=now()
  ORDER BY retry_at,job_id FOR UPDATE SKIP LOCKED LIMIT 30 LOOP
  changed:=0;
  IF r.queue NOT IN('zalo_outbox','zalo_tuition_receipts','zalo_tuition_deliveries','tuition_notice_jobs','automatic_tuition_reminders') THEN
   RAISE EXCEPTION 'Invalid queue';
  END IF;
  IF r.queue='tuition_notice_jobs' THEN
   UPDATE public.tuition_notice_jobs SET status='queued',token=NULL,lease_until=NULL,part_started=false,
    scan_pass=2,scan_started=false,revision=revision+1,error_message=NULL,updated_at=now()
    WHERE id=r.job_id AND status='uncertain' AND error_message LIKE '%[retryable:not-sent] %';
   GET DIAGNOSTICS changed=ROW_COUNT;
  ELSIF r.queue='automatic_tuition_reminders' THEN
   UPDATE public.automatic_tuition_reminders SET status='queued',token=NULL,lease_until=NULL,part_started=false,
    scan_pass=2,scan_started=false,retry_count=retry_count+1,error_message=NULL,updated_at=now()
    WHERE id=r.job_id AND status='uncertain' AND error_message LIKE '%[retryable:not-sent] %';
   GET DIAGNOSTICS changed=ROW_COUNT;
  ELSE
   -- Queue identifiers come exclusively from the constrained internal ledger.
   target:=CASE WHEN r.queue='zalo_tuition_deliveries' THEN 'queued' ELSE 'pending' END;
   EXECUTE format('UPDATE public.%I SET status=$1,%I=NULL,error_message=NULL,updated_at=now() WHERE id=$2 AND status=''failed'' AND error_message LIKE ''%%[retryable:not-sent] %%''',
    r.queue,CASE WHEN r.queue='zalo_outbox' THEN 'locked_until' ELSE 'lease_until' END) USING target,r.job_id;
   GET DIAGNOSTICS changed=ROW_COUNT;
  END IF;
  UPDATE public.zalo_delivery_retry_jobs SET state=CASE WHEN changed>0 THEN 'requeued' ELSE 'closed' END,updated_at=now()
   WHERE queue=r.queue AND job_id=r.job_id;
  n:=n+changed;
 END LOOP;
 RETURN n;
END;$$;
REVOKE ALL ON FUNCTION public.process_zalo_delivery_retries() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.process_zalo_delivery_retries() TO service_role;

CREATE OR REPLACE FUNCTION public.get_zalo_delivery_retry_status()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
BEGIN
 IF NOT public.is_admin_actor() THEN RAISE EXCEPTION 'Admin required'; END IF;
 RETURN (SELECT jsonb_build_object('waiting',count(*) FILTER(WHERE state='waiting'),
  'nextRetryAt',min(retry_at) FILTER(WHERE state='waiting')) FROM public.zalo_delivery_retry_jobs);
END;$$;
REVOKE ALL ON FUNCTION public.get_zalo_delivery_retry_status() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.get_zalo_delivery_retry_status() TO authenticated;

-- Keep existing claim validation, permissions, quiet hours, cancellation and paid-debt guards.
-- Disable the old blanket second sweep: an uncertain send must never be replayed blindly.
DO $migration$
DECLARE source text; target regprocedure; anchor text;
BEGIN
 FOREACH target IN ARRAY ARRAY[
  'public.claim_tuition_notification(boolean)'::regprocedure,
  'public.claim_automatic_tuition_reminder(date,integer)'::regprocedure,
  'public.claim_next_mindup_zalo_dispatch(integer,integer,integer)'::regprocedure] LOOP
  source:=pg_get_functiondef(target);
  IF position('bounded_zalo_retry_maintenance' IN source)=0 THEN
   anchor:='IF auth.role() IS DISTINCT FROM ''service_role'' THEN RAISE EXCEPTION ''Service role required''; END IF;';
   IF position(anchor IN source)=0 THEN RAISE EXCEPTION 'Unknown claim authorization: %',target; END IF;
   source:=replace(source,anchor,anchor||E'\n PERFORM public.process_zalo_delivery_retries(); -- bounded_zalo_retry_maintenance\n');
   IF target='public.claim_tuition_notification(boolean)'::regprocedure THEN
    anchor:='WHERE j.status=''uncertain'' AND j.scan_pass=1 AND j.scan_attempts<2 AND NOT j.paused';
    IF position(anchor IN source)=0 THEN RAISE EXCEPTION 'Unknown notice second sweep'; END IF;
    source:=replace(source,anchor,'WHERE false AND j.status=''uncertain'' AND j.scan_pass=1 AND j.scan_attempts<2 AND NOT j.paused');
   ELSIF target='public.claim_automatic_tuition_reminder(date,integer)'::regprocedure THEN
    anchor:='WHERE r.status=''uncertain'' AND r.scan_pass=1 AND r.scan_attempts<2';
    IF position(anchor IN source)=0 THEN RAISE EXCEPTION 'Unknown automatic second sweep'; END IF;
    source:=replace(source,anchor,'WHERE false AND r.status=''uncertain'' AND r.scan_pass=1 AND r.scan_attempts<2');
   END IF;
   EXECUTE source;
  END IF;
 END LOOP;
END;$migration$;
COMMIT;
