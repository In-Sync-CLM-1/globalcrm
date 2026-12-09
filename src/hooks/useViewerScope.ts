import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useUserRole } from "@/hooks/useUserRole";

/** For a Dashboard viewer: the users an admin chose for them. Null for everyone else (no limit). */
export function useViewerScope(): Set<string> | null {
  const { isViewer } = useUserRole();
  const { data } = useQuery({
    queryKey: ["viewer-scope"],
    queryFn: async () => {
      const { data: auth } = await supabase.auth.getUser();
      const { data: rows } = await supabase.from("viewer_scope" as never).select("user_id").eq("viewer_id", auth.user?.id ?? "");
      return new Set(((rows ?? []) as { user_id: string }[]).map((r) => r.user_id));
    },
    enabled: isViewer,
    staleTime: 60_000,
  });
  if (!isViewer) return null;
  return data ?? new Set<string>();
}
