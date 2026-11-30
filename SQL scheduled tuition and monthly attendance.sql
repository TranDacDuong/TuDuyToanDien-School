BEGIN;


ALTER TABLE public.tuition_payments ADD COLUMN IF NOT EXISTS credit_carried numeric;

CREATE OR REPLACE FUNCTION public.transfer_tuition_surplus(p_student uuid,p_month date,p_expected_paid numeric,p_amount_due numeric)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE source public.tuition_payments; target public.tuition_payments; surplus numeric; credit numeric; source_note text;
BEGIN
 IF auth.uid() IS NULL OR NOT coalesce(public.has_app_permission('tuition.surplus.manage'),false)
   OR NOT (public.mindup_is_admin(auth.uid()) OR public.has_app_permission('tuition.view_all')
     OR public.teacher_manages_student(p_student)) THEN RAISE EXCEPTION 'Không có quyền chuyển tiền thừa'; END IF;
 IF p_month IS NULL OR p_month<>date_trunc('month',p_month)::date OR p_amount_due IS NULL
   OR p_amount_due<0 OR p_amount_due<>trunc(p_amount_due) OR p_expected_paid IS NULL THEN
   RAISE EXCEPTION 'Thông tin chuyển tiền thừa không hợp lệ';
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_student::text,0));
 SELECT * INTO source FROM public.tuition_payments WHERE student_id=p_student AND month=p_month FOR UPDATE;
 IF NOT FOUND OR source.amount_paid IS DISTINCT FROM p_expected_paid THEN RAISE EXCEPTION 'Số tiền đã thay đổi. Hãy tải lại trước khi chuyển.'; END IF;
 surplus:=source.amount_paid-p_amount_due;
 IF surplus<=0 THEN RAISE EXCEPTION 'Không có tiền thừa để chuyển'; END IF;
 INSERT INTO public.tuition_payments(student_id,month,amount_due,amount_paid)
   VALUES(p_student,(p_month+interval '1 month')::date,0,0) ON CONFLICT(student_id,month) DO NOTHING;
 SELECT * INTO target FROM public.tuition_payments
   WHERE student_id=p_student AND month=(p_month+interval '1 month')::date FOR UPDATE;
 credit:=target.credit_carried;
 IF credit IS NULL THEN
   SELECT coalesce(sum(nullif(regexp_replace(m[1],'[^0-9]','','g'),'')::numeric),0) INTO credit
     FROM regexp_matches(coalesce(target.note,''),'Chuyển dư từ học phí tháng [0-9]{4}-[0-9]{2}:\s*([0-9., ]+)đ','g') m;
 END IF;
 source_note:='Chuyển dư từ học phí tháng '||to_char(p_month,'YYYY-MM')||': '||surplus::bigint||'đ';
 UPDATE public.tuition_payments SET amount_due=p_amount_due,amount_paid=p_amount_due,updated_at=now()
   WHERE student_id=p_student AND month=p_month;
 UPDATE public.tuition_payments SET amount_paid=coalesce(amount_paid,0)+surplus,
   credit_carried=coalesce(credit,0)+surplus,paid_at=now(),updated_at=now(),
   note=concat_ws(E'\n',nullif(note,''),source_note)
   WHERE student_id=p_student AND month=(p_month+interval '1 month')::date RETURNING * INTO target;
 RETURN to_jsonb(target);
END;
$$;
REVOKE ALL ON FUNCTION public.transfer_tuition_surplus(uuid,date,numeric,numeric) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.transfer_tuition_surplus(uuid,date,numeric,numeric) TO authenticated;

-- Count scheduled occurrences independently of attendance.
CREATE OR REPLACE FUNCTION public.scheduled_tuition_components(p_student uuid,p_month date)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
 WITH memberships AS (
   SELECT cs.* FROM public.class_students cs
   WHERE cs.student_id=p_student AND NOT cs.is_trial
     AND cs.joined_at::date<p_month+interval '1 month'
     AND (cs.left_at IS NULL OR cs.left_at::date>=p_month)
     AND (cs.tuition_starts_on IS NULL OR cs.tuition_starts_on<p_month+interval '1 month')
 ), occurrences AS (
   SELECT DISTINCT cs.class_id,day::date AS lesson_day,s.id AS schedule_id
   FROM memberships cs
   CROSS JOIN generate_series(p_month::timestamp,(p_month+interval '1 month - 1 day')::timestamp,interval '1 day') day
   JOIN public.class_schedules s ON s.class_id=cs.class_id AND s.weekday=extract(isodow FROM day)::int
     AND coalesce(s.effective_from,date '2000-01-01')=(
       SELECT max(coalesce(history.effective_from,date '2000-01-01')) FROM public.class_schedules history
       WHERE history.class_id=cs.class_id AND coalesce(history.effective_from,date '2000-01-01')<=day::date)
   WHERE day::date>=cs.joined_at::date AND (cs.left_at IS NULL OR day::date<=cs.left_at::date)
     AND (cs.tuition_starts_on IS NULL OR day::date>=cs.tuition_starts_on)
     AND (
       NOT EXISTS(SELECT 1 FROM public.class_student_schedules chosen
         WHERE chosen.class_id=cs.class_id AND chosen.student_id=p_student
           AND coalesce(chosen.effective_from,date '2000-01-01')<=day::date)
       OR EXISTS(SELECT 1 FROM public.class_student_schedules chosen
         JOIN public.class_schedules original ON original.id=chosen.schedule_id
         WHERE chosen.class_id=cs.class_id AND chosen.student_id=p_student
           AND coalesce(chosen.effective_from,date '2000-01-01')=(
             SELECT max(coalesce(latest.effective_from,date '2000-01-01')) FROM public.class_student_schedules latest
             WHERE latest.class_id=cs.class_id AND latest.student_id=p_student
               AND coalesce(latest.effective_from,date '2000-01-01')<=day::date)
           AND (chosen.schedule_id=s.id OR (coalesce(original.session_no,1)=coalesce(s.session_no,1) AND original.weekday=s.weekday)))
     )
 ), supplements AS (
   SELECT s.parent_class_id AS class_id,sum(coalesce(st.tuition_fee,s.fee_per_student,0)) AS amount
   FROM public.supplementary_sessions s JOIN public.supplementary_session_students st ON st.session_id=s.id
   JOIN public.classes cls ON cls.id=s.parent_class_id AND NOT coalesce(cls.hidden,false)
   WHERE st.student_id=p_student AND s.status='completed' AND s.session_date>=p_month
     AND s.session_date<p_month+interval '1 month'
     AND NOT EXISTS(SELECT 1 FROM public.class_students cs WHERE cs.student_id=p_student AND cs.class_id=s.parent_class_id
       AND (cs.is_trial OR cs.tuition_starts_on>s.session_date))
   GROUP BY s.parent_class_id
 ), components AS (
   SELECT cls.id AS class_id,count(o.schedule_id)::int AS sessions,
     CASE WHEN count(o.schedule_id)=0 THEN 0
       WHEN cls.tuition_type::text='per_session' THEN count(o.schedule_id)*coalesce(cls.tuition_fee,0)
       WHEN cls.tuition_type::text IN ('per_month','per_course') THEN coalesce(cls.tuition_fee,0)
       ELSE 0 END AS amount,
     min(o.lesson_day) FILTER (WHERE NOT EXISTS (
       SELECT 1 FROM public.attendance a WHERE a.student_id=p_student AND a.class_id=cls.id
         AND a.date=o.lesson_day AND a.status IN ('trial','absent'))) AS first_regular_on
   FROM public.classes cls JOIN (SELECT DISTINCT class_id FROM memberships) member ON member.class_id=cls.id
   LEFT JOIN occurrences o ON o.class_id=cls.id
   WHERE NOT coalesce(cls.hidden,false)
   GROUP BY cls.id,cls.tuition_type,cls.tuition_fee
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('class_id',coalesce(c.class_id,s.class_id),
   'amount',round(coalesce(c.amount,0)+coalesce(s.amount,0)),
   'first_regular_on',c.first_regular_on) ORDER BY coalesce(c.class_id,s.class_id)),'[]')
 FROM components c FULL JOIN supplements s USING(class_id);
$$;
REVOKE ALL ON FUNCTION public.scheduled_tuition_components(uuid,date) FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.refresh_scheduled_tuition(p_parent uuid,p_month date)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE child record; components jsonb; totals jsonb; payment public.tuition_payments;
BEGIN
 IF p_month<date '2026-12-01' THEN RETURN; END IF;
 IF p_month IS DISTINCT FROM date_trunc('month',now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date THEN RETURN; END IF;
 FOR child IN
   SELECT DISTINCT cs.student_id FROM public.class_students cs
   WHERE cs.joined_at::date<p_month+interval '1 month'
     AND (cs.left_at IS NULL OR cs.left_at::date>=p_month)
     AND (p_parent IS NULL OR EXISTS(SELECT 1 FROM public.parent_students ps
       WHERE ps.student_id=cs.student_id AND ps.parent_id=p_parent AND ps.revoked_at IS NULL))
   UNION SELECT DISTINCT st.student_id FROM public.supplementary_session_students st
     JOIN public.supplementary_sessions s ON s.id=st.session_id
     WHERE s.status='completed' AND s.session_date>=p_month AND s.session_date<p_month+interval '1 month'
       AND (p_parent IS NULL OR EXISTS(SELECT 1 FROM public.parent_students ps
         WHERE ps.student_id=st.student_id AND ps.parent_id=p_parent AND ps.revoked_at IS NULL))
   ORDER BY student_id
 LOOP
   PERFORM pg_advisory_xact_lock(hashtextextended(child.student_id::text,0));
   SELECT * INTO payment FROM public.tuition_payments WHERE student_id=child.student_id AND month=p_month FOR UPDATE;
   IF payment.locked_at IS NOT NULL THEN CONTINUE; END IF;
   components:=public.scheduled_tuition_components(child.student_id,p_month);
   totals:=public.tuition_discount_totals(child.student_id,p_month,components);
   INSERT INTO public.tuition_payments(student_id,month,amount_due,amount_paid,gross_amount,discount_amount,gross_components)
   VALUES(child.student_id,p_month,(totals->>'due')::numeric,0,(totals->>'gross')::numeric,(totals->>'discount')::numeric,totals->'components')
   ON CONFLICT(student_id,month) DO UPDATE SET amount_due=excluded.amount_due,gross_amount=excluded.gross_amount,
     discount_amount=excluded.discount_amount,gross_components=excluded.gross_components,updated_at=now()
   WHERE (tuition_payments.amount_due,tuition_payments.gross_amount,tuition_payments.discount_amount,tuition_payments.gross_components)
     IS DISTINCT FROM (excluded.amount_due,excluded.gross_amount,excluded.discount_amount,excluded.gross_components);
 END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION public.refresh_scheduled_tuition(uuid,date) FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.tuition_notice_context(p_parent uuid,p_month date,p_students uuid[] DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE children jsonb; ids uuid[]; classes_ids uuid[]; bank public.zalo_bot_config; context jsonb; statement_context jsonb; from_month date;
BEGIN
 IF p_month IS NULL OR p_month<>date_trunc('month',p_month)::date OR p_month<'2000-01-01'
  OR p_month>date_trunc('month',now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date THEN RAISE EXCEPTION 'Tháng học phí không hợp lệ'; END IF;
 PERFORM public.refresh_scheduled_tuition(p_parent,p_month);
 SELECT coalesce(jsonb_agg(c ORDER BY c->>'student_id'),'[]') INTO children
 FROM jsonb_array_elements(public.automatic_tuition_snapshot(p_parent,p_month)) c
 WHERE p_students IS NULL OR (c->>'student_id')::uuid=ANY(p_students);
 IF jsonb_array_length(children)=0 THEN RETURN NULL; END IF;
 IF auth.role() IS DISTINCT FROM 'service_role' AND public.has_app_permission('tuition.view_all') IS DISTINCT FROM true AND EXISTS(SELECT 1 FROM jsonb_array_elements(children)c WHERE NOT public.can_view_mindup_family_student(p_parent,(c->>'student_id')::uuid)) THEN RAISE EXCEPTION 'Student scope denied'; END IF;
 SELECT array_agg((c->>'student_id')::uuid) INTO ids FROM jsonb_array_elements(children)c;
 SELECT coalesce(min((d->>'month')::date),p_month) INTO from_month FROM jsonb_array_elements(children)c CROSS JOIN LATERAL jsonb_array_elements(c->'debts')d;
 SELECT array_agg(DISTINCT class_id) INTO classes_ids FROM (
 SELECT class_id FROM public.class_students WHERE student_id=ANY(ids)
 UNION SELECT class_id FROM public.attendance WHERE student_id=ANY(ids) AND date>=from_month AND date<(p_month+interval '1 month')) scoped_classes;
 SELECT * INTO bank FROM public.zalo_bot_config WHERE id='default' AND is_active;
 IF NOT FOUND OR bank.bank_account_no IS NULL OR bank.bank_name IS NULL OR bank.bank_account_no !~ '^[0-9]{6,30}$' THEN RAISE EXCEPTION 'Chưa cấu hình ngân hàng học phí'; END IF;
 context:=jsonb_build_object(
 'classes',(SELECT coalesce(jsonb_agg(to_jsonb(c)||jsonb_build_object('class_schedules',
   (SELECT coalesce(jsonb_agg(to_jsonb(s)),'[]') FROM public.class_schedules s WHERE s.class_id=c.id))),'[]') FROM public.classes c WHERE c.id=ANY(classes_ids) AND NOT c.hidden),
 'classStudents',(SELECT coalesce(jsonb_agg(to_jsonb(c)),'[]') FROM public.class_students c WHERE c.student_id=ANY(ids)),
 'chosenSchedules',(SELECT coalesce(jsonb_agg(to_jsonb(c)),'[]') FROM public.class_student_schedules c WHERE c.student_id=ANY(ids)),
 'attData',(SELECT coalesce(jsonb_agg(to_jsonb(a)),'[]') FROM public.attendance a WHERE a.student_id=ANY(ids) AND a.date>=p_month AND a.date<(p_month+interval '1 month')),
 'trialReqs',(SELECT coalesce(jsonb_agg(to_jsonb(t)),'[]') FROM public.trial_lesson_requests t WHERE t.student_id=ANY(ids)),
 'suppSessions',(SELECT coalesce(jsonb_agg(to_jsonb(s)||jsonb_build_object('students',
   (SELECT coalesce(jsonb_agg(to_jsonb(t)),'[]') FROM public.supplementary_session_students t WHERE t.session_id=s.id AND t.student_id=ANY(ids)))),'[]')
   FROM public.supplementary_sessions s WHERE s.parent_class_id=ANY(classes_ids) AND s.status='completed' AND s.session_date>=p_month AND s.session_date<(p_month+interval '1 month')),
 'payments',(SELECT coalesce(jsonb_agg(to_jsonb(t)),'[]') FROM public.tuition_payments t WHERE t.student_id=ANY(ids) AND t.month=p_month),
 'discountRules',(SELECT coalesce(jsonb_agg(to_jsonb(d)),'[]') FROM public.tuition_discounts d WHERE d.student_id=ANY(ids)));
 -- Keep the current-month preview context stable; statements additionally need
 -- saved payment and attendance records for every month in the transfer bundle.
 statement_context:=context||jsonb_build_object(
 'classes',(SELECT coalesce(jsonb_agg(to_jsonb(c)||jsonb_build_object('class_schedules',
   (SELECT coalesce(jsonb_agg(to_jsonb(s)),'[]') FROM public.class_schedules s WHERE s.class_id=c.id))),'[]') FROM public.classes c WHERE c.id=ANY(classes_ids)),
 'attData',(SELECT coalesce(jsonb_agg(to_jsonb(a)),'[]') FROM public.attendance a WHERE a.student_id=ANY(ids) AND a.date>=from_month AND a.date<(p_month+interval '1 month')),
 'payments',(SELECT coalesce(jsonb_agg(to_jsonb(t)),'[]') FROM public.tuition_payments t WHERE t.student_id=ANY(ids) AND t.month>=from_month AND t.month<=p_month),
 'suppSessions',(SELECT coalesce(jsonb_agg(to_jsonb(s)||jsonb_build_object('students',
   (SELECT coalesce(jsonb_agg(to_jsonb(t)),'[]') FROM public.supplementary_session_students t WHERE t.session_id=s.id AND t.student_id=ANY(ids)))),'[]')
   FROM public.supplementary_sessions s WHERE s.parent_class_id=ANY(classes_ids) AND s.status='completed' AND s.session_date>=from_month AND s.session_date<(p_month+interval '1 month')));
 RETURN jsonb_build_object('version',3,'month',to_char(p_month,'YYYY-MM'),'parent_id',p_parent,
 'parentName',(SELECT full_name FROM public.users WHERE id=p_parent),'parentPhone',(SELECT regexp_replace(phone,'[^0-9]','','g') FROM public.users WHERE id=p_parent),'children',children,'billing_context',context,'statement_context',statement_context,
 'captured_at',clock_timestamp(),'bank',jsonb_build_object('code',lower(regexp_replace(bank.bank_name,'[^a-zA-Z0-9]','','g')),
 'bankName',bank.bank_name,'account',bank.bank_account_no),
 'template',coalesce((SELECT notice_template FROM public.automatic_tuition_control WHERE id=1),''));
END; $$;

CREATE TABLE IF NOT EXISTS public.monthly_attendance_control(
 id integer PRIMARY KEY CHECK(id=1),
 starts_month date NOT NULL DEFAULT date '2026-12-01',
 enabled boolean NOT NULL DEFAULT true, worker_ready boolean NOT NULL DEFAULT false
);
INSERT INTO public.monthly_attendance_control(id) VALUES(1) ON CONFLICT DO NOTHING;
ALTER TABLE public.monthly_attendance_control ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.monthly_attendance_control FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.monthly_attendance_context(p_parent uuid,p_month date,p_students uuid[] DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
DECLARE ids uuid[]; children jsonb; classes_ids uuid[]; context jsonb;
BEGIN
 SELECT array_agg(DISTINCT ps.student_id) INTO ids
 FROM public.parent_students ps
 WHERE ps.parent_id=p_parent AND ps.revoked_at IS NULL
   AND (p_students IS NULL OR ps.student_id=ANY(p_students))
   AND (EXISTS(SELECT 1 FROM public.class_students cs WHERE cs.student_id=ps.student_id
     AND cs.joined_at::date<p_month+interval '1 month' AND (cs.left_at IS NULL OR cs.left_at::date>=p_month))
     OR EXISTS(SELECT 1 FROM public.attendance a WHERE a.student_id=ps.student_id
       AND a.date>=p_month AND a.date<p_month+interval '1 month'));
 IF ids IS NULL THEN RETURN NULL; END IF;
 SELECT jsonb_agg(jsonb_build_object('student_id',u.id,'student_name',u.full_name) ORDER BY u.id)
   INTO children FROM public.users u WHERE u.id=ANY(ids);
 SELECT array_agg(DISTINCT class_id) INTO classes_ids FROM (
   SELECT class_id FROM public.class_students WHERE student_id=ANY(ids)
   UNION SELECT class_id FROM public.attendance WHERE student_id=ANY(ids) AND date>=p_month AND date<p_month+interval '1 month'
 ) classes;
 context:=jsonb_build_object(
   'classes',(SELECT coalesce(jsonb_agg(to_jsonb(c)||jsonb_build_object('class_schedules',
     (SELECT coalesce(jsonb_agg(to_jsonb(s)),'[]') FROM public.class_schedules s WHERE s.class_id=c.id))),'[]')
     FROM public.classes c WHERE c.id=ANY(classes_ids)),
   'classStudents',(SELECT coalesce(jsonb_agg(to_jsonb(cs)||jsonb_build_object('is_trial',false,'tuition_starts_on',NULL)),'[]')
     FROM public.class_students cs WHERE cs.student_id=ANY(ids)),
   'chosenSchedules',(SELECT coalesce(jsonb_agg(to_jsonb(cs)),'[]') FROM public.class_student_schedules cs WHERE cs.student_id=ANY(ids)),
   'attData',(SELECT coalesce(jsonb_agg(to_jsonb(a)),'[]') FROM public.attendance a WHERE a.student_id=ANY(ids) AND a.date>=p_month AND a.date<p_month+interval '1 month'),
   'trialReqs',(SELECT coalesce(jsonb_agg(to_jsonb(t)),'[]') FROM public.trial_lesson_requests t WHERE t.student_id=ANY(ids)),
   'suppSessions',(SELECT coalesce(jsonb_agg(to_jsonb(s)||jsonb_build_object('students',
     (SELECT coalesce(jsonb_agg(to_jsonb(st)),'[]') FROM public.supplementary_session_students st WHERE st.session_id=s.id AND st.student_id=ANY(ids)))),'[]')
     FROM public.supplementary_sessions s WHERE s.parent_class_id=ANY(classes_ids) AND s.status='completed'
       AND s.session_date>=p_month AND s.session_date<p_month+interval '1 month'),
   'payments','[]'::jsonb,'discountRules','[]'::jsonb);
 RETURN jsonb_build_object('version',3,'kind','attendance_report','month',to_char(p_month,'YYYY-MM'),
   'parent_id',p_parent,'children',children,'statement_context',context,'captured_at',clock_timestamp(),
   'parentPhone',(SELECT regexp_replace(phone,'[^0-9]','','g') FROM public.users WHERE id=p_parent));
END;
$$;
REVOKE ALL ON FUNCTION public.monthly_attendance_context(uuid,date,uuid[]) FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.enqueue_monthly_attendance()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE current_month date:=date_trunc('month',now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date;
 report_month date; parent record; context jsonb; inserted integer:=0; changed integer;
BEGIN
 IF auth.role() IS DISTINCT FROM 'service_role' AND current_user NOT IN ('postgres','supabase_admin') THEN
   RAISE EXCEPTION 'Service role required';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM public.monthly_attendance_control WHERE id=1 AND enabled AND worker_ready AND starts_month<=current_month)
   OR EXISTS(SELECT 1 FROM public.mindup_zalo_dispatch_control WHERE id=1 AND paused)
   OR EXISTS(SELECT 1 FROM public.zalo_automation_state WHERE id=1 AND paused) THEN RETURN 0; END IF;
 report_month:=(current_month-interval '1 month')::date;
 FOR parent IN SELECT DISTINCT u.id FROM public.users u JOIN public.parent_students ps ON ps.parent_id=u.id
   WHERE u.role::text='parent' AND ps.revoked_at IS NULL
     AND NOT EXISTS(SELECT 1 FROM public.tuition_notice_jobs j WHERE j.request_key='monthly-attendance:'||u.id||':'||report_month)
   ORDER BY u.id
 LOOP
   context:=public.monthly_attendance_context(parent.id,report_month);
   IF context IS NULL THEN CONTINUE; END IF;
   INSERT INTO public.tuition_notice_jobs(request_key,batch_id,parent_id,month,source,payload)
   VALUES('monthly-attendance:'||parent.id||':'||report_month,md5('monthly-attendance:'||report_month)::uuid,
     parent.id,report_month,'conversation',context) ON CONFLICT(request_key) DO NOTHING;
   GET DIAGNOSTICS changed=ROW_COUNT;inserted:=inserted+changed;
 END LOOP;
 RETURN inserted;
END;
$$;
REVOKE ALL ON FUNCTION public.enqueue_monthly_attendance() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.enqueue_monthly_attendance() TO service_role;

-- Retain the deployed queue's locking, contact verification, acknowledgements,
-- pacing and two-sweep retry rules while routing the two payload types.
DO $migration$
DECLARE source text; target regprocedure; old_call text; new_call text;
BEGIN
 FOREACH target IN ARRAY ARRAY[
   'public.claim_tuition_notification(boolean)'::regprocedure,
   'public.begin_tuition_notification_part(uuid,uuid,integer,boolean)'::regprocedure
 ] LOOP
   source:=pg_get_functiondef(target);
   IF position('monthly_attendance_context' IN source)=0 THEN
     IF target='public.claim_tuition_notification(boolean)'::regprocedure THEN
       old_call:='public.tuition_notice_context(job.parent_id,job.month,ARRAY(SELECT (c->>''student_id'')::uuid FROM jsonb_array_elements(job.payload->''children'')c))';
       new_call:='CASE WHEN job.payload->>''kind''=''attendance_report'' THEN public.monthly_attendance_context(job.parent_id,job.month,ARRAY(SELECT (c->>''student_id'')::uuid FROM jsonb_array_elements(job.payload->''children'')c)) ELSE '||old_call||' END';
       IF position('WHERE status=''queued'' AND NOT paused AND' IN source)=0 THEN RAISE EXCEPTION 'Claim eligibility anchor changed'; END IF;
       source:=replace(source,'WHERE status=''queued'' AND NOT paused AND','WHERE status=''queued'' AND NOT paused
         AND (coalesce((payload->>''version'')::int,1)<=2 OR current_setting(''mindup.notice_protocol'',true)=''3'')
         AND (payload->>''kind'' IS DISTINCT FROM ''attendance_report'' OR extract(hour FROM now() AT TIME ZONE ''Asia/Ho_Chi_Minh'')>=6) AND');
     ELSE
       old_call:='public.tuition_notice_context(j.parent_id,j.month,ARRAY(SELECT (c->>''student_id'')::uuid FROM jsonb_array_elements(j.payload->''children'')c))';
       new_call:='CASE WHEN j.payload->>''kind''=''attendance_report'' THEN public.monthly_attendance_context(j.parent_id,j.month,ARRAY(SELECT (c->>''student_id'')::uuid FROM jsonb_array_elements(j.payload->''children'')c)) ELSE '||old_call||' END';
       source:=replace(source,'IF j.paused OR','IF (j.payload->>''kind''=''attendance_report'' AND extract(hour FROM now() AT TIME ZONE ''Asia/Ho_Chi_Minh'')<6) OR j.paused OR');
     END IF;
     IF position(old_call IN source)=0 THEN RAISE EXCEPTION 'Tuition context anchor changed'; END IF;
     EXECUTE replace(source,old_call,new_call);
   END IF;
 END LOOP;
 -- Refresh the basis before enumerating automatic recipients, including new students.
 target:='public.automatic_tuition_candidates()'::regprocedure;
 source:=pg_get_functiondef(target);
 IF position('refresh_scheduled_tuition' IN source)=0 THEN
   EXECUTE replace(source,'  RETURN QUERY SELECT','  PERFORM public.refresh_scheduled_tuition(NULL,date_trunc(''month'',now() AT TIME ZONE ''Asia/Ho_Chi_Minh'')::date);
  RETURN QUERY SELECT');
 END IF;
END;
$migration$;

DO $wakeup$
DECLARE source text;
BEGIN
 source:=pg_get_functiondef('public.claim_tuition_notification_wakeup(boolean,integer)'::regprocedure);
 IF position('monthly_report_wakeup_guard' IN source)=0 THEN
   IF position('WHERE NOT j.paused' IN source)=0 THEN RAISE EXCEPTION 'Wakeup eligibility anchor changed'; END IF;
   EXECUTE replace(source,'WHERE NOT j.paused','WHERE NOT j.paused
     -- monthly_report_wakeup_guard
     AND (coalesce((j.payload->>''version'')::int,1)<=2 OR current_setting(''mindup.notice_protocol'',true)=''3'')
     AND (j.payload->>''kind'' IS DISTINCT FROM ''attendance_report'' OR extract(hour FROM now() AT TIME ZONE ''Asia/Ho_Chi_Minh'')>=6)');
 END IF;
END;
$wakeup$;


CREATE OR REPLACE FUNCTION public.claim_tuition_notification_protocol_v3(p_allowed boolean,p_slot integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
 IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'Service role required'; END IF;
 PERFORM set_config('mindup.notice_protocol','3',true);
 RETURN public.claim_tuition_notification_wakeup(p_allowed,p_slot);
END;
$$;
REVOKE ALL ON FUNCTION public.claim_tuition_notification_protocol_v3(boolean,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.claim_tuition_notification_protocol_v3(boolean,integer) TO service_role;

CREATE OR REPLACE FUNCTION public.monthly_attendance_worker_tick()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
 IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'Service role required'; END IF;
 UPDATE public.monthly_attendance_control SET worker_ready=true WHERE id=1 AND NOT worker_ready;
 RETURN public.enqueue_monthly_attendance();
END;
$$;
REVOKE ALL ON FUNCTION public.monthly_attendance_worker_tick() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.monthly_attendance_worker_tick() TO service_role;

-- Queue the previous month's reports at local midnight, once per parent/month.
-- Retry enumeration daily to catch up after a paused service.
DO $$ BEGIN
 IF to_regnamespace('cron') IS NULL THEN RAISE EXCEPTION 'pg_cron required'; END IF;
 PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname='mindup-monthly-attendance';
 PERFORM cron.schedule('mindup-monthly-attendance','0 17 * * *','SELECT public.enqueue_monthly_attendance();');
END; $$;

UPDATE public.automatic_tuition_control SET notice_template=$template$Trung tâm MindUp kính gửi Quý phụ huynh thông báo học phí của em {TenHS} tháng {Thang} năm {Nam}:
Tổng số tiền: {SoTien}đ bao gồm học phí của {CacThang}.
Ngân hàng: {TenNganHang}
Số tài khoản: {SoTaiKhoan}
Nội dung chuyển khoản: {NoiDungCK}
Gửi kèm: Phiếu học phí tổng hợp và mã QR thanh toán.$template$ WHERE id=1;

CREATE OR REPLACE VIEW public.zalo_send_batch_items AS
WITH web AS (
  SELECT o.*, m.message_key, m.context_student_id, m.conversation_id AS thread_id,
    e.class_session_id AS evaluation_session, a.class_id AS absence_class, a.attendance_date AS absence_date,
    cls.class_name AS class_name, cr.run_id AS campaign_run, c.name AS campaign_name,
    split_part(m.message_key, ':', 1) AS key_type,
    substring(m.message_key from '^[^:]+:(.+):[^:]+$') AS key_event
  FROM public.zalo_outbox o
  JOIN public.messages m ON m.id = o.message_id
  LEFT JOIN public.message_campaign_recipients cr ON cr.outbox_id = o.id
  LEFT JOIN public.message_campaign_runs r ON r.id = cr.run_id
  LEFT JOIN public.message_campaigns c ON c.id = r.campaign_id
  LEFT JOIN public.evaluation_zalo_publications p ON p.outbox_id = o.id
  LEFT JOIN public.session_student_evaluations e ON e.id = p.evaluation_id
  LEFT JOIN public.attendance_parent_publications a ON a.message_id = o.message_id
  LEFT JOIN public.classes cls ON cls.id=coalesce(e.class_id,a.class_id)
)
SELECT id, 'web'::text AS queue, CASE
    WHEN campaign_run IS NOT NULL THEN 'campaign'
    WHEN evaluation_session IS NOT NULL OR key_type = 'session_evaluation' THEN 'evaluation'
    WHEN key_type IN ('offline_test_score','session_score','exam_score','score-text-repair') THEN 'score'
    WHEN absence_class IS NOT NULL OR key_type LIKE 'absen%' OR content ILIKE '%vắng mặt%' THEN 'absence'
    ELSE 'other' END AS category,
  CASE WHEN campaign_run IS NOT NULL THEN 'campaign:' || campaign_run
    WHEN evaluation_session IS NOT NULL THEN 'session_evaluation:' || evaluation_session
    WHEN absence_class IS NOT NULL THEN 'absence:' || absence_class || ':' || absence_date
    WHEN key_type IN ('offline_test_score','session_score','exam_score','session_evaluation') AND key_event <> '' THEN key_type || ':' || key_event
    ELSE 'web:' || id END AS batch_key,
  coalesce(campaign_name, nullif(replace(substring(content from '(?m)^Đề kiểm tra:[ \t]*([^\r\n]+)'), '**', ''),''), CASE WHEN evaluation_session IS NOT NULL OR key_type = 'session_evaluation' THEN concat_ws(' · ', 'Nhận xét buổi học', class_name) END,
    CASE WHEN absence_class IS NOT NULL THEN concat_ws(' · ', 'Báo vắng', class_name, to_char(absence_date,'DD/MM/YYYY')) END,
    nullif(left(replace(split_part(content, E'\n', 1), '**', ''), 110), ''), 'Tin nhắn Zalo') AS title,
  audience_user_id AS parent_id, coalesce(context_student_id,
    CASE WHEN key_type IN ('offline_test_score','session_score','exam_score','session_evaluation')
      THEN substring(message_key from ':([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$')::uuid END) AS student_id, thread_id, status,
  automation_paused AS paused, error_message, created_at, updated_at,
  left(regexp_replace(content, '__(ACTION|CHART|EVALUATION)__.*$', '', 's'), 5000) AS body,
  score_parts_done AS completed_parts, score_parts_total AS total_parts,
  NULL::integer AS scan_pass, false AS awaiting_second_scan
FROM web
UNION ALL
SELECT j.id, 'notice', CASE WHEN j.payload->>'kind'='attendance_report' THEN 'attendance_report' ELSE 'tuition' END, 'notice:' || j.batch_id,
  (CASE WHEN j.payload->>'kind'='attendance_report' THEN 'Điểm danh tháng' ELSE CASE j.source WHEN 'automatic' THEN 'Nhắc học phí tự động' WHEN 'command' THEN 'Học phí theo lệnh #hocphi' ELSE 'Thông báo học phí' END END) || ' ' || to_char(j.month,'MM/YYYY'),
  j.parent_id, NULL, m.conversation_id, j.status, j.paused, j.error_message, j.created_at, j.updated_at,
  left(m.content, 5000), j.next_part, jsonb_array_length(j.manifest), j.scan_pass,
  j.status = 'uncertain' AND j.scan_pass = 1 AND j.scan_attempts < 2
FROM public.tuition_notice_jobs j LEFT JOIN public.messages m ON m.id = j.message_id
UNION ALL
SELECT j.id, 'automatic_tuition', 'tuition', 'automatic_tuition:' || j.due_date,
  'Nhắc học phí ngày ' || to_char(j.due_date,'DD/MM/YYYY'), j.parent_id, NULL, m.conversation_id,
  j.status, false, j.error_message, j.created_at, j.updated_at,
  left(j.payload->'parts'->0->>'content',5000), j.next_part, jsonb_array_length(j.payload->'parts'), NULL, false
FROM public.automatic_tuition_reminders j LEFT JOIN public.messages m ON m.id=j.message_id
UNION ALL
SELECT j.id, 'tuition', 'tuition', 'tuition:' || coalesce(j.batch_id,j.id),
  'Thông báo học phí ' || to_char(j.month,'MM/YYYY'), j.parent_id,j.student_id,m.conversation_id,
  j.status,j.dispatch_paused,j.error_message,j.created_at,j.updated_at,left(j.content,5000),
  CASE WHEN j.qr_sent_at IS NOT NULL THEN 2 WHEN j.sent_at IS NOT NULL THEN 1 ELSE 0 END,
  CASE WHEN j.qr_url IS NOT NULL THEN 2 ELSE 1 END,NULL,false
FROM public.zalo_tuition_deliveries j LEFT JOIN public.messages m ON m.id=j.message_id
UNION ALL
SELECT j.id,'receipt','receipt','receipt:' || j.id,'Xác nhận đã nộp học phí',j.parent_id,j.student_id,m.conversation_id,
  j.status,false,j.error_message,j.created_at,j.updated_at,left(j.content,5000),NULL,NULL,NULL,false
FROM public.zalo_tuition_receipts j LEFT JOIN public.messages m ON m.id=j.message_id
UNION ALL
SELECT md5(p.evaluation_id::text || ':' || p.parent_id)::uuid,'evaluation_missing','evaluation',
  'session_evaluation:' || e.class_session_id,concat_ws(' · ', 'Nhận xét buổi học', cls.class_name),p.parent_id,e.student_id,m.conversation_id,
  'not_queued',false,coalesce(p.delivery_error,'Chưa xếp hàng Zalo. Kiểm tra liên kết phụ huynh.'),
  m.created_at,p.updated_at,left(m.content,5000),NULL,NULL,NULL,false
FROM public.evaluation_zalo_publications p JOIN public.session_student_evaluations e ON e.id=p.evaluation_id
JOIN public.messages m ON m.id=p.message_id LEFT JOIN public.classes cls ON cls.id=e.class_id
WHERE p.outbox_id IS NULL AND p.zalo_delivery_status='not_queued'
UNION ALL
SELECT md5(r.run_id::text || ':' || r.parent_id)::uuid,'campaign_missing','campaign','campaign:' || r.run_id,c.name,
  r.parent_id,CASE WHEN cardinality(r.student_ids)=1 THEN r.student_ids[1] END,NULL,
  'not_queued',false,r.error_message,run.created_at,run.created_at,left(r.content,5000),NULL,NULL,NULL,false
FROM public.message_campaign_recipients r JOIN public.message_campaign_runs run ON run.id=r.run_id
JOIN public.message_campaigns c ON c.id=run.campaign_id WHERE r.outbox_id IS NULL;


CREATE OR REPLACE FUNCTION public.get_zalo_send_overview()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
DECLARE today date := (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date;
  month_ago timestamptz := ((now() AT TIME ZONE 'Asia/Ho_Chi_Minh') - interval '1 month') AT TIME ZONE 'Asia/Ho_Chi_Minh';
BEGIN
  IF NOT public.can_manage_zalo_send_batches() THEN RAISE EXCEPTION 'Zalo batch permission required'; END IF;
  RETURN (WITH visible AS MATERIALIZED (
    SELECT id,category,batch_key,title,created_at,status,awaiting_second_scan,lesson_day,class_name
    FROM public.zalo_send_overview_items
    WHERE public.can_manage_zalo_send_item(queue,parent_id,student_id)
  ), latest AS (
    SELECT DISTINCT ON (category) category,batch_key,title,created_at,class_name FROM visible
    ORDER BY category, (category='score' AND batch_key LIKE 'web:%'),created_at DESC,id DESC
  ), periods AS (
    SELECT v.* FROM visible v JOIN latest l USING(category)
    WHERE CASE WHEN v.category IN ('evaluation','absence') THEN v.lesson_day=today-1
      WHEN v.category='receipt' THEN v.created_at >= ((today-1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh') AND v.created_at<=now()
      WHEN v.category='other' THEN v.created_at BETWEEN month_ago AND now()
      ELSE v.batch_key=l.batch_key END
  ) SELECT jsonb_agg(to_jsonb(o)) FROM (
    SELECT kinds.category,l.batch_key,l.title,l.created_at AS latest,l.class_name,
      count(p.id) AS total, count(*) FILTER (WHERE p.status='sent') AS sent,
      count(*) FILTER (WHERE p.status IN ('pending','queued','not_found','not_friend','invited','greeted') OR p.awaiting_second_scan) AS waiting,
      count(*) FILTER (WHERE p.status='processing') AS processing,
      count(*) FILTER (WHERE p.status IN ('failed','not_queued')) AS errors,
      count(*) FILTER (WHERE p.status='uncertain' AND NOT p.awaiting_second_scan) AS uncertain,
      count(*) FILTER (WHERE p.status='cancelled') AS skipped,
      coalesce(array_agg(DISTINCT p.class_name ORDER BY p.class_name) FILTER (WHERE p.class_name IS NOT NULL),'{}') AS classes
    FROM unnest(ARRAY['tuition','evaluation','absence','score','receipt','campaign','attendance_report','other']) AS kinds(category)
    LEFT JOIN latest l USING(category) LEFT JOIN periods p ON p.category=kinds.category
    GROUP BY kinds.category,l.batch_key,l.title,l.created_at,l.class_name
  ) o);
END; $$;


NOTIFY pgrst,'reload schema';
COMMIT;
