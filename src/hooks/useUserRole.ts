import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useOrgContext } from "./useOrgContext";

interface UserRoleResult {
  isAdmin: boolean;
  isSuperAdmin: boolean;
  isSalesManager: boolean;
  /** Dashboard viewer: sees only the dashboard and reports, for the users an admin chose. */
  isViewer: boolean;
  loading: boolean;
}

/**
 * Hook to check if the current user has admin or super_admin role
 * Uses server-side verification through user_roles table
 */
export function useUserRole(): UserRoleResult {
  const { effectiveOrgId, isLoading: orgLoading } = useOrgContext();

  const { data, isLoading } = useQuery({
    queryKey: ["userRole", effectiveOrgId],
    queryFn: async () => {
      if (!effectiveOrgId) {
        return { isAdmin: false, isSuperAdmin: false, isSalesManager: false, isViewer: false };
      }

      const { data: { user } } = await supabase.auth.getUser();
      if (!user) {
        return { isAdmin: false, isSuperAdmin: false, isSalesManager: false, isViewer: false };
      }

      const { data: roles, error } = await supabase
        .from("user_roles")
        .select("role")
        .eq("user_id", user.id)
        .eq("org_id", effectiveOrgId)
        .in("role", ["admin", "super_admin", "sales_manager", "dashboard_viewer"] as never[]);

      if (error) {
        console.error("[useUserRole] Error fetching roles:", error);
        return { isAdmin: false, isSuperAdmin: false, isSalesManager: false, isViewer: false };
      }

      const isAdmin = roles?.some((r) => r.role === "admin") || false;
      const isSuperAdmin = roles?.some((r) => r.role === "super_admin") || false;

      const isSalesManager = roles?.some((r) => r.role === "sales_manager") || false;

      // View-only team dashboard: set in the View Controller (team members chosen), or the old role.
      const { count: scopeCount } = await supabase.from("viewer_scope" as never)
        .select("user_id", { count: "exact", head: true }).eq("viewer_id", user.id);
      const isViewer = roles?.some((r) => (r.role as string) === "dashboard_viewer") || (scopeCount ?? 0) > 0;

      return { isAdmin, isSuperAdmin, isSalesManager, isViewer };
    },
    enabled: !!effectiveOrgId && !orgLoading,
    staleTime: 5 * 60 * 1000, // Cache for 5 minutes
  });

  return {
    isAdmin: data?.isAdmin || false,
    isSuperAdmin: data?.isSuperAdmin || false,
    isSalesManager: data?.isSalesManager || false,
    isViewer: data?.isViewer || false,
    loading: isLoading || orgLoading,
  };
}
