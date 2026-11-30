-- Applies to organisation: Ajimos (ajimos) only. Every other organisation is unchanged.
-- Calling moves from Dialixa to Dialuno (click-to-call, the caller answers in the softphone inside the CRM).
-- The tables and settings keep their dialixa_* names; only the provider and the words people see change.
--   * dialixa_extensions.extension = the caller's Dialuno agent (employee) id; sip_username / password = the
--     caller's Dialuno WebRTC login.
--   * dialixa_calls.provider_call_id = Dialuno's callid, so the call report Dialuno pushes joins the call.
--   * Call reports arrive by Dialuno's push webhook (dialuno-webhook) instead of reading the Dialixa portal.
--   * Calling and reports are left OFF here; they are switched on once the Dialuno account is active.

ALTER TABLE public.dialixa_calls ADD COLUMN IF NOT EXISTS provider_call_id text;
CREATE UNIQUE INDEX IF NOT EXISTS idx_dialixa_calls_provider_call ON public.dialixa_calls (provider_call_id) WHERE provider_call_id IS NOT NULL;

-- The Dialixa contract was reversed (owner, 30 Nov 2026): its data goes. On 30 Nov no saved outcome was tied to a
-- Dialixa call (all 26 CRM call rows it created had no outcome), so only Dialixa's own rows are removed; an outcome
-- row, should one exist by then, is kept and only loses its Dialixa marker.
DO $remove_dialixa$
DECLARE v_org uuid := (SELECT id FROM public.organizations WHERE slug = 'ajimos');
BEGIN
  IF v_org IS NULL THEN RETURN; END IF;
  CREATE TEMP TABLE _dialixa_logs ON COMMIT DROP AS
    SELECT id, activity_id FROM public.call_logs
     WHERE org_id = v_org AND phone_app_key LIKE 'dialixa-%' AND disposition_id IS NULL;
  DELETE FROM public.dialixa_portal_calls WHERE org_id = v_org;
  DELETE FROM public.dialixa_calls WHERE org_id = v_org;
  DELETE FROM public.call_logs WHERE id IN (SELECT id FROM _dialixa_logs);
  DELETE FROM public.contact_activities WHERE id IN (SELECT activity_id FROM _dialixa_logs WHERE activity_id IS NOT NULL);
  UPDATE public.call_logs SET phone_app_key = NULL
   WHERE org_id = v_org AND phone_app_key LIKE 'dialixa-%';
  -- Dialixa logins no longer work; Dialuno logins are entered at Users > Dialuno callers.
  DELETE FROM public.dialixa_extensions WHERE org_id = v_org;
  DELETE FROM public.dialixa_sync_state WHERE org_id = v_org;
END
$remove_dialixa$;

-- Reading the Dialixa portal is gone.
DROP FUNCTION IF EXISTS public.dialixa_sync_from();
DROP FUNCTION IF EXISTS public.dialixa_sync_result(text);

UPDATE public.organizations
   SET settings = jsonb_set(COALESCE(settings, '{}'::jsonb), '{dialixa}',
         jsonb_build_object('enabled', false, 'reports', false, 'provider', 'dialuno',
           'softphone', jsonb_build_object('ws_url', 'wss://ast-rtc106bh.ajx.me:8089/ws', 'domain', 'ast-rtc106bh.ajx.me',
             'ice_servers', '[{"urls": "stun:stun.l.google.com:19302"}]'::jsonb))
         || CASE WHEN settings->'dialixa' ? 'next_call_gap_sec'
                 THEN jsonb_build_object('next_call_gap_sec', settings->'dialixa'->'next_call_gap_sec') ELSE '{}'::jsonb END, true)
 WHERE slug = 'ajimos';

CREATE OR REPLACE FUNCTION public.dialixa_admin_org()
 RETURNS uuid
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_org uuid;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  SELECT o.id INTO v_org FROM organizations o
   WHERE o.id = public.get_user_org_id(auth.uid()) AND o.slug = 'ajimos'
     AND EXISTS (SELECT 1 FROM user_roles r WHERE r.user_id = auth.uid() AND r.org_id = o.id
                 AND r.is_active = true AND r.role IN ('admin', 'super_admin'));
  IF v_org IS NULL THEN RAISE EXCEPTION 'Only admins can manage Dialuno callers'; END IF;
  RETURN v_org;
END;
$function$;

CREATE OR REPLACE FUNCTION public.dialixa_begin_call(_contact_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_org uuid := public.dialixa_org(); v_contact record; v_id uuid;
BEGIN
  PERFORM 1 FROM dialixa_extensions WHERE user_id = auth.uid() AND org_id = v_org FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'You are not set up for Dialuno calling yet. Ask your administrator.'; END IF;
  SELECT id, org_id, assigned_to INTO v_contact FROM contacts WHERE id = _contact_id;
  IF NOT FOUND OR v_contact.org_id <> v_org THEN RAISE EXCEPTION 'Contact not found'; END IF;
  IF NOT public.phone_app_is_privileged(v_org) AND v_contact.assigned_to IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'You can only call contacts assigned to you';
  END IF;
  IF EXISTS (SELECT 1 FROM dialixa_calls WHERE user_id = auth.uid() AND direction = 'outbound'
             AND status <> 'failed' AND created_at > now() - interval '4 seconds') THEN
    RAISE EXCEPTION 'A call is already being started';
  END IF;
  INSERT INTO dialixa_calls (org_id, user_id, contact_id) VALUES (v_org, auth.uid(), _contact_id) RETURNING id INTO v_id;
  RETURN v_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.dialixa_call_target(_call_id uuid, _user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE c record; e record; v_digits text; v_name text;
BEGIN
  SELECT * INTO c FROM dialixa_calls WHERE id = _call_id AND user_id = _user_id
     AND status = 'requested' AND created_at > now() - interval '1 minute' FOR UPDATE;
  IF c.id IS NULL THEN RETURN NULL; END IF;
  SELECT extension INTO e FROM dialixa_extensions WHERE user_id = _user_id AND org_id = c.org_id;
  IF e.extension IS NULL THEN RETURN NULL; END IF;
  IF public.pii_protected(c.org_id) THEN
    v_digits := public.pii_contact_phone(c.contact_id);
    INSERT INTO pii_access_log (org_id, user_id, table_name, column_name, contact_id, purpose, accessed_at)
    VALUES (c.org_id, _user_id, 'contacts', 'phone', c.contact_id, 'dialixa_call', now());
  ELSE
    SELECT phone INTO v_digits FROM contacts WHERE id = c.contact_id;
  END IF;
  SELECT trim(concat_ws(' ', first_name, last_name)) INTO v_name FROM contacts WHERE id = c.contact_id;
  IF v_digits LIKE '%•%' THEN v_digits := NULL; END IF;
  IF COALESCE(v_digits, '') = '' AND public.pii_protected(c.org_id) THEN
    SELECT public.decrypt_pii(p.phone_encrypted) INTO v_digits FROM contact_phones p
     WHERE p.contact_id = c.contact_id AND p.phone_encrypted IS NOT NULL
     ORDER BY COALESCE(p.is_primary, false) DESC, p.created_at LIMIT 1;
    IF v_digits LIKE '%•%' THEN v_digits := NULL; END IF;
  END IF;
  v_digits := regexp_replace(COALESCE(v_digits, ''), '\D', '', 'g');
  -- Indian numbers go as 10 digits, as Dialuno expects; others with their country code.
  IF length(v_digits) = 12 AND v_digits LIKE '91%' THEN v_digits := right(v_digits, 10); END IF;
  IF length(v_digits) = 11 AND v_digits LIKE '0%' THEN v_digits := right(v_digits, 10); END IF;
  RETURN jsonb_build_object('extension', e.extension, 'name', v_name,
    'number', CASE WHEN length(v_digits) BETWEEN 10 AND 15 THEN v_digits END);
END;
$function$;

CREATE OR REPLACE FUNCTION public.dialixa_ingest_calls(_calls jsonb, _users jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_org uuid := public.dialixa_reports_org();
  c jsonb; u jsonb; v_id text; v_user uuid; v_contact uuid; v_in boolean; v_start timestamptz; v_dur int; v_talk int;
  v_status text; v_end timestamptz; v_key text; v_row record; v_click record; v_log uuid; v_act uuid; v_masked text; v_desc text;
  n_new int := 0; n_seen int := 0; n_nomatch int := 0; n_skipped int := 0;
BEGIN
  IF v_org IS NULL THEN RETURN jsonb_build_object('off', true); END IF;
  FOR c IN SELECT * FROM jsonb_array_elements(_calls) LOOP
    v_id := NULLIF(c->>'id', ''); v_start := NULLIF(c->>'startedAt', '')::timestamptz;
    IF v_id IS NULL OR v_start IS NULL OR c->>'status' = 'in-progress' THEN n_skipped := n_skipped + 1; CONTINUE; END IF;
    v_in := c->>'direction' = 'inbound';
    v_talk := LEAST(GREATEST(COALESCE(floor((c->>'talkTimeSec')::numeric), 0), 0), 4 * 3600)::int;
    v_dur := GREATEST(LEAST(GREATEST(COALESCE(floor((c->>'durationSec')::numeric), 0), 0), 4 * 3600)::int, v_talk);
    v_end := v_start + make_interval(secs => v_dur);
    v_status := CASE WHEN v_talk > 0 THEN 'completed' WHEN v_in THEN 'missed' WHEN c->>'status' = 'failed' THEN 'failed' ELSE 'no-answer' END;

    -- The caller: the portal user's email is the CRM email; the extension is the second way.
    v_user := NULL;
    SELECT x INTO u FROM jsonb_array_elements(_users) x WHERE x->>'id' = c->>'userId' LIMIT 1;
    IF u IS NOT NULL THEN
      SELECT p.id INTO v_user FROM profiles p JOIN auth.users a ON a.id = p.id
       WHERE p.org_id = v_org AND lower(a.email) = lower(u->>'email') LIMIT 1;
      IF v_user IS NULL THEN
        SELECT e.user_id INTO v_user FROM dialixa_extensions e WHERE e.org_id = v_org AND e.extension = u->>'sipExtension';
      END IF;
    END IF;

    -- The player: the other side's number, whichever field the portal puts it in.
    v_contact := public.dialixa_find_contact(v_org, v_user, CASE WHEN v_in THEN c->>'from' ELSE c->>'to' END);
    IF v_contact IS NULL THEN
      v_contact := public.dialixa_find_contact(v_org, v_user, CASE WHEN v_in THEN c->>'to' ELSE c->>'from' END);
    END IF;

    INSERT INTO dialixa_portal_calls AS d (portal_id, org_id, user_id, contact_id, direction, status, started_at, duration_secs,
      talk_secs, disconnected_by, hangup_cause, recording_url)
    VALUES (v_id, v_org, v_user, v_contact, CASE WHEN v_in THEN 'inbound' ELSE 'outbound' END, v_status, v_start, v_dur, v_talk,
      left(c->>'disconnectedBy', 40), left(COALESCE(c->>'hangupCauseText', c->>'hangupCause'), 120), left(c->>'recordingUrl', 1000))
    ON CONFLICT (portal_id) DO UPDATE SET user_id = COALESCE(d.user_id, EXCLUDED.user_id), contact_id = COALESCE(d.contact_id, EXCLUDED.contact_id),
      status = EXCLUDED.status, duration_secs = EXCLUDED.duration_secs, talk_secs = EXCLUDED.talk_secs,
      disconnected_by = EXCLUDED.disconnected_by, hangup_cause = EXCLUDED.hangup_cause, recording_url = EXCLUDED.recording_url, updated_at = now()
    RETURNING * INTO v_row;

    IF v_row.user_id IS NULL OR v_row.contact_id IS NULL THEN n_nomatch := n_nomatch + 1; CONTINUE; END IF;
    IF v_row.counted_at IS NOT NULL THEN
      n_seen := n_seen + 1;
      IF v_row.call_log_id IS NOT NULL THEN
        UPDATE call_logs SET call_duration = v_talk, conversation_duration = v_talk, status = v_status,
               answered_at = CASE WHEN v_talk > 0 THEN COALESCE(answered_at, v_end - make_interval(secs => v_talk)) END, ended_at = v_end
         WHERE id = v_row.call_log_id AND (call_duration IS DISTINCT FROM v_talk OR status IS DISTINCT FROM v_status);
      END IF;
      CONTINUE;
    END IF;

    v_key := 'dialuno-' || v_id; v_log := NULL; v_act := NULL;
    IF NOT (v_in AND v_talk = 0) THEN
      -- The outcome saved from the softphone panel for this very call.
      SELECT l.id, l.activity_id INTO v_click FROM dialixa_calls k JOIN call_logs l ON l.id = k.call_log_id
       WHERE k.org_id = v_org AND k.user_id = v_row.user_id AND k.contact_id = v_row.contact_id
         AND k.direction = CASE WHEN v_in THEN 'inbound' ELSE 'outbound' END AND l.phone_app_key IS NULL
         AND k.created_at BETWEEN v_start - interval '3 minutes' AND v_start + interval '3 minutes'
       ORDER BY abs(extract(epoch FROM k.created_at - v_start)) LIMIT 1;
      IF v_click.id IS NULL THEN
        -- Or an outcome picked by hand for this player around the call.
        SELECT l.id, l.activity_id INTO v_click FROM call_logs l
         WHERE l.org_id = v_org AND l.agent_id = v_row.user_id AND l.contact_id = v_row.contact_id AND l.dialled_by_hand
           AND l.phone_app_key IS NULL AND COALESCE(l.call_duration, 0) = 0 AND l.disposition_id IS NOT NULL
           AND l.created_at BETWEEN v_start - interval '2 minutes' AND v_end + interval '30 minutes'
         ORDER BY l.created_at LIMIT 1;
      END IF;
      v_log := v_click.id; v_act := v_click.activity_id;
    END IF;

    IF v_log IS NOT NULL THEN
      UPDATE call_logs SET phone_app_key = v_key, call_duration = v_talk, conversation_duration = v_talk, started_at = v_start,
        answered_at = CASE WHEN v_talk > 0 THEN v_end - make_interval(secs => v_talk) END, ended_at = v_end, status = v_status,
        call_type = v_row.direction, direction = v_row.direction
      WHERE id = v_log;
      IF v_act IS NOT NULL THEN UPDATE contact_activities SET call_duration = v_talk WHERE id = v_act; END IF;
    ELSE
      v_desc := CASE WHEN v_talk > 0 THEN format('Dialuno call, %s:%s', v_talk / 60, lpad((v_talk % 60)::text, 2, '0'))
                     WHEN v_in THEN 'Missed Dialuno call from the player' ELSE 'Dialuno call, not answered' END;
      SELECT phone INTO v_masked FROM contacts WHERE id = v_row.contact_id;
      INSERT INTO contact_activities (contact_id, org_id, activity_type, subject, description, created_by, completed_at, call_duration,
        morning_reminder_sent, pre_action_reminder_sent)
      VALUES (v_row.contact_id, v_org, 'call', CASE WHEN v_in THEN 'Incoming Dialuno call' ELSE 'Dialuno call' END, v_desc,
        v_row.user_id, v_end, v_talk, false, false) RETURNING id INTO v_act;
      INSERT INTO call_logs (org_id, contact_id, agent_id, caller_type, call_type, direction, status, exotel_call_sid, from_number, to_number,
        call_duration, conversation_duration, started_at, answered_at, ended_at, activity_id, dialled_by_hand, phone_app_key)
      VALUES (v_org, v_row.contact_id, v_row.user_id, 'human', v_row.direction, v_row.direction, v_status, v_key, '', COALESCE(v_masked, ''),
        v_talk, v_talk, v_start, CASE WHEN v_talk > 0 THEN v_end - make_interval(secs => v_talk) END, v_end, v_act, true, v_key)
      RETURNING id INTO v_log;
    END IF;
    UPDATE dialixa_portal_calls SET call_log_id = v_log, counted_at = now() WHERE portal_id = v_id;
    n_new := n_new + 1;
  END LOOP;
  RETURN jsonb_build_object('new', n_new, 'seen', n_seen, 'no_match', n_nomatch, 'skipped', n_skipped);
END;
$function$;

CREATE OR REPLACE FUNCTION public.dialixa_org()
 RETURNS uuid
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_org uuid;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  SELECT id INTO v_org FROM organizations
   WHERE id = public.get_user_org_id(auth.uid()) AND slug = 'ajimos'
     AND COALESCE((settings->'dialixa'->>'enabled')::boolean, false);
  IF v_org IS NULL THEN RAISE EXCEPTION 'Dialuno calling is not switched on for your organisation'; END IF;
  RETURN v_org;
END;
$function$;

CREATE OR REPLACE FUNCTION public.dialixa_save_outcome(_call_id uuid, _disposition_id uuid, _sub_disposition_id uuid DEFAULT NULL::uuid, _notes text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE c record; v_log uuid;
BEGIN
  PERFORM public.dialixa_org();
  SELECT * INTO c FROM dialixa_calls WHERE id = _call_id AND user_id = auth.uid() FOR UPDATE;
  IF c.id IS NULL OR c.contact_id IS NULL OR c.status = 'failed' THEN RAISE EXCEPTION 'Call not found'; END IF;
  IF c.call_log_id IS NOT NULL THEN RETURN c.call_log_id; END IF;
  v_log := public.save_manual_call_outcome(c.contact_id, _disposition_id, _sub_disposition_id,
    COALESCE(NULLIF(_notes, ''), CASE WHEN c.direction = 'inbound' THEN 'Incoming Dialuno call' ELSE 'Dialuno call' END), NULL, NULL);
  UPDATE dialixa_calls SET call_log_id = v_log WHERE id = c.id;
  RETURN v_log;
END;
$function$;


-- Recordings: Dialuno's file is copied into its own R2 bucket (ajimos-call-recordings, owner: keep it separate)
-- by dialuno-webhook and played through dialuno-recording; only the object key is kept here.
ALTER TABLE public.dialixa_portal_calls ADD COLUMN IF NOT EXISTS recording_key text;

-- The report says whether a recording can be played instead of giving Dialixa's address.
CREATE OR REPLACE FUNCTION public.dialixa_call_report(_from date, _to date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public'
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
        count(*) FILTER (WHERE d.talk_secs >= 60) AS clean, sum(d.talk_secs) AS talk_secs
      FROM dialixa_portal_calls d LEFT JOIN profiles p ON p.id = d.user_id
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
