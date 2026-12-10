import type { ReactNode } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useGamingAccess } from "@/hooks/useGamingAccess";
import { SignInButton } from "@/components/Gaming/attendance/AttendanceBox";
import { useMyAttendance } from "@/components/Gaming/attendance/ajimosAttendance";
import { Button } from "@/components/ui/button";

/**
 * Ajimos: everyone except James signs in (location only) before the CRM opens, once a day.
 * Every other organisation passes straight through. If attendance cannot be read, the CRM opens.
 */
export function DailySignInGate({ children }: { children: ReactNode }) {
  const { isGaming } = useGamingAccess();
  const me = useMyAttendance(isGaming);
  if (!isGaming || me.isError || (me.data && (!me.data.required || me.data.day))) return <>{children}</>;
  if (!me.data) {
    return <div className="flex justify-center py-16"><div className="h-8 w-8 animate-spin rounded-full border-b-2 border-primary" /></div>;
  }
  return (
    <div className="mx-auto max-w-sm space-y-4 py-16 text-center">
      <div className="space-y-1">
        <h2 className="text-lg font-semibold">Sign in for today</h2>
        <p className="text-sm text-muted-foreground">Your hours start when you sign in. Your location is recorded.</p>
      </div>
      <SignInButton className="h-10 w-full" />
      <Button variant="ghost" size="sm" onClick={() => supabase.auth.signOut().then(() => (window.location.href = "/"))}>Log out</Button>
    </div>
  );
}
