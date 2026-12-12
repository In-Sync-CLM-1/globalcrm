import { useState } from "react";
import { Check, ChevronDown, Clock, Loader2, LogOut, Users } from "lucide-react";
import { useAuth } from "@/contexts/AuthProvider";
import { Button, buttonVariants } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  STATUSES, TARGET_SECS, fmtTime, fmtWorked, resultText, signInForTheDay, statusOf, useAttendanceAction, useCounted, useMyAttendance,
} from "./ajimosAttendance";
import { MyAttendanceDialog } from "./MyAttendanceDialog";
import { TeamAttendanceDialog } from "./TeamAttendanceDialog";

export function SignInButton({ className }: { className?: string }) {
  const { user } = useAuth();
  const { busy, run } = useAttendanceAction();
  return (
    <Button size="sm" className={className} disabled={busy || !user} onClick={() => run(() => signInForTheDay(user!.id), "You are signed in")}>
      {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Clock className="mr-2 h-4 w-4" />}
      {busy ? "Checking your location…" : "Sign in"}
    </Button>
  );
}

const LINK = "text-xs text-sidebar-foreground/80 underline-offset-2 hover:text-sidebar-primary hover:underline";

/** Ajimos: attendance under the name in the left menu. Sign in, login time, hours so far, status and sign off. */
export function AttendanceBox() {
  const me = useMyAttendance(true);
  const { busy, run, call } = useAttendanceAction();
  const [asking, setAsking] = useState(false);
  const [sure, setSure] = useState(false);
  const [mine, setMine] = useState(false);
  const [team, setTeam] = useState(false);
  const day = me.data?.day ?? null;
  const counted = useCounted(day, me.dataUpdatedAt);
  if (!me.data || (!me.data.required && !me.data.manager)) return null;

  const current = statusOf(day?.current_status);
  const { required, manager, pending } = me.data;

  return (
    <div className="mt-2 w-full space-y-1.5 text-center">
      {required && !day && <SignInButton className="h-8 w-full" />}

      {required && day && current && (
        <>
          <div className="flex gap-1.5">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button type="button" disabled={busy} aria-label={`Status: ${current.label}. Change status`}
                  className="flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-md border border-sidebar-border px-2 text-xs font-medium text-sidebar-foreground hover:bg-sidebar-accent disabled:opacity-60">
                  <span className={`h-2 w-2 shrink-0 rounded-full ${current.dot}`} />
                  <span className="truncate">{current.label}</span>
                  <ChevronDown size={12} className="ml-auto shrink-0 text-sidebar-muted" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-48">
                {STATUSES.map((s) => (
                  <DropdownMenuItem key={s.value} onSelect={() => run(() => call("ajimos_set_status", { _status: s.value }))}>
                    <span className={`mr-2 h-2 w-2 rounded-full ${s.dot}`} />{s.label}
                    {s.value === current.value && <Check className="ml-auto h-4 w-4" />}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
            <button type="button" disabled={busy} onClick={() => { setSure(false); setAsking(true); }}
              className="flex h-8 shrink-0 items-center gap-1 rounded-md border border-sidebar-border px-2 text-xs font-medium text-sidebar-foreground hover:bg-sidebar-accent disabled:opacity-60">
              <LogOut size={12} />Sign off
            </button>
          </div>
          <p className="text-xs tabular-nums text-sidebar-foreground/80">In {fmtTime(day.sign_in_time)} · {fmtWorked(counted)} of 8h</p>
        </>
      )}

      {required && day && !current && (
        <p className="text-xs tabular-nums text-sidebar-foreground/80">
          In {fmtTime(day.sign_in_time)}
          {day.sign_out_time && <> · Off {fmtTime(day.sign_out_time)}</>}
          {day.has_hours && <><br />{fmtWorked(day.counted_secs)} · {resultText(day)}</>}
        </p>
      )}

      <div className="flex items-center justify-center gap-3">
        {required && <button type="button" className={LINK} onClick={() => setMine(true)}>My attendance</button>}
        {manager && (
          <button type="button" className={`${LINK} inline-flex items-center gap-1`} onClick={() => setTeam(true)}>
            <Users size={12} />Team
            {pending > 0 && <span aria-label={`${pending} waiting for approval`} className="rounded-full bg-destructive px-1.5 text-[10px] font-bold text-destructive-foreground">{pending}</span>}
          </button>
        )}
      </div>

      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Sign off for the day?</AlertDialogTitle>
            <AlertDialogDescription>
              {counted >= TARGET_SECS
                ? "You have completed 8 hours. The day will be marked Present."
                : `You have completed ${fmtWorked(counted)} of 8 hours. The day will be marked Absent, and you can then ask for regularization.`}
              {" "}You cannot sign in again for the same day.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <label className="flex cursor-pointer items-center gap-2 rounded-md border p-3 text-sm font-medium">
            <Checkbox checked={sure} onCheckedChange={(v) => setSure(v === true)} />
            Yes, I am done for the day
          </label>
          <AlertDialogFooter>
            <AlertDialogCancel autoFocus>Keep working</AlertDialogCancel>
            <AlertDialogAction disabled={!sure} className={buttonVariants({ variant: "destructive" })}
              onClick={() => run(() => call("ajimos_sign_off"), "You are signed off")}>Sign off</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {mine && <MyAttendanceDialog onClose={() => setMine(false)} />}
      {team && <TeamAttendanceDialog onClose={() => setTeam(false)} />}
    </div>
  );
}
