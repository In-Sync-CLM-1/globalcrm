-- Applies to organisation: Ajimos only (owner, 10 Dec 2026).
-- Autocall: a manager turns a Pipeline filter into a caller's calling list. The caller's CRM dials it one by one while the
-- caller is Online. The list is fixed when started, survives refreshes and days, and ends when finished or stopped.

CREATE TABLE public.ajimos_autocall_lists (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  started_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  note text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'stopped', 'finished')),
  created_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  -- The one device that is dialling, so a login open on two devices never dials twice.
  device text,
  device_seen_at timestamptz
);
CREATE UNIQUE INDEX uq_ajimos_autocall_running ON public.ajimos_autocall_lists(user_id) WHERE status = 'running';

CREATE TABLE public.ajimos_autocall_items (
  list_id uuid NOT NULL REFERENCES public.ajimos_autocall_lists(id) ON DELETE CASCADE,
  contact_id uuid NOT NULL REFERENCES public.contacts(id) ON DELETE CASCADE,
  position int NOT NULL,
  state text NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'dialled', 'skipped')),
  attempts int NOT NULL DEFAULT 0,
  call_id uuid,
  dialled_at timestamptz,
  PRIMARY KEY (list_id, contact_id)
);
CREATE INDEX idx_ajimos_autocall_items_next ON public.ajimos_autocall_items(list_id, state, position);
CREATE INDEX idx_ajimos_autocall_items_contact ON public.ajimos_autocall_items(contact_id);

-- Reached only through the functions below.
ALTER TABLE public.ajimos_autocall_lists ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ajimos_autocall_items ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ajimos_autocall_lists, public.ajimos_autocall_items FROM anon, authenticated;
GRANT ALL ON public.ajimos_autocall_lists, public.ajimos_autocall_items TO service_role;

-- A contact leaves the waiting list when a call to it is accepted by Dialuno, whoever started that call.
CREATE FUNCTION public.ajimos_autocall_mark() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE ajimos_autocall_items i
     SET attempts = i.attempts + 1, call_id = NEW.id, dialled_at = now(),
         state = CASE WHEN NEW.status = 'accepted' THEN 'dialled'
                      WHEN NEW.failure = 'This contact has no callable number on file' OR i.attempts >= 1 THEN 'skipped'
                      ELSE i.state END
    FROM ajimos_autocall_lists l
   WHERE l.user_id = NEW.user_id AND l.status = 'running' AND i.list_id = l.id AND i.contact_id = NEW.contact_id;
  RETURN NULL;
END $$;
CREATE TRIGGER ajimos_autocall_mark AFTER UPDATE OF status ON public.dialixa_calls
  FOR EACH ROW WHEN (NEW.direction = 'outbound' AND NEW.status IN ('accepted', 'failed') AND OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION public.ajimos_autocall_mark();

-- Managers: start a caller's list. Only contacts assigned to that caller; a running list is replaced.
CREATE FUNCTION public.ajimos_autocall_start(_user uuid, _contacts uuid[], _note text DEFAULT '') RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_org uuid := dialixa_org(); v_list uuid; v_n int;
BEGIN
  IF NOT ajimos_is_manager(auth.uid()) THEN RAISE EXCEPTION 'Only a manager can start autocall'; END IF;
  IF NOT EXISTS (SELECT 1 FROM dialixa_extensions e JOIN user_roles r ON r.user_id = e.user_id AND r.org_id = e.org_id AND r.is_active
                  WHERE e.user_id = _user AND e.org_id = v_org) THEN
    RAISE EXCEPTION 'This person has no calling line';
  END IF;
  IF coalesce(cardinality(_contacts), 0) > 20000 THEN RAISE EXCEPTION 'Please narrow the filter'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('ajimos_autocall'), hashtext(_user::text));
  UPDATE ajimos_autocall_lists SET status = 'stopped', ended_at = now() WHERE user_id = _user AND status = 'running';
  INSERT INTO ajimos_autocall_lists (user_id, started_by, note) VALUES (_user, auth.uid(), left(coalesce(_note, ''), 500)) RETURNING id INTO v_list;
  -- Never called first, then the longest since the last call.
  INSERT INTO ajimos_autocall_items (list_id, contact_id, position)
  SELECT v_list, c.id, row_number() OVER (ORDER BY last.at NULLS FIRST, c.created_at, c.id)
    FROM contacts c
    LEFT JOIN LATERAL (SELECT max(k.created_at) AS at FROM call_logs k WHERE k.contact_id = c.id) last ON true
   WHERE c.id = ANY (_contacts) AND c.org_id = v_org AND c.assigned_to = _user
     AND c.do_not_call IS NOT TRUE
     AND NOT EXISTS (SELECT 1 FROM clients x WHERE x.contact_id = c.id)
     AND coalesce((SELECT d.name FROM call_logs k JOIN call_dispositions d ON d.id = k.disposition_id
                    WHERE k.contact_id = c.id ORDER BY k.created_at DESC LIMIT 1), '') <> 'Do Not Contact';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 0 THEN RAISE EXCEPTION 'No contacts of this caller can be called with this filter'; END IF;
  RETURN jsonb_build_object('total', v_n, 'left_out', (SELECT count(DISTINCT x) FROM unnest(_contacts) x) - v_n);
END $$;

CREATE FUNCTION public.ajimos_autocall_stop(_list uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT ajimos_is_manager(auth.uid()) THEN RAISE EXCEPTION 'Only a manager can stop autocall'; END IF;
  UPDATE ajimos_autocall_lists SET status = 'stopped', ended_at = now() WHERE id = _list AND status = 'running';
END $$;

-- Managers: everyone who can call, their status now and their latest list.
CREATE FUNCTION public.ajimos_autocall_board() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_org uuid := dialixa_org();
BEGIN
  IF NOT ajimos_is_manager(auth.uid()) THEN RAISE EXCEPTION 'Only a manager can see autocall'; END IF;
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object('user_id', p.id, 'name', trim(concat_ws(' ', p.first_name, p.last_name)),
      'signed_in', d.id IS NOT NULL AND d.sign_out_time IS NULL,
      'status', (SELECT s.status FROM attendance_status_log s WHERE s.record_id = d.id AND s.ended_at IS NULL),
      'list', (SELECT jsonb_build_object('id', l.id, 'status', l.status, 'note', l.note, 'created_at', l.created_at,
                 'total', count(i.*), 'called', count(i.*) FILTER (WHERE i.state = 'dialled'), 'skipped', count(i.*) FILTER (WHERE i.state = 'skipped'))
               FROM (SELECT * FROM ajimos_autocall_lists x WHERE x.user_id = p.id ORDER BY x.created_at DESC LIMIT 1) l
               LEFT JOIN ajimos_autocall_items i ON i.list_id = l.id GROUP BY l.id, l.status, l.note, l.created_at)
    ) ORDER BY p.first_name)
    FROM profiles p JOIN dialixa_extensions e ON e.user_id = p.id AND e.org_id = v_org
    LEFT JOIN LATERAL ajimos_current_day(p.id) d ON true
    WHERE EXISTS (SELECT 1 FROM user_roles r WHERE r.user_id = p.id AND r.org_id = v_org AND r.is_active)), '[]'::jsonb);
END $$;

-- The caller's own list and the contact to dial next. _ready = this device can dial now; it then holds the list for 90 seconds.
CREATE FUNCTION public.ajimos_autocall_mine(_device text, _ready boolean, _not uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_me uuid := auth.uid(); l ajimos_autocall_lists; v_status text; v_next uuid; v_total int; v_called int; v_skipped int; v_here boolean := false;
BEGIN
  SELECT * INTO l FROM ajimos_autocall_lists WHERE user_id = v_me AND status = 'running';
  IF l.id IS NULL THEN RETURN jsonb_build_object('running', false); END IF;
  SELECT s.status INTO v_status FROM ajimos_current_day(v_me) d JOIN attendance_status_log s ON s.record_id = d.id AND s.ended_at IS NULL
   WHERE d.sign_out_time IS NULL;

  IF _ready AND v_status = 'online' AND length(coalesce(_device, '')) BETWEEN 8 AND 80 THEN
    UPDATE ajimos_autocall_lists SET device = _device, device_seen_at = now()
     WHERE id = l.id AND status = 'running' AND (device IS NULL OR device = _device OR device_seen_at < now() - interval '90 seconds');
    v_here := FOUND;
  END IF;
  IF v_here THEN
    -- Reassigned or barred since the list was started.
    UPDATE ajimos_autocall_items i SET state = 'skipped' FROM contacts c
     WHERE i.list_id = l.id AND i.state = 'waiting' AND c.id = i.contact_id AND (c.assigned_to IS DISTINCT FROM v_me OR c.do_not_call IS TRUE);
    SELECT contact_id INTO v_next FROM ajimos_autocall_items
     WHERE list_id = l.id AND state = 'waiting' AND contact_id IS DISTINCT FROM _not ORDER BY position LIMIT 1;
    IF v_next IS NULL THEN
      -- The caller's own line never opened on these, so the contact's phone did not ring: tried again, three times at most.
      SELECT i.contact_id INTO v_next FROM ajimos_autocall_items i JOIN dialixa_calls k ON k.id = i.call_id JOIN contacts c ON c.id = i.contact_id
       WHERE i.list_id = l.id AND i.state = 'dialled' AND k.line_answered_at IS NULL AND i.attempts < 3
         AND i.dialled_at < now() - interval '60 seconds' AND i.contact_id IS DISTINCT FROM _not
         AND c.assigned_to = v_me AND c.do_not_call IS NOT TRUE
       ORDER BY i.dialled_at LIMIT 1;
      IF v_next IS NULL AND _not IS NULL AND NOT EXISTS (
        SELECT 1 FROM ajimos_autocall_items i LEFT JOIN dialixa_calls k ON k.id = i.call_id
         WHERE i.list_id = l.id AND (i.state = 'waiting' OR (i.state = 'dialled' AND k.line_answered_at IS NULL AND i.attempts < 3 AND i.dialled_at >= now() - interval '60 seconds'))) THEN
        UPDATE ajimos_autocall_lists SET status = 'finished', ended_at = now() WHERE id = l.id;
        RETURN jsonb_build_object('running', false, 'finished', true);
      END IF;
    END IF;
  END IF;
  SELECT count(*), count(*) FILTER (WHERE state = 'dialled'), count(*) FILTER (WHERE state = 'skipped') INTO v_total, v_called, v_skipped
    FROM ajimos_autocall_items WHERE list_id = l.id;
  RETURN jsonb_build_object('running', true, 'status', v_status, 'here', v_here, 'total', v_total, 'called', v_called, 'skipped', v_skipped,
    'elsewhere', NOT v_here AND l.device IS DISTINCT FROM _device AND l.device_seen_at > now() - interval '90 seconds',
    'next', (SELECT jsonb_build_object('id', id, 'name', trim(concat_ws(' ', first_name, last_name))) FROM contacts WHERE id = v_next));
END $$;

DO $$
DECLARE f text;
BEGIN
  REVOKE ALL ON FUNCTION public.ajimos_autocall_mark() FROM PUBLIC, anon, authenticated;
  FOREACH f IN ARRAY ARRAY['ajimos_autocall_start(uuid, uuid[], text)', 'ajimos_autocall_stop(uuid)', 'ajimos_autocall_board()', 'ajimos_autocall_mine(text, boolean, uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO authenticated', f);
  END LOOP;
END $$;
