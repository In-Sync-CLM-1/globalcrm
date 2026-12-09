-- Owner, 9 Dec 2026: "Please call it contact and not player." then "Change it everywhere".
-- Wording only: the texts the system writes and shows say "contact" instead of "player".
-- Notes typed by people are left as they wrote them.

-- 1. Missed-call notes written by the phone app and Dialuno (unchanged otherwise).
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
                     WHEN v_in THEN 'Missed Dialuno call from the contact' ELSE 'Dialuno call, not answered' END;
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
$function$
;

CREATE OR REPLACE FUNCTION public.phone_app_save_calls(_device_key text, _calls jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_org uuid := public.phone_app_org();
  v_priv boolean := public.phone_app_is_privileged(v_org);
  d public.phone_devices := public.phone_app_device(v_org, _device_key);
  v_me uuid := auth.uid();
  c jsonb;
  v_key text; v_dir text; v_start timestamptz; v_dur int; v_req uuid;
  v_contact uuid; v_phone text; v_status text; v_inbound boolean;
  v_existing uuid; v_outcome record; v_log uuid; v_act uuid; v_desc text;
  n_saved int := 0; n_merged int := 0; n_dup int := 0; n_ignored int := 0;
BEGIN
  IF jsonb_typeof(_calls) <> 'array' THEN RAISE EXCEPTION 'Calls must be a list'; END IF;
  IF jsonb_array_length(_calls) > 200 THEN RAISE EXCEPTION 'Send at most 200 calls at a time'; END IF;

  FOR c IN SELECT * FROM jsonb_array_elements(_calls) LOOP
    v_key := left(c->>'key', 80);
    v_dir := c->>'direction';
    v_start := (c->>'started_at')::timestamptz;
    v_dur := LEAST(GREATEST(COALESCE((c->>'duration')::int, 0), 0), 4 * 3600);
    v_req := NULLIF(c->>'request_id', '')::uuid;

    IF v_key IS NULL OR v_start IS NULL OR v_dir NOT IN ('outgoing', 'incoming', 'missed', 'rejected')
       OR v_start < d.counting_from OR v_start > now() + interval '5 minutes' THEN
      n_ignored := n_ignored + 1; CONTINUE;
    END IF;

    IF EXISTS (SELECT 1 FROM call_logs WHERE agent_id = v_me AND phone_app_key = v_key) THEN
      n_dup := n_dup + 1; CONTINUE;
    END IF;

    v_contact := public.phone_app_match_contact(v_org, v_priv, c->>'number');
    IF v_contact IS NULL THEN n_ignored := n_ignored + 1; CONTINUE; END IF;
    SELECT phone INTO v_phone FROM contacts WHERE id = v_contact;

    v_inbound := v_dir <> 'outgoing';
    v_status := CASE WHEN v_dur > 0 THEN 'completed'
                     WHEN v_dir = 'missed' THEN 'missed'
                     WHEN v_dir = 'rejected' THEN 'rejected'
                     ELSE 'no-answer' END;
    v_desc := CASE WHEN v_dur > 0 THEN format('Phone call, %s:%s', v_dur / 60, lpad((v_dur % 60)::text, 2, '0'))
                   WHEN v_inbound THEN 'Missed call from the contact'
                   ELSE 'Phone call, not answered' END;

    -- An outcome picked by hand for this player shortly before the phone reported the call
    -- (no call behind it yet) becomes this call, so the call is counted once.
    v_outcome := NULL;
    SELECT l.id, l.activity_id INTO v_outcome FROM call_logs l
     WHERE NOT (v_inbound AND v_dur = 0) AND l.org_id = v_org AND l.agent_id = v_me AND l.contact_id = v_contact
       AND l.dialled_by_hand AND l.phone_app_key IS NULL AND COALESCE(l.call_duration, 0) = 0
       AND l.disposition_id IS NOT NULL
       AND l.created_at BETWEEN v_start - interval '2 minutes' AND v_start + make_interval(secs => v_dur) + interval '30 minutes'
     ORDER BY l.created_at LIMIT 1;

    IF v_outcome.id IS NOT NULL THEN
      UPDATE call_logs SET
        phone_app_key = v_key, phone_device_id = d.id, call_duration = v_dur, conversation_duration = v_dur,
        started_at = v_start, answered_at = CASE WHEN v_dur > 0 THEN v_start END,
        ended_at = v_start + make_interval(secs => v_dur), status = v_status,
        call_type = CASE WHEN v_inbound THEN 'inbound' ELSE 'outbound' END,
        direction = CASE WHEN v_inbound THEN 'inbound' ELSE 'outbound' END
      WHERE id = v_outcome.id;
      IF v_outcome.activity_id IS NOT NULL THEN
        UPDATE contact_activities SET call_duration = v_dur WHERE id = v_outcome.activity_id;
      END IF;
      v_log := v_outcome.id;
      n_merged := n_merged + 1;
    ELSE
      INSERT INTO contact_activities (
        contact_id, org_id, activity_type, subject, description, created_by, completed_at, call_duration,
        morning_reminder_sent, pre_action_reminder_sent
      ) VALUES (
        v_contact, v_org, 'call', CASE WHEN v_inbound THEN 'Incoming phone call' ELSE 'Phone call' END, v_desc,
        v_me, v_start + make_interval(secs => v_dur), v_dur, false, false
      ) RETURNING id INTO v_act;

      INSERT INTO call_logs (
        org_id, contact_id, agent_id, caller_type, call_type, direction, status,
        exotel_call_sid, from_number, to_number, call_duration, conversation_duration,
        started_at, answered_at, ended_at, activity_id, dialled_by_hand, phone_app_key, phone_device_id
      ) VALUES (
        v_org, v_contact, v_me, 'human',
        CASE WHEN v_inbound THEN 'inbound' ELSE 'outbound' END,
        CASE WHEN v_inbound THEN 'inbound' ELSE 'outbound' END,
        v_status, 'phone-' || v_key, '', COALESCE(v_phone, ''), v_dur, v_dur,
        v_start, CASE WHEN v_dur > 0 THEN v_start END, v_start + make_interval(secs => v_dur),
        v_act, true, v_key, d.id
      ) RETURNING id INTO v_log;
      n_saved := n_saved + 1;
    END IF;

    IF v_req IS NOT NULL THEN
      UPDATE phone_call_requests SET status = 'done', call_log_id = v_log, finished_at = now()
       WHERE id = v_req AND user_id = v_me AND contact_id = v_contact AND status IN ('waiting', 'dialling');
    END IF;
  END LOOP;

  UPDATE phone_devices SET last_sync_at = now(), last_sync_calls = n_saved + n_merged WHERE id = d.id;
  RETURN jsonb_build_object('saved', n_saved, 'merged', n_merged, 'duplicates', n_dup, 'ignored', n_ignored);
END;
$function$
;

-- 2. Call results already recorded from Dialuno.
UPDATE public.dialixa_portal_calls
SET hangup_cause = replace(replace(hangup_cause, 'Player', 'Contact'), 'player', 'contact')
WHERE hangup_cause ~ '[Pp]layer';

-- 3. Ajimos outcome options and their descriptions.
UPDATE public.call_sub_dispositions
SET name = replace(name, 'Player', 'Contact')
WHERE name LIKE '%Player%' AND org_id = (SELECT id FROM public.organizations WHERE slug = 'ajimos');
UPDATE public.call_dispositions
SET description = replace(replace(description, 'Player', 'Contact'), 'player', 'contact')
WHERE description ~ '[Pp]layer' AND org_id = (SELECT id FROM public.organizations WHERE slug = 'ajimos');

NOTIFY pgrst, 'reload schema';
