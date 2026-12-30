BEGIN;

ALTER TABLE public.tuition_transfer_bundles ADD COLUMN IF NOT EXISTS notice_dues jsonb;

CREATE OR REPLACE FUNCTION public.parent_notice_components(p_student uuid,p_month date)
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
 ), eligible_classes AS (
   SELECT DISTINCT o.class_id FROM occurrences o
   WHERE o.lesson_day <= (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
     AND coalesce((
       SELECT a.status::text FROM public.attendance a
       WHERE a.student_id=p_student AND a.class_id=o.class_id AND a.date=o.lesson_day
         AND (a.schedule_id=o.schedule_id OR coalesce(a.schedule_id,0)=0)
       ORDER BY (a.schedule_id=o.schedule_id) DESC NULLS LAST LIMIT 1
     ),'present') IN ('present','makeup')
   UNION
   SELECT DISTINCT a.class_id FROM public.attendance a
   WHERE a.student_id=p_student AND a.status::text IN ('present','makeup')
     AND (a.status::text='makeup' OR a.status_overridden)
     AND a.date>=p_month AND a.date<p_month+interval '1 month'
     AND a.date<=(now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
     AND EXISTS (SELECT 1 FROM memberships m WHERE m.class_id=a.class_id
       AND a.date BETWEEN greatest(m.joined_at::date,coalesce(m.tuition_starts_on,m.joined_at::date))
                      AND coalesce(m.left_at::date,'infinity'::date))
 ), components AS (
   SELECT c.id AS class_id,c.class_name,r.rate->>'tuition_type' AS type,
     coalesce((r.rate->>'tuition_fee')::numeric,0) AS rate,
     count(*)::int AS sessions, jsonb_agg(o.lesson_day ORDER BY o.lesson_day,o.schedule_id) AS dates
   FROM occurrences o JOIN eligible_classes e USING(class_id)
   JOIN public.classes c ON c.id=o.class_id AND NOT coalesce(c.hidden,false)
   CROSS JOIN LATERAL (SELECT public.class_tuition_rate(c.id,p_month,p_student) AS rate) r
   GROUP BY c.id,c.class_name,r.rate
 )
 SELECT coalesce(jsonb_agg(to_jsonb(c)||jsonb_build_object('amount',
   round(CASE type WHEN 'per_session' THEN sessions*rate WHEN 'per_month' THEN rate
     WHEN 'per_course' THEN rate ELSE 0 END)) ORDER BY class_id),'[]')
 FROM components c;
$$;

CREATE OR REPLACE FUNCTION public.parent_notice_debts(p_student uuid,p_month date)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
 WITH months AS (
   SELECT p.month FROM public.tuition_payments p
   WHERE p.student_id=p_student AND p.month<p_month AND
    (p.amount_due>p.amount_paid OR EXISTS(SELECT 1 FROM public.tuition_transfer_bundles b
      WHERE b.student_id=p_student AND (b.notice_dues->>p.month::text)::numeric>p.amount_paid))
   UNION SELECT p_month
 ), charges AS MATERIALIZED (
   SELECT m.month,coalesce(t.amount_paid,0) AS paid,
     parts.components, public.tuition_discount_totals(p_student,m.month,parts.components) AS totals
   FROM months m LEFT JOIN public.tuition_payments t ON t.student_id=p_student AND t.month=m.month
   CROSS JOIN LATERAL (SELECT public.parent_notice_components(p_student,m.month) AS components) parts
 ), payable AS (
   SELECT c.*, (totals->>'due')::numeric AS due, (totals->>'discount')::numeric AS discount,
     (totals->>'due')::numeric-paid AS remaining
   FROM charges c
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('month',p.month,
   'due',p.due,'paid',p.paid,'discount',p.discount,'remaining',p.remaining,'notice_classes',p.components)
   ORDER BY p.month),'[]')
 FROM payable p WHERE p.remaining>0;
$$;

CREATE OR REPLACE FUNCTION public.parent_notice_memo(p_student uuid,p_debts jsonb)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
 SELECT 'SEVQR LHP'||upper(left(md5(p_student::text||jsonb_object_agg(d->>'month',d->'due')::text),16))
 FROM jsonb_array_elements(p_debts) d;
$$;

CREATE OR REPLACE FUNCTION public.register_parent_notice_bundle(p_student uuid,p_debts jsonb)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE memo text:=public.parent_notice_memo(p_student,p_debts); key text; dates date[]; dues jsonb;
BEGIN
 key:=regexp_replace(upper(memo),'[^A-Z0-9]','','g');
 SELECT array_agg((d->>'month')::date ORDER BY d->>'month'),jsonb_object_agg(d->>'month',d->'due')
 INTO dates,dues FROM jsonb_array_elements(p_debts) d;
 INSERT INTO public.tuition_transfer_bundles(memo_key,memo,student_id,months,notice_dues)
 VALUES(key,memo,p_student,dates,dues) ON CONFLICT(memo_key) DO NOTHING;
 IF NOT EXISTS(SELECT 1 FROM public.tuition_transfer_bundles b WHERE b.memo_key=key
   AND b.student_id=p_student AND b.notice_dues=dues) THEN RAISE EXCEPTION 'Transfer memo collision'; END IF;
 INSERT INTO public.tuition_payments(student_id,month,amount_due,amount_paid)
 SELECT p_student,d,0,0 FROM unnest(dates) d ORDER BY d ON CONFLICT(student_id,month) DO NOTHING;
 RETURN memo;
END;
$$;

CREATE OR REPLACE FUNCTION public.parent_notice_children(p_parent uuid,p_month date,p_students uuid[] DEFAULT NULL)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
 WITH children AS MATERIALIZED (
   SELECT u.id,u.full_name,regexp_replace(u.phone,'[^0-9]','','g') AS phone,
     public.parent_notice_debts(u.id,p_month) AS debts
   FROM public.users u
   WHERE (p_students IS NULL OR u.id=ANY(p_students))
     AND EXISTS(SELECT 1 FROM public.parent_students l
       WHERE l.parent_id=p_parent AND l.student_id=u.id AND l.revoked_at IS NULL)
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('student_id',c.id,'student_name',c.full_name,
   'payment_phone',c.phone,'debts',c.debts,'remaining',x.remaining,
   'transfer_memo',public.parent_notice_memo(c.id,c.debts)) ORDER BY c.id),'[]')
 FROM children c
 CROSS JOIN LATERAL (SELECT sum((d->>'remaining')::numeric) AS remaining FROM jsonb_array_elements(c.debts) d) x
 WHERE x.remaining>0 AND c.phone~'^(0[0-9]{9}|84[0-9]{9})$';
$$;

-- Preserve validation of already-queued notices without writing projected dues to the ledger.
DO $migration$
DECLARE legacy text;
BEGIN
 IF to_regprocedure('public.legacy_tuition_notice_context(uuid,date,uuid[])') IS NULL THEN
  ALTER FUNCTION public.tuition_notice_context(uuid,date,uuid[]) RENAME TO legacy_tuition_notice_context;
 END IF;
 legacy:=pg_get_functiondef('public.legacy_tuition_notice_context(uuid,date,uuid[])'::regprocedure);
 EXECUTE replace(legacy,'PERFORM public.refresh_scheduled_tuition(p_parent,p_month);','');
END;
$migration$;

CREATE OR REPLACE FUNCTION public.tuition_notice_context(p_parent uuid,p_month date,p_students uuid[] DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
DECLARE children jsonb; bank public.zalo_bot_config;
BEGIN
 IF p_month IS NULL OR p_month<>date_trunc('month',p_month)::date OR p_month<'2000-01-01'
  OR p_month>date_trunc('month',now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date THEN RAISE EXCEPTION 'Tháng học phí không hợp lệ'; END IF;
 IF auth.role() IS DISTINCT FROM 'service_role' AND public.has_app_permission('tuition.view_all') IS DISTINCT FROM true
   AND EXISTS(SELECT 1 FROM public.parent_students ps WHERE ps.parent_id=p_parent AND ps.revoked_at IS NULL
     AND (p_students IS NULL OR ps.student_id=ANY(p_students))
     AND public.can_view_mindup_family_student(p_parent,ps.student_id) IS DISTINCT FROM true) THEN RAISE EXCEPTION 'Student scope denied'; END IF;
 children:=public.parent_notice_children(p_parent,p_month,p_students);
 IF jsonb_array_length(children)=0 THEN RETURN NULL; END IF;
 SELECT * INTO bank FROM public.zalo_bot_config WHERE id='default' AND is_active;
 IF bank.bank_account_no IS NULL OR bank.bank_account_no !~ '^[0-9]{6,30}$' OR bank.bank_name IS NULL
   THEN RAISE EXCEPTION 'Chưa cấu hình ngân hàng học phí'; END IF;
 RETURN jsonb_build_object('version',3,'kind','scheduled_tuition','month',to_char(p_month,'YYYY-MM'),
   'parent_id',p_parent,'children',children,
   'parentName',(SELECT full_name FROM public.users WHERE id=p_parent),
   'parentPhone',(SELECT regexp_replace(phone,'[^0-9]','','g') FROM public.users WHERE id=p_parent),
   'bank',jsonb_build_object('code',lower(regexp_replace(bank.bank_name,'[^a-zA-Z0-9]','','g')),
     'bankName',bank.bank_name,'account',bank.bank_account_no),
   'template',coalesce((SELECT notice_template FROM public.automatic_tuition_control WHERE id=1),''));
END;
$$;

CREATE OR REPLACE FUNCTION public.list_parent_notice_arrears(p_month date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
DECLARE result jsonb; bank public.zalo_bot_config;
BEGIN
 IF auth.uid() IS NULL OR public.has_app_permission('tuition.zalo_queue.manage') IS DISTINCT FROM true
   THEN RAISE EXCEPTION 'Tuition permission required'; END IF;
 SELECT * INTO bank FROM public.zalo_bot_config WHERE id='default' AND is_active;
 SELECT coalesce(jsonb_agg(jsonb_build_object('student_id',u.id,'student_name',u.full_name,'phone',u.phone,
   'debts',data.debts,'transfer_memo',public.parent_notice_memo(u.id,data.debts),
   'bank',jsonb_build_object('code',lower(regexp_replace(bank.bank_name,'[^a-zA-Z0-9]','','g')),'bankName',bank.bank_name,'account',bank.bank_account_no),
   'parents',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',p.id,'full_name',p.full_name,'phone',p.phone) ORDER BY p.id),'[]')
     FROM public.parent_students ps JOIN public.users p ON p.id=ps.parent_id
     WHERE ps.student_id=u.id AND ps.revoked_at IS NULL AND p.role::text='parent')) ORDER BY u.full_name),'[]') INTO result
 FROM public.users u CROSS JOIN LATERAL (SELECT public.parent_notice_debts(u.id,p_month) AS debts) data
 WHERE u.role::text='student' AND regexp_replace(u.phone,'[^0-9]','','g')~'^(0[0-9]{9}|84[0-9]{9})$'
   AND (public.has_app_permission('tuition.view_all') OR public.teacher_manages_student(u.id))
   AND jsonb_array_length(data.debts)>0;
 RETURN result;
END;
$$;

CREATE OR REPLACE FUNCTION public.preview_overdue_tuition_notices(p_template text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public SET jit=off AS $$
DECLARE today date:=(now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date; m date:=date_trunc('month',today)::date; recipients jsonb;
BEGIN
 IF NOT public.is_admin_actor() OR NOT public.has_app_permission('tuition.zalo_queue.manage') THEN RAISE EXCEPTION 'Không có quyền xem công nợ'; END IF;
 WITH candidates AS MATERIALIZED (
  SELECT u.id,u.full_name,public.tuition_notice_context(u.id,m) AS data,
    EXISTS(SELECT 1 FROM public.zalo_verified_links l WHERE l.audience_user_id=u.id AND l.enabled) AS linked,
    EXISTS(SELECT 1 FROM public.tuition_notice_jobs j WHERE j.parent_id=u.id AND j.month=m
      AND coalesce(j.payload->>'kind','') NOT IN ('actual_tuition','attendance_report')
      AND (j.status IN ('queued','processing') OR j.status='uncertain' AND j.scan_pass=1)) AS blocked,
    (SELECT max(j.updated_at) FROM public.tuition_notice_jobs j WHERE j.parent_id=u.id AND j.month=m
      AND j.status='sent' AND coalesce(j.payload->>'kind','') NOT IN ('actual_tuition','attendance_report')) AS last_sent_at
  FROM public.users u WHERE u.role::text='parent' AND EXISTS(SELECT 1 FROM public.parent_students ps WHERE ps.parent_id=u.id AND ps.revoked_at IS NULL)
 ) SELECT coalesce(jsonb_agg(jsonb_build_object('parent_id',c.id,'parent_name',c.full_name,'linked',c.linked,
   'blocked',c.blocked,'can_send',today>m+14 AND c.linked AND NOT c.blocked,'last_sent_at',c.last_sent_at,
   'remaining',(SELECT sum((d->>'remaining')::numeric) FROM jsonb_array_elements(c.data->'children') d),
   'notification',CASE WHEN nullif(btrim(p_template),'') IS NULL THEN c.data ELSE jsonb_set(c.data,'{template}',to_jsonb(p_template)) END)
   ORDER BY c.full_name),'[]') INTO recipients FROM candidates c WHERE c.data IS NOT NULL;
 RETURN jsonb_build_object('month',m,'today',today,'overdue',today>m+14,'manual',true,'recipients',recipients);
END;
$$;

INSERT INTO public.message_templates(id,name,content,is_enabled)
VALUES('tuition_actual_notice','Học phí thực tế theo lệnh #hocphithucte',
$sample$Trung tâm MindUp kính gửi Quý phụ huynh học phí thực tế tháng {Thang}, theo các buổi Có và Học bù đã ghi nhận:

{ChiTiet}

Ngân hàng: {TenNganHang}
Số tài khoản: {SoTaiKhoan}$sample$,true) ON CONFLICT(id) DO NOTHING;

CREATE OR REPLACE FUNCTION public.actual_tuition_notice_context(p_parent uuid,p_month date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
DECLARE data jsonb; details jsonb; request_month date; ids uuid[]; bank public.zalo_bot_config; content text; today date;
BEGIN
 today:=(now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date;
 request_month:=date_trunc('month',today)::date;
 IF p_month IS NULL OR p_month<>date_trunc('month',p_month)::date OR p_month<'2000-01-01'
   OR p_month>request_month THEN RETURN NULL; END IF;
 SELECT t.content INTO content FROM public.message_templates t WHERE t.id='tuition_actual_notice' AND t.is_enabled;
 IF nullif(btrim(content),'') IS NULL THEN RETURN NULL; END IF;
 SELECT * INTO bank FROM public.zalo_bot_config WHERE id='default' AND is_active;
 IF bank.bank_account_no IS NULL OR bank.bank_account_no !~ '^[0-9]{6,30}$' OR bank.bank_name IS NULL THEN RETURN NULL; END IF;
 data:=public.monthly_attendance_context(p_parent,p_month);
 IF data IS NULL THEN RETURN NULL; END IF;
 ids:=ARRAY(SELECT (c->>'student_id')::uuid FROM jsonb_array_elements(data->'children') c);
 details:=(data->'statement_context')||jsonb_build_object(
   'payments',(SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.id),'[]') FROM public.tuition_payments t WHERE t.student_id=ANY(ids) AND t.month=p_month),
   'discountRules',(SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.id),'[]') FROM public.tuition_discounts t WHERE t.student_id=ANY(ids)));
 RETURN data||jsonb_build_object('kind','actual_tuition','as_of',today,'statement_context',details,
   'template',content,'bank',jsonb_build_object('bankName',bank.bank_name,'account',bank.bank_account_no),
   'basis_signature',md5(details::text||content||today::text));
END;
$$;

-- Replay the class/fee snapshot from the last confirmed automatic notice,
-- but recheck outstanding balance and banking details before sending.
CREATE OR REPLACE FUNCTION public.parent_notice_replay(p_parent uuid,p_snapshot jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
DECLARE children jsonb; bank public.zalo_bot_config;
BEGIN
 SELECT * INTO bank FROM public.zalo_bot_config WHERE id='default' AND is_active;
 IF bank.bank_account_no IS DISTINCT FROM p_snapshot->'bank'->>'account'
   OR bank.bank_name IS DISTINCT FROM p_snapshot->'bank'->>'bankName' THEN RETURN NULL; END IF;
 WITH fresh AS (
   SELECT c,coalesce(jsonb_agg(d||jsonb_build_object('paid',coalesce(p.amount_paid,0),
     'remaining',(d->>'due')::numeric-coalesce(p.amount_paid,0)) ORDER BY d->>'month')
     FILTER (WHERE (d->>'due')::numeric>coalesce(p.amount_paid,0)),'[]') AS debts
   FROM jsonb_array_elements(p_snapshot->'children') c
   CROSS JOIN LATERAL jsonb_array_elements(c->'debts') d
   JOIN public.users u ON u.id=(c->>'student_id')::uuid
   LEFT JOIN public.tuition_payments p ON p.student_id=u.id AND p.month=(d->>'month')::date
   WHERE EXISTS(SELECT 1 FROM public.parent_students ps
       WHERE ps.parent_id=p_parent AND ps.student_id=u.id AND ps.revoked_at IS NULL)
     AND c->>'payment_phone'=regexp_replace(u.phone,'[^0-9]','','g')
   GROUP BY c
 )
 SELECT coalesce(jsonb_agg(c||jsonb_build_object('debts',debts,'remaining',
   (SELECT sum((d->>'remaining')::numeric) FROM jsonb_array_elements(debts) d),
   'transfer_memo',public.parent_notice_memo((c->>'student_id')::uuid,debts)) ORDER BY c->>'student_id'),'[]')
 INTO children FROM fresh WHERE jsonb_array_length(debts)>0;
 IF jsonb_array_length(children)=0 THEN RETURN NULL; END IF;
 RETURN p_snapshot||jsonb_build_object('children',children,'kind','scheduled_tuition_replay',
  'parentPhone',(SELECT regexp_replace(phone,'[^0-9]','','g') FROM public.users WHERE id=p_parent));
END;
$$;

CREATE OR REPLACE FUNCTION public.tuition_dispatch_context(p_job public.tuition_notice_jobs)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE ids uuid[]:=ARRAY(SELECT (c->>'student_id')::uuid FROM jsonb_array_elements(p_job.payload->'children') c);
 refreshed jsonb;
BEGIN
 CASE p_job.payload->>'kind'
 WHEN 'scheduled_tuition' THEN RETURN public.tuition_notice_context(p_job.parent_id,p_job.month,ids);
 WHEN 'scheduled_tuition_replay' THEN RETURN public.parent_notice_replay(p_job.parent_id,p_job.payload);
 WHEN 'legacy_tuition_replay' THEN RETURN public.legacy_tuition_notice_context(p_job.parent_id,p_job.month,ids);
 WHEN 'actual_tuition' THEN
  refreshed:=public.actual_tuition_notice_context(p_job.parent_id,p_job.month);
  IF refreshed->>'basis_signature' IS DISTINCT FROM p_job.payload->>'basis_signature' THEN RETURN NULL; END IF;
  RETURN refreshed;
 ELSE RETURN public.legacy_tuition_notice_context(p_job.parent_id,p_job.month,ids);
 END CASE;
END;
$$;

CREATE OR REPLACE FUNCTION public.queue_tuition_notice_zalo_command(p_uid text,p_month date,p_external_id text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE parent uuid; request_id text; job_id uuid; prior public.tuition_notice_jobs; data jsonb;
 actual boolean:=coalesce(p_external_id LIKE 'actual:%',false); child jsonb;
BEGIN
 IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'Service role required'; END IF;
 IF p_uid IS NULL OR p_external_id IS NULL OR p_uid!~'^[0-9]{1,30}$' OR p_external_id!~'^(actual:)?[0-9]{1,40}$'
  OR p_month IS NULL OR p_month<>date_trunc('month',p_month)::date
  OR p_month>date_trunc('month',now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date THEN RAISE EXCEPTION 'Invalid self command'; END IF;
 PERFORM 1 FROM public.mindup_zalo_dispatch_control WHERE id=1 FOR UPDATE;
 SELECT l.audience_user_id INTO parent FROM public.zalo_verified_links l
 JOIN public.users u ON u.id=l.audience_user_id AND u.role::text='parent' WHERE l.zalo_uid=p_uid AND l.enabled;
 IF parent IS NULL THEN RAISE EXCEPTION 'Cuộc trò chuyện chưa liên kết đúng phụ huynh'; END IF;
 request_id:='zalo-command:'||p_uid||':'||p_external_id;
 SELECT * INTO prior FROM public.tuition_notice_jobs WHERE request_key=request_id;
 IF FOUND THEN RETURN jsonb_build_object('queued',CASE WHEN prior.status IN ('queued','processing') THEN 1 ELSE 0 END,'id',prior.id); END IF;
 IF actual THEN
  data:=public.actual_tuition_notice_context(parent,p_month);
  IF data IS NULL THEN RETURN jsonb_build_object('queued',0,'reason','Chưa có dữ liệu học phí thực tế hoặc mẫu đã tắt.'); END IF;
 ELSE
  SELECT * INTO prior FROM public.tuition_notice_jobs WHERE parent_id=parent AND month=p_month AND source='automatic'
    AND status='sent' AND coalesce(payload->>'kind','') IN ('','scheduled_tuition')
  ORDER BY coalesce((payload->>'automatic_slot')::integer,0) DESC,created_at DESC,id LIMIT 1;
  IF NOT FOUND THEN RETURN jsonb_build_object('queued',0,'reason','Chưa có phiếu tự động đã gửi cho tháng này.'); END IF;
  IF prior.payload->>'kind'='scheduled_tuition' THEN
   data:=public.parent_notice_replay(parent,prior.payload);
  ELSE
   data:=public.legacy_tuition_notice_context(parent,p_month,
     ARRAY(SELECT (c->>'student_id')::uuid FROM jsonb_array_elements(prior.payload->'children') c));
   IF data->'children'=prior.payload->'children' AND data->'bank'=prior.payload->'bank' THEN
    data:=prior.payload||jsonb_build_object('kind','legacy_tuition_replay','parentPhone',data->>'parentPhone');
   ELSE data:=NULL; END IF;
  END IF;
  IF data IS NULL THEN RETURN jsonb_build_object('queued',0,'reason','Không có học phí còn thiếu đủ điều kiện gửi.'); END IF;
 END IF;
 IF EXISTS(SELECT 1 FROM public.tuition_notice_jobs j WHERE j.parent_id=parent AND j.month=p_month
   AND (j.status IN ('queued','processing') OR j.status='uncertain' AND j.scan_pass=1)
   AND CASE WHEN actual THEN j.payload->>'kind'='actual_tuition'
       ELSE coalesce(j.payload->>'kind','') NOT IN ('actual_tuition','attendance_report') END) THEN
  RETURN jsonb_build_object('queued',0,'reason','Đã có yêu cầu học phí chờ xử lý hoặc cần đối soát.');
 END IF;
 IF NOT actual AND data->>'kind'='scheduled_tuition_replay' THEN
  FOR child IN SELECT value FROM jsonb_array_elements(data->'children') LOOP
   PERFORM public.register_parent_notice_bundle((child->>'student_id')::uuid,child->'debts');
  END LOOP;
 END IF;
 INSERT INTO public.tuition_notice_jobs(request_key,batch_id,parent_id,month,source,payload)
 VALUES(request_id,CASE WHEN actual THEN md5(request_id)::uuid ELSE prior.batch_id END,parent,p_month,'command',data)
 RETURNING id INTO job_id;
 RETURN jsonb_build_object('queued',1,'id',job_id);
END;
$$;

DO $migration$
DECLARE definition text; target regprocedure; alias_name text; anchor text; replacement text;
BEGIN
 target:='public.automatic_tuition_candidates()'::regprocedure;
 definition:=pg_get_functiondef(target);
 definition:=regexp_replace(definition,'PERFORM public\.refresh_scheduled_tuition\(NULL,date_trunc\(''month'',now\(\) AT TIME ZONE ''Asia/Ho_Chi_Minh''\)::date\);','');
 EXECUTE replace(definition,'public.automatic_tuition_snapshot(','public.parent_notice_children(');

 target:='public.enqueue_tuition_notice_internal(uuid,date,uuid[],text,text,uuid)'::regprocedure;
 definition:=pg_get_functiondef(target);
 IF position('public.register_parent_notice_bundle(' IN definition)=0 THEN
  anchor:='public.register_tuition_bundle(';
  IF position(anchor IN definition)=0 THEN RAISE EXCEPTION 'Unexpected tuition bundle hook'; END IF;
  EXECUTE replace(definition,anchor,'public.register_parent_notice_bundle(');
 END IF;

 target:='public.queue_overdue_tuition_manual(uuid,text,uuid[])'::regprocedure;
 definition:=pg_get_functiondef(target);
 IF position('batch_template_override' IN definition)=0 THEN
  anchor:='IF job IS NOT NULL THEN n:=n+1; END IF;';
  IF position(anchor IN definition)=0 THEN RAISE EXCEPTION 'Unexpected manual preview/queue hook'; END IF;
  EXECUTE replace(definition,anchor,$body$IF job IS NOT NULL THEN
   -- batch_template_override: the preview is scoped to this batch.
   IF nullif(btrim(p_template),'') IS NOT NULL THEN
    IF length(p_template)>4000 THEN RAISE EXCEPTION 'Mẫu tin quá dài'; END IF;
    UPDATE public.tuition_notice_jobs SET payload=jsonb_set(payload,'{template}',to_jsonb(p_template))
    WHERE id=job AND status='queued' AND manifest IS NULL AND next_part=0 AND NOT part_started;
   END IF;
   n:=n+1;
  END IF;$body$);
 END IF;

 target:='public.reconcile_tuition_bundle(uuid)'::regprocedure;
 definition:=pg_get_functiondef(target);
 IF position('bundle.notice_dues' IN definition)=0 THEN
  anchor:=substring(definition from 'allocated:=least\(remaining,[^;]+\);');
  IF anchor IS NULL THEN RAISE EXCEPTION 'Unexpected tuition allocation hook'; END IF;
  replacement:=$body$allocated:=least(remaining,greatest(0,coalesce((bundle.notice_dues->>payment.month::text)::numeric,0)-payment.amount_paid));$body$;
  EXECUTE replace(definition,anchor,'IF bundle.notice_dues IS NULL THEN '||anchor||' ELSE '||replacement||' END IF;');
 END IF;

 FOREACH target IN ARRAY ARRAY['public.claim_tuition_notification(boolean)'::regprocedure,
   'public.begin_tuition_notification_part(uuid,uuid,integer,boolean)'::regprocedure] LOOP
  definition:=pg_get_functiondef(target);
  alias_name:=CASE WHEN target='public.claim_tuition_notification(boolean)'::regprocedure THEN 'job' ELSE 'j' END;
  anchor:=format($body$public.tuition_notice_context(%1$s.parent_id,%1$s.month,ARRAY(SELECT (c->>'student_id')::uuid FROM jsonb_array_elements(%1$s.payload->'children')c))$body$,alias_name);
  IF position('public.tuition_dispatch_context(' IN definition)=0 THEN
   IF position(anchor IN definition)=0 THEN RAISE EXCEPTION 'Unexpected dispatch hook: %',target; END IF;
   EXECUTE replace(definition,anchor,'public.tuition_dispatch_context('||alias_name||')');
  END IF;
 END LOOP;

 target:='public.prepare_tuition_notification(uuid,uuid,jsonb,text)'::regprocedure;
 definition:=pg_get_functiondef(target);
 anchor:='jsonb_array_length(p_manifest) NOT BETWEEN 2 AND 100';
 IF position('actual_tuition' IN definition)=0 THEN
  IF position(anchor IN definition)=0 THEN RAISE EXCEPTION 'Unexpected manifest validation'; END IF;
  EXECUTE replace(definition,anchor,$body$jsonb_array_length(p_manifest) NOT BETWEEN (CASE WHEN j.payload->>'kind'='actual_tuition' THEN 1 ELSE 2 END) AND 100$body$);
 END IF;

 FOR target IN SELECT unnest(ARRAY['public.message_automation_systems()'::regprocedure,
   'public.update_message_automation_system(text,text,boolean)'::regprocedure]) LOOP
  definition:=pg_get_functiondef(target);
  EXECUTE replace(definition,'''parent_greeting'')','''parent_greeting'',''tuition_actual_notice'')');
 END LOOP;
END;
$migration$;

REVOKE ALL ON FUNCTION public.parent_notice_components(uuid,date),public.parent_notice_debts(uuid,date),
 public.parent_notice_children(uuid,date,uuid[]),public.tuition_notice_context(uuid,date,uuid[]),
 public.parent_notice_memo(uuid,jsonb),public.register_parent_notice_bundle(uuid,jsonb),
 public.actual_tuition_notice_context(uuid,date),public.parent_notice_replay(uuid,jsonb),
 public.tuition_dispatch_context(public.tuition_notice_jobs) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.queue_tuition_notice_zalo_command(text,date,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.queue_tuition_notice_zalo_command(text,date,text) TO service_role;
REVOKE ALL ON FUNCTION public.list_parent_notice_arrears(date) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.list_parent_notice_arrears(date) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
