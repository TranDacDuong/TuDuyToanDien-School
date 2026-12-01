BEGIN;
DO $repair$
DECLARE source text;
BEGIN
 source:=pg_get_functiondef('public.claim_tuition_notification(boolean)'::regprocedure);
 IF position('resume_unstarted_notice_part' IN source)=0 THEN
   IF position('UPDATE public.tuition_notice_jobs SET status=''uncertain'',lease_until=NULL' IN source)=0 THEN
     RAISE EXCEPTION 'Claim recovery anchor changed';
   END IF;
   source:=replace(source,'UPDATE public.tuition_notice_jobs SET status=''uncertain'',lease_until=NULL',
   $new$-- resume_unstarted_notice_part: only acknowledged prefixes may resume automatically.
 UPDATE public.tuition_notice_jobs j SET status='queued',token=NULL,lease_until=NULL,updated_at=now()
 WHERE j.status='processing' AND j.lease_until<=now() AND NOT j.part_started AND j.next_part>0
 AND NOT EXISTS(SELECT 1 FROM generate_series(0,j.next_part-1) idx
   WHERE NOT EXISTS(SELECT 1 FROM jsonb_array_elements(j.acknowledgements) a
     WHERE (a->>'index')::int=idx AND nullif(a->>'external_id','') IS NOT NULL));
 UPDATE public.tuition_notice_jobs SET status='uncertain',lease_until=NULL$new$);
   EXECUTE source;
 END IF;
END;
$repair$;
-- Recover already expired jobs only if the next part was never authorized.
UPDATE public.tuition_notice_jobs j SET status='queued',token=NULL,lease_until=NULL,updated_at=now(),
 error_message=NULL
WHERE j.status='uncertain' AND NOT j.part_started AND j.next_part>0
 AND j.error_message='Interrupted dispatcher; kết quả gửi chưa xác nhận'
 AND NOT EXISTS(SELECT 1 FROM generate_series(0,j.next_part-1) idx
   WHERE NOT EXISTS(SELECT 1 FROM jsonb_array_elements(j.acknowledgements) a
     WHERE (a->>'index')::int=idx AND nullif(a->>'external_id','') IS NOT NULL));
COMMIT;
