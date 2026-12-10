import type { ReactNode } from "react";
import { Navigate } from "react-router-dom";
import { useGamingAccess } from "@/hooks/useGamingAccess";

/** Ajimos attendance lives under the name in the left menu, so the older attendance pages are closed to it. */
export function NotForAjimos({ children }: { children: ReactNode }) {
  const { isGaming } = useGamingAccess();
  return isGaming ? <Navigate to="/dashboard" replace /> : <>{children}</>;
}
