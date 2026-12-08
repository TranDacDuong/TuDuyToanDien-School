BEGIN;
DO $migration$
DECLARE definition text;
BEGIN
  definition:=pg_get_functiondef('public.class_tuition_rate(uuid,date,uuid)'::regprocedure);
  IF strpos(definition,'WHERE p.student_id=p_student AND p.month=')=0 THEN
    RAISE EXCEPTION 'Unexpected class tuition rate definition';
  END IF;
  EXECUTE replace(definition,'WHERE p.student_id=p_student AND p.month=',
    'WHERE p.locked_at IS NOT NULL AND p.student_id=p_student AND p.month=');

  definition:=pg_get_functiondef('public.save_class_tuition_rate(uuid,date,text,numeric,numeric,jsonb,text)'::regprocedure);
  IF strpos(definition,'(p.locked_at IS NOT NULL OR p.amount_paid>0)')=0
     OR strpos(definition,'p.locked_at IS NULL AND coalesce(p.amount_paid,0)=0')=0 THEN
    RAISE EXCEPTION 'Unexpected class tuition save definition';
  END IF;
  definition:=replace(definition,'(p.locked_at IS NOT NULL OR p.amount_paid>0)','p.locked_at IS NOT NULL');
  EXECUTE replace(definition,'p.locked_at IS NULL AND coalesce(p.amount_paid,0)=0','p.locked_at IS NULL');

  definition:=pg_get_functiondef('public.save_tuition_discount_basis(date,jsonb)'::regprocedure);
  IF strpos(definition,'tuition_rate_refresh_needed=false')=0
     OR strpos(definition,'WHERE (tuition_payments.amount_due,')=0 THEN
    RAISE EXCEPTION 'Unexpected tuition refresh definition';
  END IF;
  EXECUTE replace(definition,'WHERE (tuition_payments.amount_due,',
    'WHERE tuition_payments.tuition_rate_refresh_needed OR (tuition_payments.amount_due,');
END;
$migration$;

-- Mark old unlocked balances for recomputation and remove the stale rate snapshots.
UPDATE public.tuition_payments
SET tuition_rate_snapshots='{}'::jsonb,tuition_rate_refresh_needed=true
WHERE locked_at IS NULL AND tuition_rate_snapshots<>'{}'::jsonb;
COMMIT;
