import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useOrgContext } from "@/hooks/useOrgContext";
import { useUserRole } from "@/hooks/useUserRole";

/** Menu items the View Controller can never switch off. */
export const ALWAYS_VISIBLE = new Set(["/dashboard", "/platform-admin", "/view-controller"]);

/**
 * The side-menu items an admin has switched off for the signed-in user (View Controller).
 * Admins always see everything. While loading, nothing is hidden.
 */
export function useViewPermissions() {
  const { effectiveOrgId, isPlatformAdmin } = useOrgContext();
  const { isAdmin, isSuperAdmin, loading: roleLoading } = useUserRole();
  const exempt = !!(isAdmin || isSuperAdmin || isPlatformAdmin);
  const { data: blocked } = useQuery({
    queryKey: ["my-view-permissions", effectiveOrgId],
    queryFn: async () => {
      const { data: auth } = await supabase.auth.getUser();
      if (!auth.user || !effectiveOrgId) return new Set<string>();
      const { data, error } = await supabase
        .from("user_view_permissions" as never)
        .select("item_path")
        .eq("org_id", effectiveOrgId)
        .eq("user_id", auth.user.id)
        .eq("can_view", false);
      if (error) return new Set<string>();
      return new Set(((data ?? []) as { item_path: string }[]).map((r) => r.item_path));
    },
    enabled: !!effectiveOrgId && !exempt && !roleLoading,
    staleTime: 60_000,
  });
  const isBlocked = (path: string) => !exempt && !ALWAYS_VISIBLE.has(path) && !!blocked?.has(path);
  return { isBlocked };
}
