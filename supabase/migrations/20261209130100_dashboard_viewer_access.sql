-- Applies to organisation: all organisations (owner, 2026-12-09).
-- A Dashboard viewer sees only the dashboard and reports, and only for the users an admin chose for them.
-- Enforced here, not only on screen: their reads of calls, players, activities and attendance are limited to
-- the chosen users, and they cannot change any of it.

CREATE TABLE IF NOT EXISTS public.viewer_scope (
  org_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  viewer_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (viewer_id, user_id)
);
ALTER TABLE public.viewer_scope ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, DELETE ON public.viewer_scope TO authenticated;

DROP POLICY IF EXISTS vs_select ON public.viewer_scope;
CREATE POLICY vs_select ON public.viewer_scope FOR SELECT TO authenticated
  USING (viewer_id = auth.uid() OR public.is_org_admin(org_id));
DROP POLICY IF EXISTS vs_write ON public.viewer_scope;
CREATE POLICY vs_write ON public.viewer_scope FOR ALL TO authenticated
  USING (public.is_org_admin(org_id))
  WITH CHECK (public.is_org_admin(org_id)
    AND EXISTS (SELECT 1 FROM user_roles r WHERE r.user_id = viewer_scope.viewer_id AND r.org_id = viewer_scope.org_id)
    AND EXISTS (SELECT 1 FROM user_roles r WHERE r.user_id = viewer_scope.user_id AND r.org_id = viewer_scope.org_id));

CREATE OR REPLACE FUNCTION public.is_dashboard_viewer()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$ SELECT EXISTS (SELECT 1 FROM user_roles WHERE user_id = auth.uid() AND role = 'dashboard_viewer' AND is_active) $$;

CREATE OR REPLACE FUNCTION public.viewer_sees(_user uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$ SELECT _user IS NOT NULL AND EXISTS (SELECT 1 FROM viewer_scope WHERE viewer_id = auth.uid() AND user_id = _user) $$;

REVOKE ALL ON FUNCTION public.is_dashboard_viewer() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.viewer_sees(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_dashboard_viewer() TO authenticated;
GRANT EXECUTE ON FUNCTION public.viewer_sees(uuid) TO authenticated;

-- Reading: viewers see only their chosen users' rows (restrictive: added on top of every other rule).
DO $p$
DECLARE t text; col text;
BEGIN
  FOR t, col IN VALUES ('call_logs', 'agent_id'), ('contact_activities', 'created_by'), ('dialixa_calls', 'user_id'),
                       ('dialixa_portal_calls', 'user_id'), ('contacts', 'assigned_to'), ('attendance_records', 'user_id')
  LOOP
    IF to_regclass('public.' || t) IS NULL THEN CONTINUE; END IF;
    EXECUTE format('DROP POLICY IF EXISTS viewer_read_limit ON public.%I', t);
    EXECUTE format('CREATE POLICY viewer_read_limit ON public.%I AS RESTRICTIVE FOR SELECT TO authenticated
                    USING (NOT public.is_dashboard_viewer() OR public.viewer_sees(%I))', t, col);
    -- Viewers change nothing.
    EXECUTE format('DROP POLICY IF EXISTS viewer_no_insert ON public.%I', t);
    EXECUTE format('CREATE POLICY viewer_no_insert ON public.%I AS RESTRICTIVE FOR INSERT TO authenticated
                    WITH CHECK (NOT public.is_dashboard_viewer())', t);
    EXECUTE format('DROP POLICY IF EXISTS viewer_no_update ON public.%I', t);
    EXECUTE format('CREATE POLICY viewer_no_update ON public.%I AS RESTRICTIVE FOR UPDATE TO authenticated
                    USING (NOT public.is_dashboard_viewer())', t);
    EXECUTE format('DROP POLICY IF EXISTS viewer_no_delete ON public.%I', t);
    EXECUTE format('CREATE POLICY viewer_no_delete ON public.%I AS RESTRICTIVE FOR DELETE TO authenticated
                    USING (NOT public.is_dashboard_viewer())', t);
  END LOOP;
END $p$;

-- Viewers are not in the contacts or attendance read rules by role, so let them read their chosen users' rows.
DROP POLICY IF EXISTS viewer_reads_scope ON public.contacts;
CREATE POLICY viewer_reads_scope ON public.contacts FOR SELECT TO authenticated
  USING (org_id = get_user_org_id(auth.uid()) AND public.is_dashboard_viewer() AND public.viewer_sees(assigned_to));
DROP POLICY IF EXISTS viewer_reads_scope ON public.attendance_records;
CREATE POLICY viewer_reads_scope ON public.attendance_records FOR SELECT TO authenticated
  USING (org_id = get_user_org_id(auth.uid()) AND public.is_dashboard_viewer() AND public.viewer_sees(user_id));

-- Team summary for viewers outside Ajimos: one row per chosen user, read with the viewer's own (limited) access.
CREATE OR REPLACE FUNCTION public.viewer_team_summary(_from date, _to date)
RETURNS TABLE(user_id uuid, name text, calls bigint, connected bigint, talk_secs bigint, activities bigint, contacts bigint)
LANGUAGE sql STABLE SET search_path TO 'public'
AS $function$
  with s as (
    select v.user_id, trim(coalesce(p.first_name, '') || ' ' || coalesce(p.last_name, '')) as name
    from viewer_scope v join profiles p on p.id = v.user_id where v.viewer_id = auth.uid()
  ), lo as (select (_from::timestamp at time zone 'Asia/Kolkata') a, ((_to + 1)::timestamp at time zone 'Asia/Kolkata') b)
  select s.user_id, s.name,
    (select count(*) from call_logs l, lo where l.agent_id = s.user_id and l.created_at >= lo.a and l.created_at < lo.b),
    (select count(*) from call_logs l, lo where l.agent_id = s.user_id and l.created_at >= lo.a and l.created_at < lo.b
       and (l.answered_at is not null or coalesce(l.conversation_duration, 0) > 0)),
    (select coalesce(sum(l.conversation_duration), 0) from call_logs l, lo where l.agent_id = s.user_id and l.created_at >= lo.a and l.created_at < lo.b),
    (select count(*) from contact_activities c, lo where c.created_by = s.user_id and c.created_at >= lo.a and c.created_at < lo.b),
    (select count(*) from contacts c where c.assigned_to = s.user_id)
  from s order by s.name;
$function$;
GRANT EXECUTE ON FUNCTION public.viewer_team_summary(date, date) TO authenticated;
