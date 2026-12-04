import { useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useGamingAccess } from "@/hooks/useGamingAccess";
import { AttendanceCapture } from "./AttendanceCapture";
import { Button } from "@/components/ui/button";

const todayLocal = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/**
 * Ajimos: everyone except admins checks in (location only, no photo) before the CRM opens,
 * once a day. Every other organisation passes straight through.
 */
export function DailySignInGate({ children }: { children: ReactNode }) {
  const { isGaming, masked } = useGamingAccess(); // masked = Ajimos and not an admin
  const required = isGaming && masked;
  const queryClient = useQueryClient();
  const [attempt, setAttempt] = useState(0);
  const today = todayLocal();

  const { data: user } = useQuery({
    queryKey: ["user"],
    queryFn: async () => (await supabase.auth.getUser()).data.user,
    enabled: required,
  });

  const { data: signedIn, isLoading } = useQuery({
    queryKey: ["attendance-today", user?.id, "gate", today],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("attendance_records")
        .select("id")
        .eq("user_id", user!.id)
        .eq("date", today)
        .maybeSingle();
      if (error) throw error;
      return !!data;
    },
    enabled: required && !!user?.id,
  });

  if (!required) return <>{children}</>;
  if (!user || isLoading) {
    return <div className="flex justify-center py-16"><div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary" /></div>;
  }
  if (signedIn) return <>{children}</>;

  return (
    <div className="p-4 md:p-8 space-y-4">
      <div className="max-w-2xl mx-auto text-center space-y-1">
        <h2 className="text-lg font-semibold">Check in for today</h2>
        <p className="text-sm text-muted-foreground">Mark your attendance to start work. This is needed once every day.</p>
      </div>
      <AttendanceCapture
        key={attempt}
        type="sign_in"
        userId={user.id}
        withPhoto={false}
        onComplete={() => {
          queryClient.invalidateQueries({ queryKey: ["attendance-today"] });
          queryClient.invalidateQueries({ queryKey: ["attendance-monthly"] });
        }}
        onCancel={() => setAttempt((a) => a + 1)}
      />
      <div className="text-center">
        <Button variant="ghost" size="sm" onClick={() => supabase.auth.signOut().then(() => (window.location.href = "/"))}>
          Log out
        </Button>
      </div>
    </div>
  );
}
