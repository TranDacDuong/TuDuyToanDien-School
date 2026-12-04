BEGIN;
CREATE TABLE public.zalo_pending_wakeups (
 kind text PRIMARY KEY CHECK (kind IN ('dispatch','parents','groups','storage','links','all')),
 signal_id uuid NOT NULL DEFAULT gen_random_uuid(),
 retry_at timestamptz NOT NULL DEFAULT (now() + interval '10 minutes')
);
ALTER TABLE public.zalo_pending_wakeups ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.zalo_pending_wakeups FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.broadcast_zalo_wakeup(p_kind text,p_signal uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE topic_name text;
BEGIN
 SELECT topic INTO topic_name FROM public.zalo_work_wakeup_config WHERE id=1;
 IF topic_name IS NOT NULL THEN
  PERFORM realtime.send(jsonb_build_object('kind',p_kind,'signalId',p_signal),'work',topic_name,false);
 END IF;
EXCEPTION WHEN OTHERS THEN
 RAISE WARNING 'Zalo work hint unavailable; durable retry remains pending';
END;$$;

CREATE OR REPLACE FUNCTION public.notify_zalo_worker()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE n jsonb; o jsonb; signal uuid; first_retry timestamptz; due timestamptz;
BEGIN
 n:=to_jsonb(NEW);
 IF TG_OP='UPDATE' THEN
  o:=to_jsonb(OLD);
  IF TG_TABLE_NAME='mindup_zalo_dispatch_control' AND n->'paused' IS NOT DISTINCT FROM o->'paused' THEN RETURN NEW; END IF;
  IF n->>'status' IN('processing','sent','success','failed','uncertain','cancelled','completed')
    AND n->'manual_check_requested_at' IS NOT DISTINCT FROM o->'manual_check_requested_at'
    AND n->'manual_requested' IS NOT DISTINCT FROM o->'manual_requested' THEN RETURN NEW; END IF;
  IF (n-'updated_at'-'lease_until'-'last_seen_at'-'last_checked_at')=
     (o-'updated_at'-'lease_until'-'last_seen_at'-'last_checked_at') THEN RETURN NEW; END IF;
 END IF;
 first_retry:=clock_timestamp()+interval '10 minutes';
 INSERT INTO public.zalo_pending_wakeups(kind,retry_at) VALUES(TG_ARGV[0],first_retry)
 ON CONFLICT(kind) DO UPDATE SET signal_id=excluded.signal_id
 RETURNING signal_id,retry_at INTO signal,due;
 IF due=first_retry THEN PERFORM public.broadcast_zalo_wakeup(TG_ARGV[0],signal); END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END;$$;

CREATE TRIGGER zalo_sender_control_wakeup AFTER UPDATE OF state,resume_at ON public.zalo_sender_runtime
FOR EACH ROW WHEN (OLD.state IS DISTINCT FROM NEW.state OR OLD.resume_at IS DISTINCT FROM NEW.resume_at)
EXECUTE FUNCTION public.notify_zalo_worker('dispatch');

CREATE FUNCTION public.acknowledge_zalo_wakeups(p_ids uuid[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 DELETE FROM public.zalo_pending_wakeups WHERE signal_id=ANY(p_ids);
 RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('kind',kind,'signalId',signal_id)),'[]'::jsonb)
  FROM public.zalo_pending_wakeups);
END;
$$;
CREATE FUNCTION public.retry_zalo_wakeups()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE signal record;
BEGIN
 FOR signal IN
  UPDATE public.zalo_pending_wakeups SET retry_at=now()+interval '10 minutes'
  WHERE retry_at<=now() RETURNING kind,signal_id
 LOOP
  PERFORM public.broadcast_zalo_wakeup(signal.kind,signal.signal_id);
 END LOOP;
END;$$;

-- A null shared claim can still mean pacing, a blocked job, or a future retry.
CREATE FUNCTION public.zalo_dispatch_poll_hint(p_automatic_allowed boolean)
RETURNS integer LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
 SELECT CASE WHEN
  EXISTS(SELECT 1 FROM public.zalo_outbox WHERE status IN ('pending','processing'))
  OR EXISTS(SELECT 1 FROM public.zalo_tuition_receipts WHERE status IN ('pending','processing'))
  OR EXISTS(SELECT 1 FROM public.zalo_tuition_deliveries WHERE status IN ('queued','processing'))
  OR EXISTS(SELECT 1 FROM public.tuition_notice_jobs WHERE NOT paused AND status IN ('queued','uncertain')
    AND (source<>'automatic' OR p_automatic_allowed)
    AND (status='queued' OR (scan_pass=1 AND scan_attempts<2)))
  OR (p_automatic_allowed AND EXISTS(SELECT 1 FROM public.automatic_tuition_reminders WHERE status='queued'))
 THEN 10000 ELSE coalesce((
  SELECT greatest(500,least(3600000,ceil(extract(epoch FROM min(retry_at)-now())*1000)))::integer
  FROM public.zalo_delivery_retry_jobs WHERE state='waiting'
 ),3600000) END;
$$;

REVOKE ALL ON FUNCTION public.broadcast_zalo_wakeup(text,uuid),public.notify_zalo_worker(),
 public.acknowledge_zalo_wakeups(uuid[]),public.retry_zalo_wakeups(),public.zalo_dispatch_poll_hint(boolean)
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.acknowledge_zalo_wakeups(uuid[]),public.zalo_dispatch_poll_hint(boolean) TO service_role;
SELECT cron.schedule('mindup-zalo-wakeup-retry','* * * * *','SELECT public.retry_zalo_wakeups()');
COMMIT;
