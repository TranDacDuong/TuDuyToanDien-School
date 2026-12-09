BEGIN;
ALTER TABLE public.enrollment_disclosure
  ADD COLUMN live_classes jsonb,
  ADD COLUMN live_teachers jsonb NOT NULL DEFAULT '{}'::jsonb;

-- Older published copies do not include IDs. Only recover keys from unique matches.
WITH previous AS (
  SELECT * FROM public.enrollment_disclosure WHERE published IS NOT NULL
), class_matches AS (
  SELECT row->>'name' AS name,min(c.id::text) AS id,min(row->>'format') AS format
  FROM previous
  CROSS JOIN LATERAL jsonb_array_elements(published->'classes') rows(row)
  JOIN public.classes c ON c.class_name=row->>'name'
  GROUP BY row->>'name' HAVING count(*)=1
), teacher_matches AS (
  SELECT row,min(candidate.key) AS id
  FROM previous
  CROSS JOIN LATERAL jsonb_array_elements(published->'teachers') rows(row)
  CROSS JOIN LATERAL jsonb_each(coalesce(draft->'teachers','{}')) candidate
  WHERE btrim(candidate.value->>'name')=row->>'name'
  GROUP BY row HAVING count(*)=1
)
UPDATE public.enrollment_disclosure e SET
  live_classes=(SELECT jsonb_object_agg(id,jsonb_build_object('visible',true,'format',format)) FROM class_matches),
  live_teachers=(SELECT coalesce(jsonb_object_agg(id,row),'{}') FROM teacher_matches)
WHERE e.published IS NOT NULL
  AND jsonb_array_length(e.published->'classes')=(SELECT count(*) FROM class_matches)
  AND jsonb_array_length(e.published->'teachers')=(SELECT count(*) FROM teacher_matches);

CREATE FUNCTION public.capture_enrollment_disclosure_selection()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NEW.published IS DISTINCT FROM OLD.published THEN
    NEW.live_classes := NEW.draft->'classes';
    NEW.live_teachers := coalesce(NEW.draft->'teachers','{}'::jsonb);
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER capture_enrollment_disclosure_selection
  BEFORE UPDATE OF published ON public.enrollment_disclosure
  FOR EACH ROW EXECUTE FUNCTION public.capture_enrollment_disclosure_selection();
REVOKE ALL ON FUNCTION public.capture_enrollment_disclosure_selection() FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.get_public_enrollment_disclosure()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  config public.enrollment_disclosure%ROWTYPE;
  c jsonb;
  choice jsonb;
  teacher jsonb;
  profile jsonb;
  teacher_id text;
  names jsonb;
  class_profiles jsonb;
  all_teachers jsonb := '{}'::jsonb;
  all_classes jsonb := '[]'::jsonb;
BEGIN
  SELECT * INTO config FROM public.enrollment_disclosure WHERE singleton;
  IF config.published IS NULL OR config.live_classes IS NULL THEN RETURN config.published; END IF;
  FOR c IN SELECT value FROM jsonb_array_elements(public.enrollment_disclosure_classes()) LOOP
    choice := config.live_classes->(c->>'id');
    CONTINUE WHEN choice->>'visible' IS DISTINCT FROM 'true';
    CONTINUE WHEN nullif(btrim(c->>'subject'),'') IS NULL OR nullif(btrim(c->>'grade'),'') IS NULL
      OR coalesce(c->>'unit','') NOT IN ('per_session','per_month','per_course')
      OR coalesce((c->>'fee')::numeric,-1)<0
      OR jsonb_array_length(c->'schedule')=0 OR jsonb_array_length(c->'teachers')=0
      OR EXISTS (SELECT 1 FROM jsonb_array_elements(c->'schedule') s
        WHERE coalesce((s->>'minutes')::numeric,0)<=0 OR coalesce((s->>'weekday')::int,0) NOT BETWEEN 1 AND 7);
    names := '[]'::jsonb;
    class_profiles := '{}'::jsonb;
    FOR teacher IN SELECT value FROM jsonb_array_elements(c->'teachers') LOOP
      teacher_id := teacher->>'id';
      profile := config.live_teachers->teacher_id;
      CONTINUE WHEN nullif(btrim(profile->>'name'),'') IS NULL
        OR nullif(btrim(profile->>'qualification'),'') IS NULL
        OR nullif(btrim(profile->>'specialty'),'') IS NULL
        OR nullif(btrim(profile->>'workplace'),'') IS NULL;
      names := names || jsonb_build_array(btrim(profile->>'name'));
      class_profiles := class_profiles || jsonb_build_object(teacher_id,jsonb_build_object(
        'name',btrim(profile->>'name'),'qualification',btrim(profile->>'qualification'),
        'specialty',btrim(profile->>'specialty'),'workplace',btrim(profile->>'workplace'),'note',btrim(profile->>'note')));
    END LOOP;
    CONTINUE WHEN jsonb_array_length(names)<>jsonb_array_length(c->'teachers');
    all_teachers := all_teachers || class_profiles;
    all_classes := all_classes || jsonb_build_array((c-'id'-'teachers') || jsonb_build_object('teachers',names,'format',choice->>'format'));
  END LOOP;
  RETURN config.published || jsonb_build_object('classes',all_classes,
    'teachers',coalesce((SELECT jsonb_agg(value ORDER BY value->>'name') FROM jsonb_each(all_teachers)),'[]'::jsonb),
    'live',true);
END;
$$;

CREATE OR REPLACE FUNCTION public.get_enrollment_disclosure_admin()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT public.is_admin_actor() THEN RAISE EXCEPTION 'Chỉ quản trị viên được chỉnh sửa Mẫu số 02.'; END IF;
  RETURN (SELECT jsonb_build_object('draft',e.draft,'published',public.get_public_enrollment_disclosure(),
    'revision',e.revision,'classes',public.enrollment_disclosure_classes())
    FROM public.enrollment_disclosure e WHERE e.singleton);
END;
$$;

CREATE FUNCTION public.save_enrollment_teacher_profile(p_teacher uuid,p_profile jsonb,p_revision integer)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  profile jsonb;
  profile_key text := p_teacher::text;
BEGIN
  IF NOT public.is_admin_actor() THEN RAISE EXCEPTION 'Chỉ quản trị viên được chỉnh sửa thông tin công khai.'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.users WHERE id=p_teacher AND role::text IN ('teacher','admin')) THEN
    RAISE EXCEPTION 'Tài khoản này không thuộc danh sách người dạy.';
  END IF;
  profile := jsonb_build_object('name',btrim(p_profile->>'name'),'qualification',btrim(p_profile->>'qualification'),
    'specialty',btrim(p_profile->>'specialty'),'workplace',btrim(p_profile->>'workplace'),'note',btrim(p_profile->>'note'));
  IF EXISTS(SELECT 1 FROM jsonb_each_text(profile) WHERE char_length(value)>220)
    OR EXISTS(SELECT 1 FROM jsonb_each_text(profile-'note') WHERE nullif(value,'') IS NULL) THEN
    RAISE EXCEPTION 'Điền họ tên, trình độ, chuyên ngành và đơn vị công tác. Mỗi mục tối đa 220 ký tự.';
  END IF;
  UPDATE public.enrollment_disclosure SET
    draft=jsonb_set(draft,'{teachers}',coalesce(draft->'teachers','{}'::jsonb)||jsonb_build_object(profile_key,profile)),
    live_teachers=live_teachers||jsonb_build_object(profile_key,profile),
    revision=revision+1
  WHERE singleton AND revision=p_revision;
  IF NOT FOUND THEN RAISE EXCEPTION 'Hồ sơ đã thay đổi trên thiết bị khác. Hãy mở lại và thử lại.'; END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.save_enrollment_teacher_profile(uuid,jsonb,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.save_enrollment_teacher_profile(uuid,jsonb,integer) TO authenticated;
COMMIT;
