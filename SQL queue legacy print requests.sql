BEGIN;
CREATE FUNCTION public.queue_legacy_print_request(p_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF NOT public.is_admin_actor() THEN RAISE EXCEPTION 'Access denied'; END IF;
  UPDATE public.print_requests SET status = 'queued'
  WHERE id = p_id AND status = 'approved' AND approved_by = auth.uid();
  IF NOT FOUND THEN RAISE EXCEPTION 'Yêu cầu đã đổi trạng thái hoặc do quản trị viên khác duyệt.'; END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.queue_legacy_print_request(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.queue_legacy_print_request(uuid) TO authenticated;
COMMIT;
