-- Applies to organisation: all organisations (owner, 2026-12-09: set in the View Controller, not in Users).
-- A person becomes a view-only team-dashboard user when an admin ticks at least one team member for them in
-- the View Controller (rows in viewer_scope). The old Dashboard Viewer role still counts the same way.
CREATE OR REPLACE FUNCTION public.is_dashboard_viewer()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$
  SELECT EXISTS (SELECT 1 FROM user_roles WHERE user_id = auth.uid() AND role = 'dashboard_viewer' AND is_active)
      OR EXISTS (SELECT 1 FROM viewer_scope WHERE viewer_id = auth.uid());
$$;
