BEGIN;
ALTER TABLE public.classes ADD COLUMN IF NOT EXISTS tuition_history jsonb NOT NULL DEFAULT '[]';
ALTER TABLE public.tuition_payments ADD COLUMN IF NOT EXISTS tuition_rate_snapshots jsonb NOT NULL DEFAULT '{}';
ALTER TABLE public.tuition_payments ADD COLUMN IF NOT EXISTS tuition_rate_refresh_needed boolean NOT NULL DEFAULT false;

UPDATE public.classes SET tuition_history=jsonb_build_array(jsonb_build_object(
  'effective_from','0001-01-01','tuition_type',tuition_type,'tuition_fee',tuition_fee,'makeup_fee',makeup_fee))
WHERE tuition_history='[]'::jsonb;

CREATE OR REPLACE FUNCTION public.class_tuition_rate(p_class uuid,p_month date,p_student uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
 SELECT coalesce((
   SELECT rate FROM jsonb_array_elements(coalesce(
     (SELECT p.tuition_rate_snapshots->p_class::text FROM public.tuition_payments p
      WHERE p.student_id=p_student AND p.month=date_trunc('month',p_month)::date),
     c.tuition_history)) rate
   WHERE (rate->>'effective_from')::date<=date_trunc('month',p_month)::date
   ORDER BY (rate->>'effective_from')::date DESC LIMIT 1
 ),jsonb_build_object('tuition_type',c.tuition_type,'tuition_fee',c.tuition_fee,'makeup_fee',c.makeup_fee))
 FROM public.classes c WHERE c.id=p_class;
$$;
REVOKE ALL ON FUNCTION public.class_tuition_rate(uuid,date,uuid) FROM PUBLIC,anon,authenticated;

CREATE TABLE IF NOT EXISTS public.class_tuition_rate_changes (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),class_id uuid NOT NULL REFERENCES public.classes(id),
 changed_by uuid,changed_at timestamptz NOT NULL DEFAULT now(),effective_from date NOT NULL,
 old_history jsonb NOT NULL,new_history jsonb NOT NULL,reason text NOT NULL
);
ALTER TABLE public.class_tuition_rate_changes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.class_tuition_rate_changes FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.guard_class_tuition_history()
RETURNS trigger LANGUAGE plpgsql SET search_path=public AS $$
BEGIN
 IF TG_OP='INSERT' THEN
   NEW.tuition_history:=jsonb_build_array(jsonb_build_object('effective_from','0001-01-01',
     'tuition_type',NEW.tuition_type,'tuition_fee',NEW.tuition_fee,'makeup_fee',NEW.makeup_fee));
 ELSIF (NEW.tuition_history,NEW.tuition_fee,NEW.tuition_type,NEW.makeup_fee)
     IS DISTINCT FROM (OLD.tuition_history,OLD.tuition_fee,OLD.tuition_type,OLD.makeup_fee)
     AND current_setting('mindup.saving_tuition_rate',true) IS DISTINCT FROM NEW.id::text THEN
   RAISE EXCEPTION 'Hãy đổi học phí bằng chức năng chọn tháng áp dụng. Tải lại trang lớp học.';
 END IF;
 RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS guard_class_tuition_history ON public.classes;
CREATE TRIGGER guard_class_tuition_history BEFORE INSERT OR UPDATE ON public.classes
FOR EACH ROW EXECUTE FUNCTION public.guard_class_tuition_history();

CREATE OR REPLACE FUNCTION public.save_class_tuition_rate(
 p_class uuid,p_month date,p_type text,p_fee numeric,p_makeup numeric,p_expected_history jsonb,p_reason text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE cls public.classes; history jsonb; entry jsonb; current_rate jsonb; until_month date; protected_count int;
BEGIN
 IF auth.uid() IS NULL OR (coalesce(public.mindup_is_admin(auth.uid()),false) OR coalesce(public.has_app_permission('classes.manage'),false)) IS NOT TRUE THEN
   RAISE EXCEPTION 'Class management permission required';
 END IF;
 IF p_month IS NULL OR p_month<date '2000-01-01' OR p_month<>date_trunc('month',p_month)::date
   OR p_type IS NULL OR p_type NOT IN ('per_session','per_month','per_course')
   OR p_fee IS NULL OR p_fee<0 OR p_fee>1000000000 OR p_fee<>round(p_fee)
   OR (p_makeup IS NOT NULL AND (p_makeup<0 OR p_makeup>1000000000 OR p_makeup<>round(p_makeup)))
   OR nullif(trim(p_reason),'') IS NULL OR length(p_reason)>500 THEN RAISE EXCEPTION 'Invalid rate'; END IF;
 SELECT * INTO cls FROM public.classes WHERE id=p_class FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Class not found'; END IF;
 IF cls.tuition_history IS DISTINCT FROM p_expected_history THEN RAISE EXCEPTION 'Học phí đã thay đổi trên máy khác. Tải lại lớp trước khi lưu.'; END IF;

 SELECT min((r->>'effective_from')::date) INTO until_month
 FROM jsonb_array_elements(cls.tuition_history) r WHERE (r->>'effective_from')::date>p_month;
 entry:=jsonb_build_object('effective_from',p_month,'tuition_type',p_type,'tuition_fee',p_fee,'makeup_fee',p_makeup);
 SELECT coalesce(jsonb_agg(r ORDER BY r->>'effective_from'),'[]') INTO history
 FROM (SELECT r FROM jsonb_array_elements(cls.tuition_history) r WHERE r->>'effective_from'<>p_month::text
       UNION ALL SELECT entry) versions;
 IF history=cls.tuition_history THEN RETURN jsonb_build_object('protected_payments',0); END IF;

 -- Preserve the prior rates for paid/locked months until the operator explicitly recalculates.
 UPDATE public.tuition_payments p SET tuition_rate_snapshots=
   coalesce(p.tuition_rate_snapshots,'{}')||jsonb_build_object(p_class::text,cls.tuition_history)
 WHERE p.month>=p_month AND (until_month IS NULL OR p.month<until_month)
   AND (p.locked_at IS NOT NULL OR p.amount_paid>0)
   AND NOT coalesce(p.tuition_rate_snapshots,'{}') ? p_class::text
   AND EXISTS (SELECT 1 FROM public.class_students cs WHERE cs.class_id=p_class AND cs.student_id=p.student_id
     AND (cs.joined_at IS NULL OR cs.joined_at::date<p.month+interval '1 month')
     AND (cs.left_at IS NULL OR cs.left_at::date>=p.month));
 GET DIAGNOSTICS protected_count=ROW_COUNT;
 UPDATE public.tuition_payments p SET tuition_rate_refresh_needed=true
 WHERE p.month>=p_month AND (until_month IS NULL OR p.month<until_month)
   AND p.locked_at IS NULL AND coalesce(p.amount_paid,0)=0
   AND EXISTS(SELECT 1 FROM public.class_students cs WHERE cs.class_id=p_class AND cs.student_id=p.student_id
     AND (cs.joined_at IS NULL OR cs.joined_at::date<p.month+interval '1 month')
     AND (cs.left_at IS NULL OR cs.left_at::date>=p.month));
 SELECT r INTO current_rate FROM jsonb_array_elements(history) r
 WHERE (r->>'effective_from')::date<=date_trunc('month',now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
 ORDER BY r->>'effective_from' DESC LIMIT 1;
 PERFORM set_config('mindup.saving_tuition_rate',p_class::text,true);
 UPDATE public.classes SET tuition_history=history,
   tuition_type=(jsonb_populate_record(NULL::public.classes,current_rate)).tuition_type,
   tuition_fee=(current_rate->>'tuition_fee')::numeric,makeup_fee=(current_rate->>'makeup_fee')::numeric
 WHERE id=p_class;
 PERFORM set_config('mindup.saving_tuition_rate','',true);
 INSERT INTO public.class_tuition_rate_changes(class_id,changed_by,effective_from,old_history,new_history,reason)
 VALUES(p_class,auth.uid(),p_month,cls.tuition_history,history,trim(p_reason));
 RETURN jsonb_build_object('protected_payments',protected_count,'history',history);
END;
$$;
REVOKE ALL ON FUNCTION public.save_class_tuition_rate(uuid,date,text,numeric,numeric,jsonb,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.save_class_tuition_rate(uuid,date,text,numeric,numeric,jsonb,text) TO authenticated;

CREATE OR REPLACE FUNCTION public.confirm_tuition_rate_adjustment(
 p_student uuid,p_month date,p_expected_snapshots jsonb,p_expected_paid numeric,p_expected_due numeric,p_rows jsonb
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE payment public.tuition_payments; due numeric; gross numeric; components jsonb; snapshot jsonb;
BEGIN
 IF auth.uid() IS NULL OR (coalesce(public.mindup_is_admin(auth.uid()),false) OR
   (coalesce(public.has_app_permission('tuition.lock'),false) AND coalesce(public.has_app_permission('tuition.view_all'),false))) IS NOT TRUE THEN
   RAISE EXCEPTION 'Tuition adjustment permission required';
 END IF;
 IF p_month IS NULL OR p_month<>date_trunc('month',p_month)::date OR jsonb_typeof(p_rows) IS DISTINCT FROM 'array'
   OR jsonb_array_length(p_rows) NOT BETWEEN 1 AND 100 OR p_expected_snapshots IS NULL OR p_expected_snapshots='{}' THEN
   RAISE EXCEPTION 'Invalid adjustment';
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_student::text,0));
 SELECT * INTO payment FROM public.tuition_payments WHERE student_id=p_student AND month=p_month FOR UPDATE;
 IF NOT FOUND OR payment.tuition_rate_snapshots IS DISTINCT FROM p_expected_snapshots
   OR payment.amount_paid IS DISTINCT FROM p_expected_paid OR payment.amount_due IS DISTINCT FROM p_expected_due THEN
   RAISE EXCEPTION 'Học phí hoặc khoản thu đã thay đổi. Tải lại trang và kiểm tra.';
 END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_rows) r WHERE
   nullif(r->>'class_id','') IS NULL OR (r->>'amount')::numeric IS NULL OR (r->>'amount')::numeric<0
   OR (r->>'amount')::numeric<>round((r->>'amount')::numeric)
   OR (r->>'gross_amount')::numeric IS NULL OR (r->>'gross_amount')::numeric<(r->>'amount')::numeric
   OR (r->>'percent')::numeric IS NULL OR (r->>'percent')::numeric NOT BETWEEN 0 AND 100
   OR (r->>'amount')::numeric<>(r->>'gross_amount')::numeric-round((r->>'gross_amount')::numeric*(r->>'percent')::numeric/100))
   OR (SELECT count(*)<>count(DISTINCT r->>'class_id') FROM jsonb_array_elements(p_rows) r)
 THEN RAISE EXCEPTION 'Invalid component'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_rows) r JOIN public.classes c ON c.id=(r->>'class_id')::uuid
   WHERE r->'history' IS DISTINCT FROM c.tuition_history) THEN
   RAISE EXCEPTION 'Mức học phí đã thay đổi. Tải lại trang và kiểm tra.';
 END IF;
 SELECT sum((r->>'amount')::numeric),sum((r->>'gross_amount')::numeric),
   jsonb_agg(jsonb_build_object('class_id',r->>'class_id','amount',(r->>'gross_amount')::numeric,'percent',(r->>'percent')::numeric)),
   jsonb_build_object('amount',sum((r->>'amount')::numeric),'amount_paid',payment.amount_paid,
     'classes',jsonb_agg(jsonb_build_object('classId',r->>'class_id','amount',(r->>'amount')::numeric,
       'present',r->'present','absent',r->'absent','makeup',r->'makeup')))
 INTO due,gross,components,snapshot FROM jsonb_array_elements(p_rows) r;
 UPDATE public.tuition_payments SET amount_due=due,gross_amount=gross,discount_amount=gross-due,
   gross_components=components,tuition_rate_snapshots='{}',tuition_rate_refresh_needed=false,
   locked_at=now(),locked_by=auth.uid(),locked_snapshot=snapshot,updated_at=now()
 WHERE id=payment.id;
 INSERT INTO public.class_tuition_rate_changes(class_id,changed_by,effective_from,old_history,new_history,reason)
 SELECT key::uuid,auth.uid(),p_month,value,'[]'::jsonb,
   'Đã xác nhận điều chỉnh học phí học sinh '||p_student||': '||payment.amount_due||' -> '||due
 FROM jsonb_each(payment.tuition_rate_snapshots);
END;
$$;
REVOKE ALL ON FUNCTION public.confirm_tuition_rate_adjustment(uuid,date,jsonb,numeric,numeric,jsonb) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.confirm_tuition_rate_adjustment(uuid,date,jsonb,numeric,numeric,jsonb) TO authenticated;

-- Update server-side scheduled tuition and the legacy context without changing their authorization.
DO $upgrade$
DECLARE definition text;
BEGIN
 IF to_regprocedure('public.scheduled_tuition_components(uuid,date)') IS NOT NULL THEN
   definition:=pg_get_functiondef('public.scheduled_tuition_components(uuid,date)'::regprocedure);
   definition:=replace(definition,'cls.tuition_type::text','(public.class_tuition_rate(cls.id,p_month,p_student)->>''tuition_type'')');
   definition:=replace(definition,'coalesce(cls.tuition_fee,0)','coalesce((public.class_tuition_rate(cls.id,p_month,p_student)->>''tuition_fee'')::numeric,0)');
   EXECUTE definition;
 END IF;
 IF to_regprocedure('public.automatic_tuition_config()') IS NOT NULL THEN
   definition:=pg_get_functiondef('public.automatic_tuition_config()'::regprocedure);
   definition:=replace(definition,'c.tuition_type,c.tuition_fee,c.makeup_fee,','c.tuition_type,c.tuition_fee,c.makeup_fee,c.tuition_history,');
   definition:=replace(definition,'student_id,month,locked_at,gross_components FROM','student_id,month,locked_at,gross_components,tuition_rate_snapshots FROM');
   EXECUTE definition;
 END IF;
 IF to_regprocedure('public.refresh_scheduled_tuition(uuid,date)') IS NOT NULL THEN
   definition:=pg_get_functiondef('public.refresh_scheduled_tuition(uuid,date)'::regprocedure);
   IF position('tuition_rate_refresh_needed' IN definition)=0 THEN
     definition:=replace(definition,'updated_at=now()','tuition_rate_refresh_needed=false,updated_at=now()');
     definition:=replace(definition,'WHERE (tuition_payments.amount_due','WHERE tuition_payments.tuition_rate_refresh_needed OR (tuition_payments.amount_due');
   END IF;
   EXECUTE definition;
 END IF;
 IF to_regprocedure('public.save_tuition_discount_basis(date,jsonb)') IS NOT NULL THEN
   definition:=pg_get_functiondef('public.save_tuition_discount_basis(date,jsonb)'::regprocedure);
   IF position('tuition_rate_refresh_needed' IN definition)=0 THEN
     definition:=replace(definition,'updated_at=now()','tuition_rate_refresh_needed=false,updated_at=now()');
   END IF;
   EXECUTE definition;
 END IF;
 IF to_regprocedure('public.tuition_notice_context(uuid,date,uuid[])') IS NOT NULL THEN
   definition:=pg_get_functiondef('public.tuition_notice_context(uuid,date,uuid[])'::regprocedure);
   IF position('tuition_rate_refresh_needed' IN definition)=0 THEN
     definition:=replace(definition,'SELECT coalesce(jsonb_agg(c ORDER BY c->>''student_id'')', $guard$
 IF EXISTS(SELECT 1 FROM public.tuition_payments p WHERE p.month<=p_month AND p.tuition_rate_refresh_needed
   AND (p_students IS NULL OR p.student_id=ANY(p_students))
   AND EXISTS(SELECT 1 FROM public.parent_students ps WHERE ps.student_id=p.student_id AND ps.parent_id=p_parent AND ps.revoked_at IS NULL)) THEN
   RAISE EXCEPTION 'Học phí đã đổi. Mở các tháng liên quan trong trang Học phí để cập nhật trước khi gửi.';
 END IF;
 SELECT coalesce(jsonb_agg(c ORDER BY c->>'student_id')$guard$);
   END IF;
   EXECUTE definition;
 END IF;
END;
$upgrade$;
COMMIT;
