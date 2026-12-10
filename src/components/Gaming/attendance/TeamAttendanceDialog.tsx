import { useState } from "react";
import { format, parseISO } from "date-fns";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fmtTime, fmtWorked, resultText, statusOf, useAttendanceAction, useTeamAttendance, type TeamAttendance } from "./ajimosAttendance";

function Request({ r }: { r: TeamAttendance["requests"][number] }) {
  const { busy, run, call } = useAttendanceAction();
  const [note, setNote] = useState("");
  const decide = (ok: boolean) => run(() => call("ajimos_decide_regularization", { _id: r.id, _approve: ok, _note: note }), ok ? "Approved: the day is Present" : "Rejected: the day stays Absent");
  return (
    <li className="space-y-2 rounded-lg border p-3 text-sm">
      <p><span className="font-medium">{r.name}</span> · {format(parseISO(r.date), "EEE d MMM")}</p>
      <p className="text-muted-foreground">
        {r.day?.sign_in_time
          ? <>In {fmtTime(r.day.sign_in_time)} · {r.day.no_sign_off ? "No sign-off" : <>Off {fmtTime(r.day.sign_out_time)} · {fmtWorked(r.day.counted_secs)} counted</>} · Break {fmtWorked(r.day.break_secs)}</>
          : "Not signed in that day"}
      </p>
      <p className="whitespace-pre-wrap break-words">{r.reason}</p>
      <div className="flex flex-wrap gap-2">
        <Input aria-label="Note if rejecting" placeholder="Note if rejecting (optional)" className="h-9 min-w-0 flex-1 basis-40" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
        <Button size="sm" disabled={busy} onClick={() => decide(true)}>Approve</Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => decide(false)}>Reject</Button>
      </div>
    </li>
  );
}

/** Managers: where everyone stands now, and the regularization requests waiting for them. Nothing here can be edited. */
export function TeamAttendanceDialog({ onClose }: { onClose: () => void }) {
  const team = useTeamAttendance(true);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Team attendance</DialogTitle>
          <DialogDescription>Today, as it stands now. Past days are in the Day-wise calling report.</DialogDescription>
        </DialogHeader>
        {!!team.data?.requests.length && (
          <section className="space-y-2">
            <h3 className="text-sm font-semibold">Regularization requests</h3>
            <ul className="space-y-2">{team.data.requests.map((r) => <Request key={r.id} r={r} />)}</ul>
          </section>
        )}
        <Table>
          <TableHeader><TableRow><TableHead>Name</TableHead><TableHead>Status</TableHead><TableHead>In</TableHead><TableHead>Hours</TableHead><TableHead>Break</TableHead></TableRow></TableHeader>
          <TableBody>
            {(team.data?.people ?? []).map(({ user_id, name, day }) => {
              const s = statusOf(day?.current_status);
              return (
                <TableRow key={user_id}>
                  <TableCell className="font-medium">{name}</TableCell>
                  <TableCell>
                    {s ? <span className="inline-flex items-center gap-2"><span className={`h-2 w-2 shrink-0 rounded-full ${s.dot}`} />{s.label} <span className="text-xs text-muted-foreground">since {fmtTime(day!.since)}</span></span>
                      : day?.sign_out_time ? `Signed off ${fmtTime(day.sign_out_time)} · ${resultText(day)}`
                        : day ? "Signed in" : <span className="text-muted-foreground">Not signed in</span>}
                  </TableCell>
                  <TableCell className="whitespace-nowrap tabular-nums">{fmtTime(day?.sign_in_time)}</TableCell>
                  <TableCell className="whitespace-nowrap tabular-nums">{day?.has_hours ? fmtWorked(day.counted_secs) : "—"}</TableCell>
                  <TableCell className="whitespace-nowrap tabular-nums">{day?.has_hours ? fmtWorked(day.break_secs) : "—"}</TableCell>
                </TableRow>
              );
            })}
            {team.isLoading && <TableRow><TableCell colSpan={5} className="py-6 text-center text-muted-foreground">Loading…</TableCell></TableRow>}
            {team.isError && <TableRow><TableCell colSpan={5} className="py-6 text-center text-muted-foreground">Attendance could not be loaded.</TableCell></TableRow>}
          </TableBody>
        </Table>
      </DialogContent>
    </Dialog>
  );
}
