-- Applies to organisation: all organisations (owner, 2026-12-09: "give it here for all orgs").
-- View Controller: an organisation's admins switch side-menu items off for chosen users. No row = visible,
-- so nothing changes for anyone until an admin switches something off.
CREATE TABLE IF NOT EXISTS public.user_view_permissions (
  org_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  item_path text NOT NULL CHECK (item_path ~ '^/[A-Za-z0-9/_-]*$'),
  can_view boolean NOT NULL DEFAULT true,
  updated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, user_id, item_path)
);
ALTER TABLE public.user_view_permissions ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.is_org_admin(_org uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$
  SELECT EXISTS (SELECT 1 FROM user_roles r WHERE r.user_id = auth.uid() AND r.org_id = _org AND r.is_active
                 AND r.role IN ('admin', 'super_admin'))
      OR public.is_platform_admin(auth.uid());
$$;
REVOKE ALL ON FUNCTION public.is_org_admin(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_org_admin(uuid) TO authenticated;

DROP POLICY IF EXISTS uvp_select ON public.user_view_permissions;
CREATE POLICY uvp_select ON public.user_view_permissions FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR public.is_org_admin(org_id));

-- Admins manage rows only for people who belong to their own organisation.
DROP POLICY IF EXISTS uvp_write ON public.user_view_permissions;
CREATE POLICY uvp_write ON public.user_view_permissions FOR ALL TO authenticated
  USING (public.is_org_admin(org_id))
  WITH CHECK (public.is_org_admin(org_id)
              AND EXISTS (SELECT 1 FROM user_roles r WHERE r.user_id = user_view_permissions.user_id AND r.org_id = user_view_permissions.org_id));

GRANT SELECT, INSERT, UPDATE, DELETE ON public.user_view_permissions TO authenticated;
