BEGIN;
CREATE TABLE public.enrollment_disclosure (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  draft jsonb NOT NULL DEFAULT '{}'::jsonb,
  published jsonb,
  revision integer NOT NULL DEFAULT 0
);
INSERT INTO public.enrollment_disclosure DEFAULT VALUES;
ALTER TABLE public.enrollment_disclosure ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.enrollment_disclosure FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.enrollment_disclosure_classes()
RETURNS jsonb LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH today AS (SELECT (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS d)
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id',c.id,'name',c.class_name,'subject',sj.name,'grade',g.name,
    'fee',coalesce(rate.entry->'tuition_fee',to_jsonb(c.tuition_fee)),
    'unit',coalesce(rate.entry->>'tuition_type',c.tuition_type::text),
    'schedule',coalesce(s.slots,'[]'::jsonb),'teachers',coalesce(t.teachers,'[]'::jsonb)
  ) ORDER BY c.class_name,c.id),'[]'::jsonb)
  FROM public.classes c
  CROSS JOIN today
  LEFT JOIN public.grades g ON g.id=c.grade_id
  LEFT JOIN public.subjects sj ON sj.id=c.subject_id
  LEFT JOIN LATERAL (
    SELECT entry FROM jsonb_array_elements(coalesce(c.tuition_history,'[]'::jsonb)) h(entry)
    WHERE entry->>'effective_from' <= to_char(today.d,'YYYY-MM')||'-01'
    ORDER BY entry->>'effective_from' DESC LIMIT 1
  ) rate ON true
  LEFT JOIN LATERAL (
    SELECT jsonb_agg(jsonb_build_object('weekday',cs.weekday,'start',to_char(cs.start_time,'HH24:MI'),
      'end',to_char(cs.end_time,'HH24:MI'),'room',r.room_name,
      'minutes',extract(epoch FROM (cs.end_time-cs.start_time))/60)
      ORDER BY cs.weekday,cs.start_time,cs.id) AS slots
    FROM public.class_schedules cs LEFT JOIN public.rooms r ON r.id=cs.room_id
    WHERE cs.class_id=c.id AND coalesce(cs.effective_from,date '2000-01-01')=(
      SELECT max(coalesce(v.effective_from,date '2000-01-01')) FROM public.class_schedules v
      WHERE v.class_id=c.id AND coalesce(v.effective_from,date '2000-01-01')<=today.d)
  ) s ON true
  LEFT JOIN LATERAL (
    SELECT jsonb_agg(jsonb_build_object('id',u.id,'name',u.full_name) ORDER BY u.full_name,u.id) AS teachers
    FROM public.users u WHERE u.role::text IN ('teacher','admin')
      AND EXISTS (SELECT 1 FROM public.class_teachers ct WHERE ct.class_id=c.id AND ct.teacher_id=u.id)
  ) t ON true
  WHERE c.hidden IS NOT TRUE;
$$;

CREATE FUNCTION public.get_enrollment_disclosure_admin()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT public.is_admin_actor() THEN RAISE EXCEPTION 'Chỉ quản trị viên được chỉnh sửa Mẫu số 02.'; END IF;
  RETURN (SELECT jsonb_build_object('draft',e.draft,'published',e.published,
    'revision',e.revision,'classes',public.enrollment_disclosure_classes())
    FROM public.enrollment_disclosure e WHERE e.singleton);
END;
$$;

CREATE FUNCTION public.get_public_enrollment_disclosure()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT published FROM public.enrollment_disclosure WHERE singleton;
$$;

CREATE FUNCTION public.save_enrollment_disclosure(p_draft jsonb,p_revision integer,p_publish boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  current_data public.enrollment_disclosure%ROWTYPE;
  current_class jsonb;
  selected jsonb;
  teacher jsonb;
  profile jsonb;
  profile_id text;
  names jsonb;
  public_teachers jsonb := '{}'::jsonb;
  public_classes jsonb := '[]'::jsonb;
  snapshot jsonb;
BEGIN
  IF NOT public.is_admin_actor() THEN RAISE EXCEPTION 'Chỉ quản trị viên được chỉnh sửa Mẫu số 02.'; END IF;
  IF jsonb_typeof(p_draft) IS DISTINCT FROM 'object' OR octet_length(p_draft::text)>150000
    OR jsonb_typeof(p_draft->'classes') IS DISTINCT FROM 'object'
    OR jsonb_typeof(p_draft->'teachers') IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Dữ liệu bản soạn không hợp lệ.';
  END IF;
  SELECT * INTO current_data FROM public.enrollment_disclosure WHERE singleton FOR UPDATE;
  IF current_data.revision IS DISTINCT FROM p_revision THEN
    RAISE EXCEPTION 'Bản soạn đã thay đổi trên thiết bị khác. Hãy tải lại trước khi lưu.';
  END IF;
  IF p_publish THEN
    IF nullif(btrim(p_draft->>'facility'),'') IS NULL OR nullif(btrim(p_draft->>'address'),'') IS NULL
      OR coalesce(p_draft->>'hotline','') !~ '^[+0-9 ()-]{8,24}$'
      OR coalesce(p_draft->>'year','') !~ '^[0-9]{4}$' THEN
      RAISE EXCEPTION 'Điền đủ tên cơ sở, địa chỉ, số liên hệ và năm tuyển sinh.';
    END IF;
    FOR current_class IN SELECT value FROM jsonb_array_elements(public.enrollment_disclosure_classes()) LOOP
      selected := p_draft->'classes'->(current_class->>'id');
      CONTINUE WHEN selected->>'visible' IS DISTINCT FROM 'true';
      IF nullif(btrim(selected->>'format'),'') IS NULL OR nullif(btrim(current_class->>'subject'),'') IS NULL
        OR nullif(btrim(current_class->>'grade'),'') IS NULL
        OR coalesce(current_class->>'unit','') NOT IN ('per_session','per_month','per_course')
        OR coalesce((current_class->>'fee')::numeric,-1)<0
        OR jsonb_array_length(current_class->'schedule')=0
        OR jsonb_array_length(current_class->'teachers')=0
        OR EXISTS(SELECT 1 FROM jsonb_array_elements(current_class->'schedule') value
          WHERE coalesce((value->>'minutes')::numeric,0)<=0 OR coalesce((value->>'weekday')::int,0) NOT BETWEEN 1 AND 7)
      THEN RAISE EXCEPTION 'Lớp % cần đủ môn, khối, hình thức, lịch, học phí và người dạy.',current_class->>'name'; END IF;
      names := '[]'::jsonb;
      FOR teacher IN SELECT value FROM jsonb_array_elements(current_class->'teachers') LOOP
        profile_id := teacher->>'id';
        profile := p_draft->'teachers'->profile_id;
        IF nullif(btrim(profile->>'name'),'') IS NULL OR nullif(btrim(profile->>'qualification'),'') IS NULL
          OR nullif(btrim(profile->>'specialty'),'') IS NULL OR nullif(btrim(profile->>'workplace'),'') IS NULL THEN
          RAISE EXCEPTION 'Điền họ tên, trình độ, chuyên ngành và đơn vị công tác cho %.',teacher->>'name';
        END IF;
        public_teachers := public_teachers || jsonb_build_object(profile_id,jsonb_build_object(
          'name',btrim(profile->>'name'),'qualification',btrim(profile->>'qualification'),
          'specialty',btrim(profile->>'specialty'),'workplace',btrim(profile->>'workplace'),'note',btrim(profile->>'note')));
        names := names || jsonb_build_array(btrim(profile->>'name'));
      END LOOP;
      public_classes := public_classes || jsonb_build_array(
        (current_class - 'id' - 'teachers') || jsonb_build_object('teachers',names,'format',btrim(selected->>'format')));
    END LOOP;
    IF jsonb_array_length(public_classes)=0 THEN RAISE EXCEPTION 'Chọn ít nhất một lớp để công khai.'; END IF;
    snapshot := jsonb_build_object('facility',btrim(p_draft->>'facility'),'address',btrim(p_draft->>'address'),
      'hotline',btrim(p_draft->>'hotline'),'year',p_draft->>'year','classes',public_classes,
      'teachers',(SELECT jsonb_agg(value ORDER BY value->>'name') FROM jsonb_each(public_teachers)),
      'published_at',clock_timestamp());
  END IF;
  UPDATE public.enrollment_disclosure SET draft=p_draft,
    published=coalesce(snapshot,current_data.published),revision=revision+1 WHERE singleton;
  RETURN public.get_enrollment_disclosure_admin();
END;
$$;

REVOKE ALL ON FUNCTION public.enrollment_disclosure_classes() FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.get_enrollment_disclosure_admin() FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.get_public_enrollment_disclosure() FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.save_enrollment_disclosure(jsonb,integer,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.get_public_enrollment_disclosure() TO anon,authenticated;
GRANT EXECUTE ON FUNCTION public.get_enrollment_disclosure_admin(),public.save_enrollment_disclosure(jsonb,integer,boolean) TO authenticated;
COMMIT;
