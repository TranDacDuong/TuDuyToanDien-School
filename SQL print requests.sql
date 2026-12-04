BEGIN;

CREATE TABLE public.print_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  requester uuid NOT NULL DEFAULT auth.uid(),
  filename text NOT NULL CHECK (length(filename) BETWEEN 1 AND 255),
  copies integer NOT NULL CHECK (copies BETWEEN 1 AND 100),
  pages text NOT NULL CHECK (length(pages) <= 150 AND (pages = '' OR pages ~ '^[0-9, -]+$')),
  duplex boolean NOT NULL DEFAULT false,
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 500),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','pending','approved','submitted','cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  approved_by uuid
);
ALTER TABLE public.print_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.print_requests FROM anon, authenticated;
GRANT SELECT ON public.print_requests TO authenticated;
GRANT INSERT (filename,copies,pages,duplex,note) ON public.print_requests TO authenticated;

CREATE FUNCTION public.can_request_print()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (SELECT 1 FROM public.users WHERE id = auth.uid() AND role::text IN ('admin','teacher'));
$$;
REVOKE ALL ON FUNCTION public.can_request_print() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.can_request_print() TO authenticated;

CREATE POLICY print_requests_read ON public.print_requests FOR SELECT TO authenticated
USING (public.is_admin_actor() OR (requester = auth.uid() AND public.can_request_print()));
CREATE POLICY print_requests_create ON public.print_requests FOR INSERT TO authenticated
WITH CHECK (requester = auth.uid() AND public.can_request_print());

INSERT INTO storage.buckets (id,name,public,file_size_limit,allowed_mime_types)
VALUES ('mindup-print-pdfs','mindup-print-pdfs',false,20971520,ARRAY['application/pdf']);

CREATE POLICY print_pdf_upload ON storage.objects FOR INSERT TO authenticated
WITH CHECK (bucket_id = 'mindup-print-pdfs' AND EXISTS (
  SELECT 1 FROM public.print_requests r
  WHERE name = r.id::text || '.pdf' AND r.requester = auth.uid() AND r.status = 'draft'
));
CREATE POLICY print_pdf_read ON storage.objects FOR SELECT TO authenticated
USING (bucket_id = 'mindup-print-pdfs' AND EXISTS (
  SELECT 1 FROM public.print_requests r
  WHERE name = r.id::text || '.pdf' AND r.status <> 'cancelled'
));

CREATE FUNCTION public.advance_print_request(p_id uuid, p_action text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  job public.print_requests%ROWTYPE;
  actor uuid := auth.uid();
  admin boolean := public.is_admin_actor();
BEGIN
  IF actor IS NULL OR NOT public.can_request_print() THEN RAISE EXCEPTION 'Access denied'; END IF;
  SELECT * INTO job FROM public.print_requests WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR (job.requester <> actor AND NOT admin) THEN RAISE EXCEPTION 'Access denied'; END IF;
  IF p_action = 'send' AND job.status = 'draft' AND job.requester = actor AND EXISTS (
    SELECT 1 FROM storage.objects WHERE bucket_id = 'mindup-print-pdfs' AND name = p_id::text || '.pdf'
  ) THEN
    UPDATE public.print_requests SET status = 'pending' WHERE id = p_id;
  ELSIF p_action = 'approve' AND job.status = 'pending' AND admin THEN
    UPDATE public.print_requests SET status = 'approved', approved_by = actor WHERE id = p_id;
  ELSIF p_action = 'submitted' AND job.status = 'approved' AND admin AND job.approved_by = actor THEN
    UPDATE public.print_requests SET status = 'submitted' WHERE id = p_id;
  ELSIF p_action = 'cancel' AND (job.status IN ('draft','pending') OR
      (job.status = 'approved' AND admin AND job.approved_by = actor)) THEN
    UPDATE public.print_requests SET status = 'cancelled' WHERE id = p_id;
  ELSE
    RAISE EXCEPTION 'Invalid print request transition';
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.advance_print_request(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.advance_print_request(uuid,text) TO authenticated;
COMMIT;
