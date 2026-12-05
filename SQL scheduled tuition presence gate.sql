BEGIN;
DO $migration$
DECLARE
  definition text;
  amount_anchor constant text := 'WHEN count(o.schedule_id)=0 THEN 0';
  refresh_anchor constant text := '   ORDER BY student_id';
BEGIN
  SELECT pg_get_functiondef('public.scheduled_tuition_components(uuid,date)'::regprocedure) INTO definition;
  IF strpos(definition,amount_anchor)=0 THEN RAISE EXCEPTION 'Unexpected scheduled component definition'; END IF;
  definition:=replace(definition,amount_anchor,$gate$
WHEN count(o.schedule_id) FILTER (WHERE coalesce((
       SELECT a.status::text FROM public.attendance a
       WHERE a.student_id=p_student AND a.class_id=cls.id AND a.date=o.lesson_day
         AND (a.schedule_id=o.schedule_id OR coalesce(a.schedule_id,0)=0)
       ORDER BY (a.schedule_id=o.schedule_id) DESC NULLS LAST
       LIMIT 1
     ),'present')='present')=0 THEN 0$gate$);
  EXECUTE definition;

  SELECT pg_get_functiondef('public.refresh_scheduled_tuition(uuid,date)'::regprocedure) INTO definition;
  IF strpos(definition,refresh_anchor)=0 THEN RAISE EXCEPTION 'Unexpected scheduled refresh definition'; END IF;
  definition:=replace(definition,refresh_anchor,$stored$
   UNION SELECT t.student_id FROM public.tuition_payments t
     WHERE t.month=p_month AND t.locked_at IS NULL AND t.amount_paid=0
       AND (p_parent IS NULL OR EXISTS(SELECT 1 FROM public.parent_students ps
         WHERE ps.student_id=t.student_id AND ps.parent_id=p_parent AND ps.revoked_at IS NULL))
   ORDER BY student_id$stored$);
  EXECUTE definition;
END;
$migration$;
COMMIT;
