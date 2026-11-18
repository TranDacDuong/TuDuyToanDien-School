-- Deploy this migration before updating zalo-gateway, then restart the laptop bot.
BEGIN;

CREATE TABLE IF NOT EXISTS public.zalo_learning_commands (
  zalo_uid text NOT NULL,
  external_id text NOT NULL,
  parent_id uuid NOT NULL,
  student_ids uuid[] NOT NULL,
  outbox_id uuid NOT NULL UNIQUE REFERENCES public.zalo_outbox(id) ON DELETE CASCADE,
  PRIMARY KEY (zalo_uid, external_id)
);
ALTER TABLE public.zalo_learning_commands ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.zalo_learning_commands FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.queue_zalo_learning_command(
  p_uid text, p_external_id text, p_kind text, p_month date
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE
  v_parent uuid;
  v_students uuid[];
  v_today date := (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date;
  v_header text;
  v_content text;
  v_conversation uuid;
  v_message uuid;
  v_job uuid;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'Service role required'; END IF;
  IF p_uid IS NULL OR p_uid !~ '^[0-9]{1,30}$' OR p_external_id IS NULL OR p_external_id !~ '^[0-9]{1,40}$'
     OR p_kind IS NULL OR p_kind NOT IN ('lichhoc','diemdanh','ketqua')
     OR (p_kind='diemdanh' AND (p_month IS NULL OR extract(day FROM p_month)<>1))
     OR (p_kind<>'diemdanh' AND p_month IS NOT NULL) THEN
    RAISE EXCEPTION 'Invalid learning command';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('zalo-learning:'||p_uid||':'||p_external_id,0));
  IF EXISTS (SELECT 1 FROM public.zalo_learning_commands WHERE zalo_uid=p_uid AND external_id=p_external_id) THEN
    RETURN jsonb_build_object('status','duplicate');
  END IF;

  SELECT u.id INTO v_parent FROM public.zalo_verified_links link
  JOIN public.users u ON u.id=link.audience_user_id AND u.role::text='parent'
  WHERE link.zalo_uid=p_uid AND link.enabled;
  IF v_parent IS NULL THEN RETURN jsonb_build_object('status','not_linked'); END IF;
  SELECT array_agg(DISTINCT student_id ORDER BY student_id) INTO v_students
  FROM public.parent_students WHERE parent_id=v_parent AND revoked_at IS NULL;
  IF v_students IS NULL THEN RETURN jsonb_build_object('status','no_data'); END IF;

  IF p_kind='lichhoc' THEN
    v_header := 'LỊCH HỌC';
    WITH memberships AS (
      SELECT DISTINCT cs.student_id,cs.class_id
      FROM public.class_students cs
      WHERE cs.student_id=ANY(v_students) AND NOT coalesce(cs.is_trial,false)
        AND (cs.joined_at IS NULL OR (cs.joined_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date<=v_today)
        AND (cs.left_at IS NULL OR (cs.left_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date>=v_today)
    ), versions AS (
      SELECT m.*,v.day
      FROM memberships m CROSS JOIN LATERAL (
        SELECT min(upcoming.day) AS next_day
        FROM (
          SELECT s.effective_from AS day FROM public.class_schedules s WHERE s.class_id=m.class_id
          UNION ALL
          SELECT ch.effective_from FROM public.class_student_schedules ch
          WHERE ch.class_id=m.class_id AND ch.student_id=m.student_id
        ) upcoming WHERE upcoming.day>v_today
      ) d CROSS JOIN LATERAL (VALUES (v_today),(d.next_day)) v(day)
    ), formatted AS (
      SELECT u.full_name,c.class_name,v.student_id,v.class_id,v.day,
        string_agg(concat(CASE WHEN s.weekday=7 THEN 'CN' ELSE 'T'||(s.weekday+1) END,
          ' ',to_char(s.start_time,'HH24:MI'),'–',to_char(s.end_time,'HH24:MI'),
          CASE WHEN r.room_name IS NOT NULL THEN ' · '||r.room_name ELSE '' END,
          CASE WHEN nullif(to_jsonb(r)->>'location','') IS NOT NULL THEN ' ('||(to_jsonb(r)->>'location')||')' ELSE '' END),
          E'\n' ORDER BY s.weekday,s.start_time,s.id) AS sessions
      FROM versions v
      JOIN LATERAL (
        SELECT cs.* FROM public.class_schedules cs
        WHERE cs.class_id=v.class_id AND cs.effective_from=(
          SELECT max(version.effective_from) FROM public.class_schedules version
          WHERE version.class_id=v.class_id AND version.effective_from<=v.day
        )
      ) s ON true
      JOIN public.users u ON u.id=v.student_id
      JOIN public.classes c ON c.id=v.class_id
      LEFT JOIN public.rooms r ON r.id=s.room_id
      LEFT JOIN LATERAL (
        SELECT max(effective_from) AS day FROM public.class_student_schedules
        WHERE class_id=v.class_id AND student_id=v.student_id AND effective_from<=v.day
      ) choice ON true
      WHERE choice.day IS NULL OR EXISTS (
        SELECT 1 FROM public.class_student_schedules ch
        WHERE ch.class_id=v.class_id AND ch.student_id=v.student_id AND ch.effective_from=choice.day
          AND (ch.schedule_id=s.id OR (ch.session_no=s.session_no AND NOT EXISTS (
            SELECT 1 FROM public.class_schedules exact
            WHERE exact.id=ch.schedule_id AND exact.effective_from=s.effective_from
          )))
      )
      GROUP BY u.full_name,c.class_name,v.student_id,v.class_id,v.day
    )
    SELECT string_agg(concat(full_name,' — ',class_name,
      CASE WHEN day>v_today THEN ' (từ '||to_char(day,'DD/MM/YYYY')||')' ELSE '' END,E'\n',sessions),
      E'\n\n' ORDER BY full_name,student_id,class_name,class_id,day) INTO v_content FROM formatted;
  ELSIF p_kind='diemdanh' THEN
    v_header := 'ĐIỂM DANH THÁNG '||to_char(p_month,'MM/YYYY');
    WITH recorded AS (
      SELECT u.full_name,c.class_name,a.student_id,a.class_id,
        string_agg(to_char(a.date,'DD/MM')||' '||CASE a.status
          WHEN 'present' THEN 'Có mặt' WHEN 'absent' THEN 'Vắng'
          WHEN 'makeup' THEN 'Học bù' WHEN 'trial' THEN 'Học thử' END,
          ' · ' ORDER BY a.date) AS days
      FROM public.attendance a
      JOIN public.users u ON u.id=a.student_id
      JOIN public.classes c ON c.id=a.class_id
      WHERE a.student_id=ANY(v_students) AND a.date>=p_month AND a.date<p_month+interval '1 month'
        AND a.date<=v_today AND a.status IN ('present','absent','makeup','trial')
      GROUP BY u.full_name,c.class_name,a.student_id,a.class_id
    )
    SELECT string_agg(full_name||' — '||class_name||E'\n'||days,
      E'\n\n' ORDER BY full_name,student_id,class_name,class_id) INTO v_content FROM recorded;
  ELSE
    v_header := 'NHẬN XÉT GẦN NHẤT';
    WITH latest AS (
      SELECT DISTINCT ON (e.student_id) e.student_id,u.full_name,c.class_name,
        coalesce(e.notification_published_at,e.sent_at) AS published_at,
        trim(regexp_replace(coalesce(nullif(e.final_message,''),e.generated_message,''),'__(ACTION|CHART|EVALUATION)__.*$','','s')) AS note
      FROM public.evaluation_zalo_publications publication
      JOIN public.session_student_evaluations e ON e.id=publication.evaluation_id
      JOIN public.users u ON u.id=e.student_id
      JOIN public.classes c ON c.id=e.class_id
      WHERE publication.parent_id=v_parent AND e.student_id=ANY(v_students)
        AND (e.notification_published_at IS NOT NULL OR (e.state='sent' AND e.sent_at IS NOT NULL))
        AND nullif(trim(coalesce(nullif(e.final_message,''),e.generated_message,'')), '') IS NOT NULL
      ORDER BY e.student_id,coalesce(e.notification_published_at,e.sent_at) DESC,e.id
    )
    SELECT string_agg(full_name||' — '||class_name||' ('||
      to_char(published_at AT TIME ZONE 'Asia/Ho_Chi_Minh','DD/MM/YYYY')||')'||E'\n'||note,
      E'\n\n' ORDER BY full_name,student_id) INTO v_content FROM latest WHERE note<>'';
  END IF;

  IF v_content IS NULL THEN RETURN jsonb_build_object('status','no_data'); END IF;
  v_content := 'MindUp · '||v_header||E'\n\n'||v_content;
  IF length(v_content)>1900 THEN RETURN jsonb_build_object('status','too_long'); END IF;

  v_conversation := public.ensure_mindup_official_audience_conversation(v_parent);
  INSERT INTO public.messages(conversation_id,sender_id,content,transport,zalo_dispatch_source)
  VALUES(v_conversation,'00000000-0000-0000-0000-000000000001',v_content,'web','learning_command')
  RETURNING id INTO v_message;
  INSERT INTO public.zalo_outbox(message_id,conversation_id,audience_user_id,zalo_uid,content,dispatch_priority)
  VALUES(v_message,v_conversation,v_parent,p_uid,v_content,0) RETURNING id INTO v_job;
  INSERT INTO public.zalo_learning_commands(zalo_uid,external_id,parent_id,student_ids,outbox_id)
  VALUES(p_uid,p_external_id,v_parent,v_students,v_job);
  RETURN jsonb_build_object('status','queued');
END;
$$;

CREATE OR REPLACE FUNCTION public.validate_zalo_learning_command(p_job uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
  SELECT auth.role()='service_role' AND EXISTS (
    SELECT 1 FROM public.zalo_learning_commands cmd
    JOIN public.zalo_outbox job ON job.id=cmd.outbox_id AND job.status='processing'
      AND job.audience_user_id=cmd.parent_id AND job.zalo_uid=cmd.zalo_uid
    JOIN public.zalo_verified_links link ON link.audience_user_id=cmd.parent_id AND link.zalo_uid=cmd.zalo_uid AND link.enabled
    JOIN public.users u ON u.id=cmd.parent_id AND u.role::text='parent'
    WHERE cmd.outbox_id=p_job AND NOT EXISTS (
      SELECT 1 FROM unnest(cmd.student_ids) child(id)
      WHERE NOT EXISTS (
        SELECT 1 FROM public.parent_students ps
        WHERE ps.parent_id=cmd.parent_id AND ps.student_id=child.id AND ps.revoked_at IS NULL
      )
    )
  );
$$;

CREATE OR REPLACE FUNCTION public.claim_zalo_dispatch_with_learning_metadata(
  p_spacing_seconds integer,p_batch_size integer,p_batch_pause_seconds integer,
  p_today date,p_slot integer,p_allowed boolean
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_job jsonb;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'Service role required'; END IF;
  v_job := public.claim_next_mindup_zalo_dispatch_with_automatic(
    p_spacing_seconds,p_batch_size,p_batch_pause_seconds,p_today,p_slot,p_allowed);
  IF v_job->>'kind'='web' AND EXISTS (
    SELECT 1 FROM public.zalo_learning_commands WHERE outbox_id=(v_job->>'job_id')::uuid
  ) THEN
    RETURN v_job||'{"learning_command":true}'::jsonb;
  END IF;
  RETURN v_job;
END;
$$;

REVOKE ALL ON FUNCTION public.queue_zalo_learning_command(text,text,text,date),
  public.validate_zalo_learning_command(uuid),
  public.claim_zalo_dispatch_with_learning_metadata(integer,integer,integer,date,integer,boolean)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.queue_zalo_learning_command(text,text,text,date),
  public.validate_zalo_learning_command(uuid),
  public.claim_zalo_dispatch_with_learning_metadata(integer,integer,integer,date,integer,boolean)
  TO service_role;

COMMIT;
