BEGIN;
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
 ), eligible_planned_classes AS (
   SELECT DISTINCT eligible.class_id FROM occurrences eligible
   WHERE coalesce((
       SELECT a.status::text FROM public.attendance a
       WHERE a.student_id=p_student AND a.class_id=eligible.class_id AND a.date=eligible.lesson_day
         AND (a.schedule_id=eligible.schedule_id OR coalesce(a.schedule_id,0)=0)
       ORDER BY (a.schedule_id=eligible.schedule_id) DESC NULLS LAST LIMIT 1
     ),'present')='present'
 ), planned_billable AS (
   SELECT o.* FROM occurrences o JOIN eligible_planned_classes eligible USING(class_id)
 ), confirmed_extras AS (
   SELECT DISTINCT a.class_id,a.date AS lesson_day,coalesce(a.schedule_id,0) AS schedule_id
   FROM public.attendance a
   WHERE a.student_id=p_student AND a.status::text='present' AND a.status_overridden IS TRUE
     AND a.date>=p_month AND a.date<p_month+interval '1 month'
     AND EXISTS (SELECT 1 FROM memberships m WHERE m.class_id=a.class_id
       AND coalesce(m.tuition_starts_on,'0001-01-01'::date)<=a.date)
     AND NOT (
       EXISTS (SELECT 1 FROM memberships m WHERE m.class_id=a.class_id
         AND a.date BETWEEN m.joined_at::date AND coalesce(m.left_at::date,'9999-12-31'::date)
         AND m.tuition_starts_on>a.date)
       AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.class_id=a.class_id
         AND a.date BETWEEN m.joined_at::date AND coalesce(m.left_at::date,'9999-12-31'::date)
         AND coalesce(m.tuition_starts_on,'0001-01-01'::date)<=a.date)
     )
     AND NOT EXISTS (SELECT 1 FROM occurrences o WHERE o.class_id=a.class_id AND o.lesson_day=a.date
       AND (o.schedule_id=a.schedule_id OR coalesce(a.schedule_id,0)=0))
     AND (coalesce(a.schedule_id,0)<>0 OR NOT EXISTS (
       SELECT 1 FROM public.attendance specific
       WHERE specific.student_id=a.student_id AND specific.class_id=a.class_id AND specific.date=a.date
         AND coalesce(specific.schedule_id,0)<>0 AND specific.status::text='present' AND specific.status_overridden IS TRUE
     ))
 ), billable_occurrences AS (
   SELECT * FROM planned_billable
   UNION
   SELECT * FROM confirmed_extras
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
       WHEN (public.class_tuition_rate(cls.id,p_month,p_student)->>'tuition_type')='per_session' THEN count(o.schedule_id)*coalesce((public.class_tuition_rate(cls.id,p_month,p_student)->>'tuition_fee')::numeric,0)
       WHEN (public.class_tuition_rate(cls.id,p_month,p_student)->>'tuition_type') IN ('per_month','per_course') THEN coalesce((public.class_tuition_rate(cls.id,p_month,p_student)->>'tuition_fee')::numeric,0)
       ELSE 0 END AS amount,
     min(o.lesson_day) FILTER (WHERE NOT EXISTS (
       SELECT 1 FROM public.attendance a WHERE a.student_id=p_student AND a.class_id=cls.id
         AND a.date=o.lesson_day AND a.status IN ('trial','absent'))) AS first_regular_on
   FROM public.classes cls JOIN (SELECT DISTINCT class_id FROM memberships) member ON member.class_id=cls.id
   LEFT JOIN billable_occurrences o ON o.class_id=cls.id
   WHERE NOT coalesce(cls.hidden,false)
   GROUP BY cls.id,cls.tuition_type,cls.tuition_fee
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('class_id',coalesce(c.class_id,s.class_id),
   'amount',round(coalesce(c.amount,0)+coalesce(s.amount,0)),
   'first_regular_on',c.first_regular_on) ORDER BY coalesce(c.class_id,s.class_id)),'[]')
 FROM components c FULL JOIN supplements s USING(class_id);
$$;
REVOKE ALL ON FUNCTION public.scheduled_tuition_components(uuid,date) FROM PUBLIC,anon,authenticated;
COMMIT;
