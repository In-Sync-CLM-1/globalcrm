import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { format, parseISO, subDays } from "date-fns";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthProvider";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { dubaiDay, fmtTime, fmtWorked, resultText, useAttendanceAction, useAttendanceDays } from "./ajimosAttendance";

interface Asked { id: string; attendance_date: string; status: string; rejection_reason: string | null }

/** The person's own last 31 days, and the form that asks the reporting manager for regularization. */
export function MyAttendanceDialog({ onClose }: { onClose: () => void }) {
  const { user } = useAuth();
  const today = dubaiDay(new Date());
  const first = format(subDays(parseISO(today), 31), "yyyy-MM-dd");
  const days = useAttendanceDays(first, today, user?.id ?? null, !!user?.id);
  const asked = useQuery({
    queryKey: ["ajimos-attendance", "asked", user?.id],
    queryFn: async (): Promise<Asked[]> => {
      const { data, error } = await supabase.from("attendance_regularizations" as never)
        .select("id, attendance_date, status, rejection_reason").eq("user_id", user!.id).gte("attendance_date", first).order("created_at", { ascending: false });
      if (error) throw error;
      return (data ?? []) as unknown as Asked[];
    },
    enabled: !!user?.id,
  });
  const { busy, run, call } = useAttendanceAction();
  const [date, setDate] = useState<string | null>(null);
  const [reason, setReason] = useState("");

  const latest = (d: string) => asked.data?.find((a) => a.attendance_date === d);
  const askedText = (a: Asked) => a.status === "pending" ? "Waiting for approval" : a.status === "rejected" ? `Rejected${a.rejection_reason ? `: ${a.rejection_reason}` : ""}` : "Approved";
  // Requests for days on which the person never signed in.
  const noRecord = (asked.data ?? []).filter((a) => a.status !== "approved" && !(days.data ?? []).some((d) => d.date === a.attendance_date));

  const send = async () => {
    if (await run(() => call("ajimos_ask_regularization", { _date: date, _reason: reason }), "Sent to your reporting manager")) { setDate(null); setReason(""); }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>My attendance</DialogTitle>
          <DialogDescription>8 hours make a day Present. Break is not counted.</DialogDescription>
        </DialogHeader>

        {date === null ? (
          <Button variant="outline" size="sm" className="w-fit" onClick={() => setDate("")}>Ask for regularization</Button>
        ) : (
          <form className="space-y-3 rounded-lg border p-3" onSubmit={(e) => { e.preventDefault(); void send(); }}>
            <div className="space-y-1">
              <Label htmlFor="reg-date">Date</Label>
              <Input id="reg-date" type="date" className="w-44" required min={first} max={today} value={date} onChange={(e) => setDate(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="reg-reason">Reason</Label>
              <Textarea id="reg-reason" required minLength={5} maxLength={500} rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
            </div>
            <div className="flex gap-2">
              <Button type="submit" size="sm" disabled={busy || !date || reason.trim().length < 5}>Send to manager</Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => { setDate(null); setReason(""); }}>Cancel</Button>
            </div>
          </form>
        )}

        <Table>
          <TableHeader><TableRow><TableHead>Date</TableHead><TableHead>In</TableHead><TableHead>Off</TableHead><TableHead>Hours</TableHead><TableHead>Break</TableHead><TableHead>Result</TableHead></TableRow></TableHeader>
          <TableBody>
            {noRecord.map((a) => (
              <TableRow key={a.id}>
                <TableCell className="whitespace-nowrap">{format(parseISO(a.attendance_date), "EEE d MMM")}</TableCell>
                <TableCell colSpan={4} className="text-muted-foreground">Not signed in</TableCell>
                <TableCell>Absent<p className="text-xs text-muted-foreground">{askedText(a)}</p></TableCell>
              </TableRow>
            ))}
            {(days.data ?? []).map((d) => {
              const a = latest(d.date);
              return (
                <TableRow key={d.record_id}>
                  <TableCell className="whitespace-nowrap">{format(parseISO(d.date), "EEE d MMM")}</TableCell>
                  <TableCell className="whitespace-nowrap tabular-nums">{fmtTime(d.sign_in_time)}</TableCell>
                  <TableCell className="whitespace-nowrap tabular-nums">{fmtTime(d.sign_out_time)}</TableCell>
                  <TableCell className="whitespace-nowrap tabular-nums">{d.has_hours && !d.no_sign_off ? fmtWorked(d.counted_secs) : "—"}</TableCell>
                  <TableCell className="whitespace-nowrap tabular-nums">{d.has_hours ? fmtWorked(d.break_secs) : "—"}</TableCell>
                  <TableCell>
                    {resultText(d)}
                    {a && a.status !== "approved" && <p className="text-xs text-muted-foreground">{askedText(a)}</p>}
                    {d.result === "absent" && a?.status !== "pending" && (
                      <button type="button" className="block text-xs text-primary underline" onClick={() => setDate(d.date)}>Ask for regularization</button>
                    )}
                  </TableCell>
                </TableRow>
              );
            })}
            {days.isSuccess && !days.data.length && !noRecord.length && <TableRow><TableCell colSpan={6} className="py-6 text-center text-muted-foreground">No attendance yet.</TableCell></TableRow>}
            {days.isLoading && <TableRow><TableCell colSpan={6} className="py-6 text-center text-muted-foreground">Loading…</TableCell></TableRow>}
            {days.isError && <TableRow><TableCell colSpan={6} className="py-6 text-center text-muted-foreground">Attendance could not be loaded.</TableCell></TableRow>}
          </TableBody>
        </Table>
      </DialogContent>
    </Dialog>
  );
}
