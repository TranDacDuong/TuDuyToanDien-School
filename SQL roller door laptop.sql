BEGIN;

CREATE TABLE public.roller_door_bridge (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  token_hash bytea NOT NULL,
  last_seen timestamptz,
  device_online boolean,
  control_enabled boolean NOT NULL DEFAULT false
);

CREATE TABLE public.roller_door_commands (
  id uuid PRIMARY KEY,
  requested_by uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('open', 'stop', 'close')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'claimed', 'accepted', 'rejected', 'unknown', 'expired', 'cancelled')),
  claimed_at timestamptz
);
CREATE INDEX ON public.roller_door_commands (created_at DESC);
ALTER TABLE public.roller_door_bridge ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.roller_door_commands ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.roller_door_bridge, public.roller_door_commands FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.roller_door_admin(p_action text DEFAULT NULL, p_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  bridge public.roller_door_bridge;
  online boolean;
BEGIN
  IF public.is_admin_actor() IS NOT TRUE THEN RAISE EXCEPTION 'Access denied'; END IF;
  SELECT * INTO bridge FROM public.roller_door_bridge WHERE singleton FOR UPDATE;
  online := COALESCE(bridge.last_seen > clock_timestamp() - interval '15 seconds', false);

  IF p_action IS NOT NULL THEN
    IF p_action NOT IN ('open', 'stop', 'close') OR p_id IS NULL THEN
      RAISE EXCEPTION 'Invalid door command';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.roller_door_commands WHERE id = p_id) THEN
      IF NOT online OR NOT bridge.control_enabled OR (p_action <> 'stop' AND bridge.device_online IS NOT TRUE) THEN
        RAISE EXCEPTION 'Door bridge unavailable';
      END IF;
      IF p_action = 'stop' THEN
        UPDATE public.roller_door_commands SET status = 'cancelled' WHERE status = 'queued';
      ELSIF EXISTS (
        SELECT 1 FROM public.roller_door_commands
        WHERE (status = 'queued' AND created_at > clock_timestamp() - interval '8 seconds')
           OR (status = 'claimed' AND claimed_at > clock_timestamp() - interval '20 seconds')
      ) THEN
        RAISE EXCEPTION 'Another door command is in progress';
      END IF;
      INSERT INTO public.roller_door_commands(id, requested_by, action) VALUES (p_id, auth.uid(), p_action);
    END IF;
  END IF;

  RETURN jsonb_build_object('bridge_online', online, 'device_online', CASE WHEN online THEN bridge.device_online END,
    'control_enabled', online AND bridge.control_enabled,
    'history', (SELECT COALESCE(jsonb_agg(to_jsonb(recent) ORDER BY created_at DESC), '[]'::jsonb)
      FROM (SELECT id, requested_by, action, created_at, CASE
        WHEN status = 'queued' AND created_at <= clock_timestamp() - interval '8 seconds' THEN 'expired'
        WHEN status = 'claimed' AND claimed_at <= clock_timestamp() - interval '20 seconds' THEN 'unknown'
        ELSE status END AS status
      FROM public.roller_door_commands ORDER BY created_at DESC LIMIT 12) recent));
END;
$$;

CREATE FUNCTION public.roller_door_worker(p_token text, p_device_online boolean DEFAULT NULL,
  p_id uuid DEFAULT NULL, p_result text DEFAULT NULL, p_control_enabled boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE job public.roller_door_commands;
BEGIN
  PERFORM 1 FROM public.roller_door_bridge WHERE singleton AND length(p_token) = 64
    AND token_hash = sha256(convert_to(p_token, 'UTF8')) FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Access denied'; END IF;

  IF p_id IS NOT NULL THEN
    IF p_result IS NULL OR p_result NOT IN ('accepted', 'rejected', 'unknown', 'expired') THEN
      RAISE EXCEPTION 'Invalid door result';
    END IF;
    UPDATE public.roller_door_commands SET status = p_result WHERE id = p_id AND status = 'claimed';
    RETURN NULL;
  END IF;

  UPDATE public.roller_door_bridge SET last_seen = clock_timestamp(), device_online = p_device_online,
    control_enabled = p_control_enabled WHERE singleton;
  UPDATE public.roller_door_commands SET status = 'expired'
    WHERE status = 'queued' AND created_at <= clock_timestamp() - interval '8 seconds';
  UPDATE public.roller_door_commands SET status = 'unknown'
    WHERE status = 'claimed' AND claimed_at <= clock_timestamp() - interval '20 seconds';
  IF NOT p_control_enabled OR EXISTS (SELECT 1 FROM public.roller_door_commands WHERE status = 'claimed') THEN RETURN NULL; END IF;

  UPDATE public.roller_door_commands SET status = 'claimed', claimed_at = clock_timestamp()
    WHERE id = (SELECT id FROM public.roller_door_commands WHERE status = 'queued'
      AND (action = 'stop' OR p_device_online IS TRUE) ORDER BY (action = 'stop') DESC, created_at LIMIT 1)
    RETURNING * INTO job;
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('id', job.id, 'action', job.action,
    'remaining_ms', floor(extract(epoch FROM (job.created_at + interval '8 seconds' - clock_timestamp())) * 1000));
END;
$$;

REVOKE EXECUTE ON FUNCTION public.roller_door_admin(text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.roller_door_worker(text, boolean, uuid, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.roller_door_admin(text, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.roller_door_worker(text, boolean, uuid, text, boolean) TO anon;
COMMIT;
