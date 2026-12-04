BEGIN;
ALTER TABLE public.print_requests ADD COLUMN document_format text
  CHECK (document_format IN ('pdf','doc','docx'));
ALTER TABLE public.print_requests ADD COLUMN document_bytes integer
  CHECK (document_bytes BETWEEN 5 AND 20971520);
ALTER TABLE public.print_requests ADD CONSTRAINT print_document_metadata
  CHECK ((document_format IS NULL) = (document_bytes IS NULL));
GRANT INSERT (document_format,document_bytes) ON public.print_requests TO authenticated;

INSERT INTO storage.buckets (id,name,public,file_size_limit,allowed_mime_types)
VALUES ('mindup-print-transit','mindup-print-transit',false,20971520,
  ARRAY['application/pdf','application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document']);

CREATE POLICY print_transit_upload ON storage.objects FOR INSERT TO authenticated
WITH CHECK (bucket_id = 'mindup-print-transit' AND EXISTS (
  SELECT 1 FROM public.print_requests r WHERE name = r.id::text || '.' || r.document_format
    AND r.requester = auth.uid() AND r.status = 'draft'
));
CREATE POLICY print_transit_download ON storage.objects FOR SELECT TO authenticated
USING (bucket_id = 'mindup-print-transit' AND EXISTS (
  SELECT 1 FROM public.print_requests r WHERE name = r.id::text || '.' || r.document_format
    AND ((r.status = 'printing' AND public.is_admin_actor()) OR
      (r.status = 'draft' AND r.requester = auth.uid() AND public.can_request_print()))
));
CREATE POLICY print_transit_delete ON storage.objects FOR DELETE TO authenticated
USING (bucket_id = 'mindup-print-transit' AND EXISTS (
  SELECT 1 FROM public.print_requests r WHERE name = r.id::text || '.' || r.document_format
    AND ((r.status = 'printing' AND public.is_admin_actor()) OR
      (r.status = 'draft' AND r.requester = auth.uid() AND public.can_request_print()))
));

CREATE FUNCTION public.submit_direct_print(p_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF NOT public.can_request_print() THEN RAISE EXCEPTION 'Access denied'; END IF;
  UPDATE public.print_requests r SET status = 'queued'
  WHERE r.id = p_id AND r.requester = auth.uid() AND r.status = 'draft' AND EXISTS (
    SELECT 1 FROM storage.objects o WHERE o.bucket_id = 'mindup-print-transit'
      AND o.name = r.id::text || '.' || r.document_format
      AND (o.metadata->>'size')::bigint = r.document_bytes
  );
  IF NOT FOUND THEN RAISE EXCEPTION 'File missing or job already submitted'; END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.submit_direct_print(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.submit_direct_print(uuid) TO authenticated;
COMMIT;
