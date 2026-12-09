-- Hotfix 2026-12-09: the Dashboard-viewer rules called their check once per row, so big reads (Pipeline,
-- ~15,000 contacts) took ~45 s and failed. Each check now runs once per query; a viewer's chosen users are
-- read once as a list.
DO $p$
DECLARE t text; col text;
BEGIN
  FOR t, col IN VALUES ('call_logs', 'agent_id'), ('contact_activities', 'created_by'), ('dialixa_calls', 'user_id'),
                       ('dialixa_portal_calls', 'user_id'), ('contacts', 'assigned_to'), ('attendance_records', 'user_id')
  LOOP
    IF to_regclass('public.' || t) IS NULL THEN CONTINUE; END IF;
    EXECUTE format('ALTER POLICY viewer_read_limit ON public.%I USING (NOT (SELECT public.is_dashboard_viewer())
                    OR %I IN (SELECT v.user_id FROM public.viewer_scope v WHERE v.viewer_id = (SELECT auth.uid())))', t, col);
    EXECUTE format('ALTER POLICY viewer_no_insert ON public.%I WITH CHECK (NOT (SELECT public.is_dashboard_viewer()))', t);
    EXECUTE format('ALTER POLICY viewer_no_update ON public.%I USING (NOT (SELECT public.is_dashboard_viewer()))', t);
    EXECUTE format('ALTER POLICY viewer_no_delete ON public.%I USING (NOT (SELECT public.is_dashboard_viewer()))', t);
  END LOOP;
END $p$;

ALTER POLICY viewer_reads_scope ON public.contacts
  USING ((SELECT public.is_dashboard_viewer()) AND org_id = (SELECT get_user_org_id(auth.uid()))
         AND assigned_to IN (SELECT v.user_id FROM public.viewer_scope v WHERE v.viewer_id = (SELECT auth.uid())));
ALTER POLICY viewer_reads_scope ON public.attendance_records
  USING ((SELECT public.is_dashboard_viewer()) AND org_id = (SELECT get_user_org_id(auth.uid()))
         AND user_id IN (SELECT v.user_id FROM public.viewer_scope v WHERE v.viewer_id = (SELECT auth.uid())));

-- A second read rule on contacts/attendance made the database check every organisation's rows (OR of two rules).
-- The viewer case now sits inside the existing rule, so reads go straight to the organisation's rows again.
DROP POLICY IF EXISTS viewer_reads_scope ON public.contacts;
ALTER POLICY "Users can view contacts in their org" ON public.contacts
  USING ((auth.uid() IS NOT NULL) AND (org_id = get_user_org_id(auth.uid())) AND (
    has_role(auth.uid(), 'admin'::app_role) OR has_role(auth.uid(), 'super_admin'::app_role)
    OR has_role(auth.uid(), 'sales_manager'::app_role) OR has_role(auth.uid(), 'support_manager'::app_role)
    OR (assigned_to = auth.uid()) OR (created_by = auth.uid())
    OR ((SELECT public.is_dashboard_viewer())
        AND assigned_to IN (SELECT v.user_id FROM public.viewer_scope v WHERE v.viewer_id = (SELECT auth.uid())))));

DROP POLICY IF EXISTS viewer_reads_scope ON public.attendance_records;
ALTER POLICY ar_select_own ON public.attendance_records
  USING ((org_id = get_user_org_id(auth.uid())) AND ((user_id = auth.uid()) OR has_role(auth.uid(), 'admin'::app_role)
    OR has_role(auth.uid(), 'super_admin'::app_role)
    OR ((SELECT public.is_dashboard_viewer())
        AND user_id IN (SELECT v.user_id FROM public.viewer_scope v WHERE v.viewer_id = (SELECT auth.uid())))));

-- Same rule, but each check runs once per query instead of once per contact (the database was calling the
-- organisation and role checks for all ~100,000 contacts of every organisation on each read).
ALTER POLICY "Users can view contacts in their org" ON public.contacts
  USING (((SELECT auth.uid()) IS NOT NULL) AND (org_id = (SELECT get_user_org_id(auth.uid()))) AND (
    (SELECT has_role(auth.uid(), 'admin'::app_role)) OR (SELECT has_role(auth.uid(), 'super_admin'::app_role))
    OR (SELECT has_role(auth.uid(), 'sales_manager'::app_role)) OR (SELECT has_role(auth.uid(), 'support_manager'::app_role))
    OR (assigned_to = (SELECT auth.uid())) OR (created_by = (SELECT auth.uid()))
    OR ((SELECT public.is_dashboard_viewer())
        AND assigned_to IN (SELECT v.user_id FROM public.viewer_scope v WHERE v.viewer_id = (SELECT auth.uid())))));

-- Call logs and activities: the organisation check once per query too.
ALTER POLICY "Users can view call logs in their org" ON public.call_logs USING (org_id = (SELECT get_user_org_id(auth.uid())));
ALTER POLICY "Users can view activities in their org" ON public.contact_activities USING (org_id = (SELECT get_user_org_id(auth.uid())));
