-- Applies to organisation: Ajimos only (these tables hold Dialuno calls, which only Ajimos has).
-- 1. Records which calls came from a bulk call, and counts them per caller in the Dialuno report.
-- 2. Keeps the Dialuno console sign-in for the server, so a bulk call learns at once whether the contact answered.
ALTER TABLE public.dialixa_calls ADD COLUMN IF NOT EXISTS is_bulk boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS public.dialuno_console_session (
  id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  cookie text NOT NULL,
  ssid text NOT NULL,
  saved_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.dialuno_console_session ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.dialuno_console_session FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.dialuno_console_session TO service_role;

CREATE OR REPLACE FUNCTION public.dialixa_call_report(_from date, _to date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_org uuid := public.dialixa_reports_org(); v_start timestamptz; v_end timestamptz;
BEGIN
  IF auth.uid() IS NULL OR v_org IS NULL OR public.get_user_org_id(auth.uid()) IS DISTINCT FROM v_org
     OR NOT public.phone_app_is_privileged(v_org) THEN
    RETURN jsonb_build_object('enabled', false);
  END IF;
  v_start := _from::timestamp AT TIME ZONE 'Asia/Kolkata';
  v_end := (_to + 1)::timestamp AT TIME ZONE 'Asia/Kolkata';
  RETURN jsonb_build_object(
    'enabled', true,
    'last_ok_at', (SELECT last_ok_at FROM dialixa_sync_state WHERE org_id = v_org),
    'callers', COALESCE((SELECT jsonb_agg(x ORDER BY x.name) FROM (
      SELECT d.user_id, COALESCE(max(trim(concat_ws(' ', p.first_name, p.last_name))), 'Not a CRM user') AS name,
        count(*) AS calls, count(*) FILTER (WHERE d.direction = 'outbound') AS outbound,
        count(*) FILTER (WHERE d.direction = 'inbound') AS inbound, count(*) FILTER (WHERE d.talk_secs > 0) AS connected,
        count(*) FILTER (WHERE d.talk_secs >= 60) AS clean, sum(d.talk_secs) AS talk_secs,
        count(*) FILTER (WHERE m.is_bulk) AS bulk
      FROM dialixa_portal_calls d LEFT JOIN profiles p ON p.id = d.user_id
        LEFT JOIN dialixa_calls m ON m.provider_call_id = d.portal_id
      WHERE d.org_id = v_org AND d.started_at >= v_start AND d.started_at < v_end GROUP BY d.user_id) x), '[]'::jsonb),
    'total', (SELECT count(*) FROM dialixa_portal_calls WHERE org_id = v_org AND started_at >= v_start AND started_at < v_end),
    'calls', COALESCE((SELECT jsonb_agg(x ORDER BY x.started_at DESC) FROM (
      SELECT d.portal_id AS id, d.user_id, COALESCE(NULLIF(trim(concat_ws(' ', p.first_name, p.last_name)), ''), 'Not a CRM user') AS caller,
        d.contact_id, COALESCE(NULLIF(trim(concat_ws(' ', c.first_name, c.last_name)), ''), 'Not in the CRM') AS player,
        d.direction, d.status, d.started_at, d.talk_secs, d.disconnected_by, d.hangup_cause, (d.recording_key IS NOT NULL) AS has_recording, cd.name AS outcome
      FROM dialixa_portal_calls d
      LEFT JOIN profiles p ON p.id = d.user_id LEFT JOIN contacts c ON c.id = d.contact_id
      LEFT JOIN call_logs l ON l.id = d.call_log_id LEFT JOIN call_dispositions cd ON cd.id = l.disposition_id
      WHERE d.org_id = v_org AND d.started_at >= v_start AND d.started_at < v_end
      ORDER BY d.started_at DESC LIMIT 500) x), '[]'::jsonb));
END;
$function$;
