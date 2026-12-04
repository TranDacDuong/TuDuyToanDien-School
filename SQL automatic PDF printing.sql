BEGIN;
ALTER TABLE public.print_requests DROP CONSTRAINT print_requests_status_check;
ALTER TABLE public.print_requests ADD CONSTRAINT print_requests_status_check
  CHECK (status IN ('draft','pending','approved','queued','printing','submitted','review','cancelled'));
ALTER TABLE public.print_requests ADD COLUMN print_detail text;

CREATE FUNCTION public.manage_automatic_print(p_action text, p_id uuid DEFAULT NULL, p_detail text DEFAULT NULL)
RETURNS SETOF public.print_requests LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF NOT public.is_admin_actor() THEN RAISE EXCEPTION 'Access denied'; END IF;
  CASE p_action
    WHEN 'approve' THEN
      RETURN QUERY UPDATE public.print_requests SET status = 'queued', approved_by = auth.uid()
        WHERE id = p_id AND status = 'pending' RETURNING *;
    WHEN 'cancel' THEN
      RETURN QUERY UPDATE public.print_requests SET status = 'cancelled'
        WHERE id = p_id AND status = 'queued' RETURNING *;
    WHEN 'claim' THEN
      RETURN QUERY UPDATE public.print_requests SET status = 'printing'
        WHERE id = (SELECT id FROM public.print_requests WHERE status = 'queued'
          ORDER BY created_at, id LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *;
    WHEN 'submitted', 'review' THEN
      RETURN QUERY UPDATE public.print_requests SET status = p_action, print_detail = left(p_detail, 240)
        WHERE id = p_id AND status = 'printing' RETURNING *;
    ELSE RAISE EXCEPTION 'Invalid print action';
  END CASE;
END;
$$;
REVOKE ALL ON FUNCTION public.manage_automatic_print(text,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.manage_automatic_print(text,uuid,text) TO authenticated;
COMMIT;
