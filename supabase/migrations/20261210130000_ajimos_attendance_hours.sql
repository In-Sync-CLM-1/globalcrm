-- Applies to organisation: Ajimos only (owner, 10 Dec 2026).
-- Attendance by counted hours: the person picks a status (Online, Manual calling, Meeting, Break); every status except
-- Break counts. 8 counted hours and a sign-off make the day Present, anything less is Absent. Counting stops at 8 hours.
-- A short day can be regularized by the reporting manager. Nobody, managers included, can edit times or statuses.

CREATE TABLE public.attendance_status_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  record_id uuid NOT NULL REFERENCES public.attendance_records(id) ON DELETE CASCADE,
  status text NOT NULL CHECK (status IN ('online', 'manual_calling', 'meeting', 'break')),
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz
);
CREATE INDEX idx_attendance_status_log_record ON public.attendance_status_log(record_id);
CREATE UNIQUE INDEX uq_attendance_status_log_open ON public.attendance_status_log(record_id) WHERE ended_at IS NULL;
ALTER TABLE public.attendance_status_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.attendance_status_log FROM anon, authenticated;
GRANT SELECT ON public.attendance_status_log TO authenticated;
GRANT ALL ON public.attendance_status_log TO service_role;
-- Whoever may see the day may see its statuses. Written only by the functions below.
CREATE POLICY asl_select ON public.attendance_status_log FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.attendance_records r WHERE r.id = record_id));

-- James does not sign in; everyone else does.
UPDATE public.organizations
   SET settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{attendance}', '{"exempt": ["6080f998-27c7-4aa5-b445-cd5609dbd8e5"]}')
 WHERE id = 'f07a3fa9-3a30-43bb-af2a-4c35bda2fce8';
-- Suhail had no reporting manager: Farha.
UPDATE public.profiles SET reports_to_user_id = '8fe94a5e-873d-49ea-82b1-49599f93f673'
 WHERE id = 'ce6f5792-e92e-421b-aa5a-e4f0e7c5a410' AND reports_to_user_id IS NULL;

-- No direct edits for Ajimos; other organisations are unchanged.
CREATE POLICY ajimos_no_direct_update ON public.attendance_records AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (org_id <> 'f07a3fa9-3a30-43bb-af2a-4c35bda2fce8');
CREATE POLICY ajimos_no_direct_delete ON public.attendance_records AS RESTRICTIVE FOR DELETE TO authenticated
  USING (org_id <> 'f07a3fa9-3a30-43bb-af2a-4c35bda2fce8');
CREATE POLICY ajimos_no_direct_insert ON public.attendance_regularizations AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (org_id <> 'f07a3fa9-3a30-43bb-af2a-4c35bda2fce8');
CREATE POLICY ajimos_no_direct_update ON public.attendance_regularizations AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (org_id <> 'f07a3fa9-3a30-43bb-af2a-4c35bda2fce8');
CREATE POLICY ajimos_no_direct_delete ON public.attendance_regularizations AS RESTRICTIVE FOR DELETE TO authenticated
  USING (org_id <> 'f07a3fa9-3a30-43bb-af2a-4c35bda2fce8');

-- A day is still running until sign-off: today's, or a shift that crossed midnight (signed in under 12 hours ago).
CREATE FUNCTION public.ajimos_day_is_live(_date date, _in timestamptz, _out timestamptz) RETURNS boolean
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT _out IS NULL AND _in IS NOT NULL
     AND (_date = (now() AT TIME ZONE 'Asia/Dubai')::date OR _in > now() - interval '12 hours')
$$;

-- Runs after trigger_calculate_attendance_hours (name order), which works from sign-in to sign-off without breaks.
CREATE FUNCTION public.ajimos_attendance_day() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_secs numeric;
BEGIN
  IF TG_OP = 'INSERT' AND NEW.sign_in_time IS NOT NULL THEN
    -- Sign-in: the server's clock and the Dubai date, never the browser's.
    IF EXISTS (SELECT 1 FROM attendance_records r WHERE r.user_id = NEW.user_id AND ajimos_day_is_live(r.date, r.sign_in_time, r.sign_out_time)) THEN
      RAISE EXCEPTION 'You are already signed in';
    END IF;
    NEW.sign_in_time := now();
    NEW.date := (now() AT TIME ZONE 'Asia/Dubai')::date;
    NEW.sign_out_time := NULL;
    NEW.total_hours := NULL;
    NEW.status := 'absent'; -- until 8 counted hours and a sign-off
    RETURN NEW;
  END IF;
  SELECT sum(extract(epoch FROM l.ended_at - l.started_at)) FILTER (WHERE l.status <> 'break') INTO v_secs
    FROM attendance_status_log l WHERE l.record_id = NEW.id;
  IF EXISTS (SELECT 1 FROM attendance_status_log l WHERE l.record_id = NEW.id) THEN
    NEW.total_hours := round(least(coalesce(v_secs, 0), 28800) / 3600, 4);
    NEW.status := CASE WHEN NEW.sign_out_time IS NOT NULL AND coalesce(v_secs, 0) >= 28800 THEN 'present' ELSE 'absent' END;
  END IF;
  IF EXISTS (SELECT 1 FROM attendance_regularizations g WHERE g.user_id = NEW.user_id AND g.attendance_date = NEW.date AND g.status = 'approved') THEN
    NEW.status := 'present';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER zz_ajimos_attendance_day BEFORE INSERT OR UPDATE ON public.attendance_records
  FOR EACH ROW WHEN (NEW.org_id = 'f07a3fa9-3a30-43bb-af2a-4c35bda2fce8') EXECUTE FUNCTION public.ajimos_attendance_day();

-- Signing in starts the day Online.
CREATE FUNCTION public.ajimos_attendance_start() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  INSERT INTO attendance_status_log (record_id, status, started_at) VALUES (NEW.id, 'online', NEW.sign_in_time);
  RETURN NULL;
END $$;
CREATE TRIGGER zz_ajimos_attendance_start AFTER INSERT ON public.attendance_records
  FOR EACH ROW WHEN (NEW.org_id = 'f07a3fa9-3a30-43bb-af2a-4c35bda2fce8' AND NEW.sign_in_time IS NOT NULL)
  EXECUTE FUNCTION public.ajimos_attendance_start();

-- Each day with its counted hours (at most 8), break and result. Runs with the reader's own access.
CREATE FUNCTION public.ajimos_attendance(_from date, _to date, _user uuid DEFAULT NULL)
RETURNS TABLE(record_id uuid, user_id uuid, name text, date date, sign_in_time timestamptz, sign_out_time timestamptz,
  counted_secs int, break_secs int, current_status text, since timestamptz, result text, regularized boolean, no_sign_off boolean, has_hours boolean)
LANGUAGE sql STABLE SET search_path = public AS $$
  WITH r AS (
    SELECT a.*, ajimos_day_is_live(a.date, a.sign_in_time, a.sign_out_time) AS live
    FROM attendance_records a
    WHERE a.org_id = 'f07a3fa9-3a30-43bb-af2a-4c35bda2fce8' AND a.date BETWEEN _from AND _to AND (_user IS NULL OR a.user_id = _user)
  ), l AS (
    SELECT s.record_id,
           sum(extract(epoch FROM coalesce(s.ended_at, CASE WHEN r.live THEN now() END) - s.started_at)) FILTER (WHERE s.status <> 'break') AS work,
           sum(extract(epoch FROM coalesce(s.ended_at, CASE WHEN r.live THEN now() END) - s.started_at)) FILTER (WHERE s.status = 'break') AS brk,
           max(s.status) FILTER (WHERE s.ended_at IS NULL AND r.live) AS cur,
           max(s.started_at) FILTER (WHERE s.ended_at IS NULL AND r.live) AS since
    FROM attendance_status_log s JOIN r ON r.id = s.record_id GROUP BY s.record_id
  )
  SELECT r.id, r.user_id, trim(concat_ws(' ', p.first_name, p.last_name)), r.date, r.sign_in_time, r.sign_out_time,
         floor(CASE WHEN l.record_id IS NULL THEN coalesce(r.total_hours, 0) * 3600 ELSE least(coalesce(l.work, 0), 28800) END)::int,
         floor(coalesce(l.brk, 0))::int, l.cur, l.since,
         CASE WHEN l.record_id IS NOT NULL AND r.live THEN 'in_progress' ELSE r.status END,
         EXISTS (SELECT 1 FROM attendance_regularizations g WHERE g.user_id = r.user_id AND g.attendance_date = r.date AND g.status = 'approved'),
         l.record_id IS NOT NULL AND r.sign_out_time IS NULL AND NOT r.live,
         l.record_id IS NOT NULL
  FROM r LEFT JOIN l ON l.record_id = r.id LEFT JOIN profiles p ON p.id = r.user_id
  ORDER BY r.date DESC, 3
$$;

-- Helpers for the functions below; not callable by users.
CREATE FUNCTION public.ajimos_must_sign_in(_u uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM profiles p JOIN user_roles ur ON ur.user_id = p.id AND ur.org_id = p.org_id AND ur.is_active
    JOIN organizations o ON o.id = p.org_id
    WHERE p.id = _u AND p.org_id = 'f07a3fa9-3a30-43bb-af2a-4c35bda2fce8' AND ur.role <> 'dashboard_viewer'
      AND NOT coalesce(o.settings->'attendance'->'exempt', '[]'::jsonb) ? _u::text
      AND NOT EXISTS (SELECT 1 FROM viewer_scope v WHERE v.viewer_id = _u))
$$;

CREATE FUNCTION public.ajimos_is_manager(_u uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM user_roles ur WHERE ur.user_id = _u AND ur.org_id = 'f07a3fa9-3a30-43bb-af2a-4c35bda2fce8'
                  AND ur.is_active AND ur.role IN ('admin', 'sales_manager'))
$$;

-- The reporting manager approves. If none is set, or they have left, an admin does. Never one's own.
CREATE FUNCTION public.ajimos_approves_for(_me uuid, _person uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT _me <> _person AND EXISTS (
    SELECT 1 FROM profiles p
    WHERE p.id = _person AND p.org_id = 'f07a3fa9-3a30-43bb-af2a-4c35bda2fce8'
      AND EXISTS (SELECT 1 FROM user_roles m WHERE m.user_id = _me AND m.org_id = p.org_id AND m.is_active)
      AND (p.reports_to_user_id = _me
        OR (NOT EXISTS (SELECT 1 FROM user_roles x WHERE x.user_id = p.reports_to_user_id AND x.org_id = p.org_id AND x.is_active)
            AND EXISTS (SELECT 1 FROM user_roles a WHERE a.user_id = _me AND a.org_id = p.org_id AND a.is_active AND a.role = 'admin'))))
$$;

-- The running day, else today's.
CREATE FUNCTION public.ajimos_current_day(_u uuid) RETURNS SETOF attendance_records
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT * FROM attendance_records r
  WHERE r.user_id = _u AND r.org_id = 'f07a3fa9-3a30-43bb-af2a-4c35bda2fce8' AND r.sign_in_time IS NOT NULL
    AND (r.date = (now() AT TIME ZONE 'Asia/Dubai')::date OR ajimos_day_is_live(r.date, r.sign_in_time, r.sign_out_time))
  ORDER BY r.date DESC LIMIT 1
$$;

CREATE FUNCTION public.ajimos_my_attendance() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_me uuid := auth.uid(); v_rec attendance_records; v_day jsonb;
BEGIN
  SELECT * INTO v_rec FROM ajimos_current_day(v_me);
  IF v_rec.id IS NOT NULL THEN
    SELECT to_jsonb(a) INTO v_day FROM ajimos_attendance(v_rec.date, v_rec.date, v_me) a;
  END IF;
  RETURN jsonb_build_object(
    'required', ajimos_must_sign_in(v_me),
    'manager', ajimos_is_manager(v_me) OR EXISTS (SELECT 1 FROM profiles p WHERE p.reports_to_user_id = v_me AND p.org_id = 'f07a3fa9-3a30-43bb-af2a-4c35bda2fce8'),
    'pending', (SELECT count(*) FROM attendance_regularizations g WHERE g.org_id = 'f07a3fa9-3a30-43bb-af2a-4c35bda2fce8'
                 AND g.status = 'pending' AND ajimos_approves_for(v_me, g.user_id)),
    'day', v_day);
END $$;

CREATE FUNCTION public.ajimos_set_status(_status text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_rec attendance_records; v_open attendance_status_log;
BEGIN
  IF _status IS NULL OR _status NOT IN ('online', 'manual_calling', 'meeting', 'break') THEN RAISE EXCEPTION 'Unknown status'; END IF;
  SELECT * INTO v_rec FROM ajimos_current_day(auth.uid());
  IF v_rec.id IS NULL OR v_rec.sign_out_time IS NOT NULL THEN RAISE EXCEPTION 'Sign in first'; END IF;
  SELECT * INTO v_open FROM attendance_status_log WHERE record_id = v_rec.id AND ended_at IS NULL FOR UPDATE;
  IF v_open.id IS NULL THEN RAISE EXCEPTION 'Statuses start with your next sign-in'; END IF;
  IF v_open.status = _status THEN RETURN; END IF;
  UPDATE attendance_status_log SET ended_at = now() WHERE id = v_open.id;
  INSERT INTO attendance_status_log (record_id, status) VALUES (v_rec.id, _status);
END $$;

CREATE FUNCTION public.ajimos_sign_off() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_rec attendance_records; v_closed int;
BEGIN
  SELECT * INTO v_rec FROM ajimos_current_day(auth.uid());
  IF v_rec.id IS NULL OR v_rec.sign_out_time IS NOT NULL THEN RAISE EXCEPTION 'You are not signed in'; END IF;
  UPDATE attendance_status_log SET ended_at = now() WHERE record_id = v_rec.id AND ended_at IS NULL;
  GET DIAGNOSTICS v_closed = ROW_COUNT;
  IF v_closed = 0 THEN RAISE EXCEPTION 'Sign-off starts with your next sign-in'; END IF;
  UPDATE attendance_records SET sign_out_time = now() WHERE id = v_rec.id; -- hours and result: ajimos_attendance_day
END $$;

CREATE FUNCTION public.ajimos_ask_regularization(_date date, _reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_me uuid := auth.uid(); v_today date := (now() AT TIME ZONE 'Asia/Dubai')::date; v_rec attendance_records;
BEGIN
  IF NOT ajimos_must_sign_in(v_me) THEN RAISE EXCEPTION 'Attendance does not apply to you'; END IF;
  IF _date IS NULL OR _date > v_today OR _date < v_today - 31 THEN RAISE EXCEPTION 'Choose a date in the last 31 days'; END IF;
  IF length(trim(coalesce(_reason, ''))) < 5 THEN RAISE EXCEPTION 'Please write the reason'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext(v_me::text));
  SELECT * INTO v_rec FROM attendance_records WHERE user_id = v_me AND date = _date;
  IF v_rec.id IS NULL AND _date = v_today THEN RAISE EXCEPTION 'Sign in first'; END IF;
  IF v_rec.status = 'present' THEN RAISE EXCEPTION 'This day is already Present'; END IF;
  IF ajimos_day_is_live(v_rec.date, v_rec.sign_in_time, v_rec.sign_out_time) THEN RAISE EXCEPTION 'Sign off first'; END IF;
  IF EXISTS (SELECT 1 FROM attendance_regularizations WHERE user_id = v_me AND attendance_date = _date AND status = 'pending') THEN
    RAISE EXCEPTION 'A request for this day is already waiting';
  END IF;
  INSERT INTO attendance_regularizations (org_id, user_id, attendance_date, regularization_type, original_sign_in_time, original_sign_out_time, reason)
  VALUES ('f07a3fa9-3a30-43bb-af2a-4c35bda2fce8', v_me, _date, 'other', v_rec.sign_in_time, v_rec.sign_out_time, trim(_reason));
END $$;

-- Approving runs apply_attendance_regularization, whose write to the day turns it Present (ajimos_attendance_day).
CREATE FUNCTION public.ajimos_decide_regularization(_id uuid, _approve boolean, _note text DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_req attendance_regularizations;
BEGIN
  SELECT * INTO v_req FROM attendance_regularizations WHERE id = _id AND org_id = 'f07a3fa9-3a30-43bb-af2a-4c35bda2fce8' FOR UPDATE;
  IF v_req.id IS NULL OR _approve IS NULL OR NOT ajimos_approves_for(auth.uid(), v_req.user_id) THEN
    RAISE EXCEPTION 'Only the reporting manager can decide this request';
  END IF;
  IF v_req.status <> 'pending' THEN RAISE EXCEPTION 'This request is already decided'; END IF;
  UPDATE attendance_regularizations
     SET status = (CASE WHEN _approve THEN 'approved' ELSE 'rejected' END)::regularization_status,
         approved_by = auth.uid(), approved_at = now(), rejection_reason = CASE WHEN _approve THEN NULL ELSE nullif(trim(_note), '') END
   WHERE id = _id;
END $$;

-- Everyone who must sign in, with where they stand now; and the requests waiting for this manager.
CREATE FUNCTION public.ajimos_attendance_team() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_me uuid := auth.uid(); v_all boolean := ajimos_is_manager(v_me);
BEGIN
  RETURN jsonb_build_object(
    'people', coalesce((
      SELECT jsonb_agg(jsonb_build_object('user_id', p.id, 'name', trim(concat_ws(' ', p.first_name, p.last_name)), 'day', d.day) ORDER BY p.first_name)
      FROM profiles p
      LEFT JOIN LATERAL (SELECT to_jsonb(a) AS day FROM ajimos_current_day(p.id) c, LATERAL ajimos_attendance(c.date, c.date, p.id) a) d ON true
      WHERE p.org_id = 'f07a3fa9-3a30-43bb-af2a-4c35bda2fce8' AND ajimos_must_sign_in(p.id) AND (v_all OR p.reports_to_user_id = v_me)), '[]'::jsonb),
    'requests', coalesce((
      SELECT jsonb_agg(jsonb_build_object('id', g.id, 'name', trim(concat_ws(' ', p.first_name, p.last_name)), 'date', g.attendance_date,
               'reason', g.reason, 'asked_at', g.created_at, 'day', (SELECT to_jsonb(a) FROM ajimos_attendance(g.attendance_date, g.attendance_date, g.user_id) a)) ORDER BY g.created_at)
      FROM attendance_regularizations g JOIN profiles p ON p.id = g.user_id
      WHERE g.org_id = 'f07a3fa9-3a30-43bb-af2a-4c35bda2fce8' AND g.status = 'pending' AND ajimos_approves_for(v_me, g.user_id)), '[]'::jsonb));
END $$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['ajimos_must_sign_in(uuid)', 'ajimos_is_manager(uuid)', 'ajimos_approves_for(uuid, uuid)', 'ajimos_current_day(uuid)',
                           'ajimos_attendance_day()', 'ajimos_attendance_start()'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon, authenticated', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY['ajimos_day_is_live(date, timestamptz, timestamptz)', 'ajimos_attendance(date, date, uuid)', 'ajimos_my_attendance()',
                           'ajimos_set_status(text)', 'ajimos_sign_off()', 'ajimos_ask_regularization(date, text)',
                           'ajimos_decide_regularization(uuid, boolean, text)', 'ajimos_attendance_team()'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO authenticated', f);
  END LOOP;
END $$;
