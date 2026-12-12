BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

CREATE INDEX IF NOT EXISTS mindup_messages_conversation_latest_idx
  ON public.messages (conversation_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS mindup_conversations_direct_key_lookup_idx
  ON public.conversations (direct_key) WHERE kind = 'direct';

CREATE FUNCTION public.list_mindup_admin_inbox_preview()
RETURNS TABLE (
  parent_id uuid,
  parent_name text,
  parent_avatar_url text,
  conversation_id uuid,
  last_content text,
  last_at timestamptz
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' SET jit = off
AS $$
BEGIN
  IF public.is_admin_actor() IS NOT TRUE THEN
    RAISE EXCEPTION 'Access denied' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  WITH recent AS MATERIALIZED (
    SELECT p.id AS parent_id, COALESCE(p.full_name, p.email, 'Phụ huynh') AS parent_name,
      p.avatar_url, c.id AS conversation_id, latest.id AS message_id, latest.created_at
    FROM public.users p
    JOIN public.conversations c ON c.kind = 'direct'
      AND c.direct_key = LEAST(p.id::text, '00000000-0000-0000-0000-000000000001') || '_' ||
                         GREATEST(p.id::text, '00000000-0000-0000-0000-000000000001')
    JOIN LATERAL (
      SELECT m.id, m.created_at
      FROM public.messages m
      WHERE m.conversation_id = c.id
      ORDER BY m.created_at DESC, m.id DESC
      LIMIT 1
    ) latest ON true
    WHERE p.role::text = 'parent' AND EXISTS (
      SELECT 1 FROM public.parent_students ps
      JOIN public.users student ON student.id = ps.student_id AND student.role::text = 'student'
      WHERE ps.parent_id = p.id AND ps.revoked_at IS NULL
    )
    ORDER BY latest.created_at DESC, p.id
    LIMIT 30
  )
  SELECT r.parent_id, r.parent_name::text, r.avatar_url::text, r.conversation_id,
    m.content::text, r.created_at
  FROM recent r JOIN public.messages m ON m.id = r.message_id
  ORDER BY r.created_at DESC, r.parent_id;
END;
$$;

REVOKE ALL ON FUNCTION public.list_mindup_admin_inbox_preview() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_mindup_admin_inbox_preview() TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
