import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthProvider";
import { DUBAI } from "@/lib/orgTimeZone";
import { AJIMOS_ORG_ID } from "../gamingStats";

export type WorkStatus = "online" | "manual_calling" | "meeting" | "break";
/** Every status except Break counts towards the 8 hours. Nothing changes a status except the person. */
export const STATUSES: { value: WorkStatus; label: string; dot: string }[] = [
  { value: "online", label: "Online", dot: "bg-emerald-500" },
  { value: "manual_calling", label: "Manual calling", dot: "bg-sky-500" },
  { value: "meeting", label: "Meeting", dot: "bg-violet-500" },
  { value: "break", label: "Break", dot: "bg-amber-500" },
];
export const statusOf = (v: string | null | undefined) => STATUSES.find((s) => s.value === v);
export const TARGET_SECS = 8 * 3600;

export interface AttendanceDay {
  record_id: string; user_id: string; name: string; date: string;
  sign_in_time: string | null; sign_out_time: string | null;
  counted_secs: number; break_secs: number;
  current_status: WorkStatus | null; since: string | null;
  result: "in_progress" | "present" | "absent" | string;
  regularized: boolean; no_sign_off: boolean;
  /** False for days before counted hours began (10 Dec 2026). */
  has_hours: boolean;
}
interface MyAttendance { required: boolean; manager: boolean; pending: number; day: AttendanceDay | null }

const call = async <T,>(fn: string, args: Record<string, unknown> = {}): Promise<T> => {
  const { data, error } = await supabase.rpc(fn as never, args as never);
  if (error) throw error;
  return data as T;
};

export function useMyAttendance(enabled: boolean) {
  const { user } = useAuth();
  return useQuery({
    queryKey: ["ajimos-attendance", "me", user?.id],
    queryFn: () => call<MyAttendance>("ajimos_my_attendance"),
    enabled: enabled && !!user?.id,
    staleTime: 60_000,
    refetchInterval: 120_000,
    retry: 1,
  });
}

/** Days in a range that the signed-in person may see. */
export function useAttendanceDays(from: string, to: string, userId: string | null, enabled = true) {
  return useQuery({
    queryKey: ["ajimos-attendance", "days", from, to, userId ?? "all"],
    queryFn: () => call<AttendanceDay[]>("ajimos_attendance", { _from: from, _to: to, _user: userId }),
    enabled,
  });
}

/** A day with the time spent in each status, for the Attendance report. */
export type StatusDay = Pick<AttendanceDay, "user_id" | "date" | "sign_in_time" | "sign_out_time" | "break_secs" | "counted_secs" | "result" | "regularized" | "no_sign_off" | "has_hours">
  & { online_secs: number; manual_secs: number; meeting_secs: number };
export function useStatusDays(from: string, to: string, enabled: boolean) {
  return useQuery({
    queryKey: ["ajimos-attendance", "by-status", from, to],
    queryFn: () => call<StatusDay[]>("ajimos_attendance_by_status", { _from: from, _to: to }),
    enabled,
    refetchInterval: 60_000,
  });
}

export interface TeamAttendance {
  people: { user_id: string; name: string; day: AttendanceDay | null }[];
  requests: { id: string; name: string; date: string; reason: string; asked_at: string; day: AttendanceDay | null }[];
}
export function useTeamAttendance(enabled: boolean) {
  return useQuery({
    queryKey: ["ajimos-attendance", "team"],
    queryFn: () => call<TeamAttendance>("ajimos_attendance_team"),
    enabled,
    refetchInterval: 30_000,
  });
}

/** Runs an attendance action, shows why it was refused, and refreshes every attendance figure. */
export function useAttendanceAction() {
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const run = async (action: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    try {
      await action();
      if (done) toast.success(done);
      return true;
    } catch (e) {
      toast.error((e as { message?: string })?.message || "That did not work. Please try again.");
      return false;
    } finally {
      await client.invalidateQueries({ queryKey: ["ajimos-attendance"] });
      setBusy(false);
    }
  };
  return { busy, run, call };
}

const position = (precise: boolean) => new Promise<GeolocationPosition>((resolve, reject) => {
  if (!navigator.geolocation) { reject(new Error("This browser cannot share its location.")); return; }
  navigator.geolocation.getCurrentPosition(resolve, reject, { enableHighAccuracy: precise, timeout: 12_000, maximumAge: precise ? 0 : 60_000 });
});

/** Signs the person in with their location. The server sets the time and the date. */
export async function signInForTheDay(userId: string) {
  let at: GeolocationPosition;
  try {
    at = await position(true).catch((e) => { if (e?.code === 1) throw e; return position(false); });
  } catch (e) {
    const code = (e as GeolocationPositionError)?.code;
    throw new Error(code === 1 ? "Please allow location for this site in your browser, then press Sign in again."
      : code ? "Your location could not be found. Please press Sign in again." : (e as Error).message);
  }
  const { latitude, longitude, accuracy } = at.coords;
  let place: { city?: string; state?: string } = {};
  try {
    const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=json&lat=${latitude}&lon=${longitude}&zoom=10`, { signal: AbortSignal.timeout(4000) });
    const { address } = await r.json();
    place = { city: address?.city || address?.town || address?.village, state: address?.state };
  } catch { /* the place name is optional */ }
  const now = new Date();
  const { error } = await supabase.from("attendance_records").insert({
    org_id: AJIMOS_ORG_ID, user_id: userId, date: dubaiDay(now), sign_in_time: now.toISOString(),
    location_lat: latitude, location_lng: longitude, sign_in_location_accuracy: accuracy,
    sign_in_location_city: place.city ?? null, sign_in_location_state: place.state ?? null,
    sign_in_device_info: { userAgent: navigator.userAgent, screenWidth: window.screen.width, screenHeight: window.screen.height },
  } as never);
  if (error) throw error;
}

export const dubaiDay = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: DUBAI });

/** Seconds as "7h 59m", always rounded down so 8h 00m is never shown early. */
export const fmtWorked = (secs: number) => `${Math.floor(secs / 3600)}h ${String(Math.floor((secs % 3600) / 60)).padStart(2, "0")}m`;
export const fmtTime = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: DUBAI }) : "—";

export const resultText = (d: Pick<AttendanceDay, "result" | "regularized" | "no_sign_off">) =>
  d.result === "in_progress" ? "In progress"
    : d.result === "present" ? (d.regularized ? "Present (regularized)" : "Present")
      : d.result === "half_day" ? "Half day"
        : d.no_sign_off ? "Absent (no sign-off)" : "Absent";

/** Counted seconds that keep moving between refreshes; stops on Break and at 8 hours. */
export function useCounted(day: AttendanceDay | null | undefined, fetchedAt: number) {
  const [now, setNow] = useState(() => Date.now());
  const running = !!day?.current_status && day.current_status !== "break";
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(t);
  }, [running, fetchedAt]);
  if (!day) return 0;
  return running ? Math.min(TARGET_SECS, day.counted_secs + Math.max(0, (now - fetchedAt) / 1000)) : day.counted_secs;
}
