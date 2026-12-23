BEGIN;

-- A previous enrollment is required. Preserve any month with overlapping
-- enrollment, recorded participation, or a completed supplementary lesson.
CREATE OR REPLACE FUNCTION public.tuition_no_activity_after_stop(p_student uuid, p_month date)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
 SELECT EXISTS (
   SELECT 1 FROM public.class_students cs
   WHERE cs.student_id=p_student AND NOT coalesce(cs.is_trial,false)
     AND cs.left_at::date<p_month
 ) AND NOT EXISTS (
   SELECT 1 FROM public.class_students cs
   WHERE cs.student_id=p_student AND NOT coalesce(cs.is_trial,false)
     AND cs.joined_at::date<p_month+interval '1 month'
     AND (cs.left_at IS NULL OR cs.left_at::date>=p_month)
 ) AND NOT EXISTS (
   SELECT 1 FROM public.attendance a
   WHERE a.student_id=p_student AND a.date>=p_month AND a.date<p_month+interval '1 month'
     AND a.status::text IN ('present','makeup','late')
 ) AND NOT EXISTS (
   SELECT 1 FROM public.supplementary_session_students st
   JOIN public.supplementary_sessions s ON s.id=st.session_id
   WHERE st.student_id=p_student AND s.status='completed'
     AND s.session_date>=p_month AND s.session_date<p_month+interval '1 month'
     AND coalesce(st.tuition_fee,s.fee_per_student,0)>0
 );
$$;
REVOKE ALL ON FUNCTION public.tuition_no_activity_after_stop(uuid,date) FROM PUBLIC,anon,authenticated;

-- Prevent stale clients and queue preparation from reinstating the balance.
CREATE OR REPLACE FUNCTION public.guard_tuition_after_stop()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
 -- An upsert fires BEFORE INSERT even when it will update a locked record.
 IF TG_OP='INSERT' AND EXISTS (SELECT 1 FROM public.tuition_payments p
   WHERE p.student_id=NEW.student_id AND p.month=NEW.month AND p.locked_at IS NOT NULL) THEN
   RETURN NEW;
 END IF;
 IF NEW.locked_at IS NULL AND NEW.amount_due>0
   AND public.tuition_no_activity_after_stop(NEW.student_id,NEW.month) THEN
   NEW.amount_due:=0;
   NEW.gross_amount:=0;
   NEW.discount_amount:=0;
   NEW.gross_components:='[]'::jsonb;
   NEW.tuition_rate_snapshots:='{}'::jsonb;
   NEW.tuition_rate_refresh_needed:=false;
   NEW.updated_at:=now();
 END IF;
 RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.guard_tuition_after_stop() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS guard_tuition_after_stop ON public.tuition_payments;
CREATE TRIGGER guard_tuition_after_stop BEFORE INSERT OR UPDATE OF amount_due,gross_amount,gross_components
 ON public.tuition_payments FOR EACH ROW EXECUTE FUNCTION public.guard_tuition_after_stop();

-- Reconcile existing unclosed amounts when the last enrollment ends.
CREATE OR REPLACE FUNCTION public.reconcile_tuition_after_stop()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
 UPDATE public.tuition_payments p SET amount_due=0,gross_amount=0,discount_amount=0,
   gross_components='[]'::jsonb,tuition_rate_snapshots='{}'::jsonb,
   tuition_rate_refresh_needed=false,updated_at=now()
 WHERE p.student_id=NEW.student_id AND p.locked_at IS NULL AND p.amount_due>0
   AND p.month>NEW.left_at::date AND public.tuition_no_activity_after_stop(p.student_id,p.month);
 RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.reconcile_tuition_after_stop() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS reconcile_tuition_after_stop ON public.class_students;
CREATE TRIGGER reconcile_tuition_after_stop AFTER UPDATE OF left_at ON public.class_students
 FOR EACH ROW WHEN (NEW.left_at IS NOT NULL AND NEW.left_at IS DISTINCT FROM OLD.left_at)
 EXECUTE FUNCTION public.reconcile_tuition_after_stop();

-- Check the same condition at debt retrieval even if a stale row survives a
-- concurrent update. Keep the existing trial, credit and payment calculation.
DO $migration$
DECLARE definition text;
  anchor constant text := 'AND available.remaining>0';
BEGIN
 SELECT pg_get_functiondef('public.tuition_debt_snapshot(uuid,date)'::regprocedure) INTO definition;
 IF strpos(definition,'public.tuition_no_activity_after_stop')=0 THEN
   IF strpos(definition,anchor)=0 THEN RAISE EXCEPTION 'Unexpected tuition debt definition'; END IF;
   EXECUTE replace(definition,anchor,anchor||' AND (payment.locked_at IS NOT NULL OR NOT public.tuition_no_activity_after_stop(payment.student_id,payment.month))');
 END IF;
END;
$migration$;

-- Reconcile existing stale amounts; retain the record and actual payments.
WITH corrected AS (
 UPDATE public.tuition_payments p SET amount_due=0,gross_amount=0,discount_amount=0,
   gross_components='[]'::jsonb,tuition_rate_snapshots='{}'::jsonb,
   tuition_rate_refresh_needed=false,updated_at=now()
 WHERE p.locked_at IS NULL AND p.amount_due>0
   AND public.tuition_no_activity_after_stop(p.student_id,p.month)
 RETURNING p.student_id,p.month
)
SELECT count(*) AS corrected_rows FROM corrected;

COMMIT;
