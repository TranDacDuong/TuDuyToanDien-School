BEGIN;
CREATE TABLE public.facility_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 160),
  body text NOT NULL DEFAULT '' CHECK (length(body) <= 60000),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE public.facility_documents ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.facility_documents FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.facility_documents TO authenticated;
CREATE POLICY facility_admin_read ON public.facility_documents FOR SELECT TO authenticated
  USING ((SELECT public.is_admin_actor()));
CREATE POLICY facility_admin_insert ON public.facility_documents FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.is_admin_actor()));
CREATE POLICY facility_admin_update ON public.facility_documents FOR UPDATE TO authenticated
  USING ((SELECT public.is_admin_actor())) WITH CHECK ((SELECT public.is_admin_actor()));

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('facility-documents', 'facility-documents', false, 15728640,
  ARRAY['application/pdf','image/jpeg','image/png',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document']);
CREATE POLICY facility_files_read ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id='facility-documents' AND (SELECT public.is_admin_actor()));
CREATE POLICY facility_files_insert ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id='facility-documents' AND (SELECT public.is_admin_actor()));
COMMIT;
