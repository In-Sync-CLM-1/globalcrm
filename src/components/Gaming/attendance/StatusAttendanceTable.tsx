import { format, parseISO } from "date-fns";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHeader, TableRow } from "@/components/ui/table";
import { useUrlState } from "@/hooks/useUrlState";
import { exportToCSV, type ExportColumn } from "@/utils/exportUtils";
import { CELL, NUM, Person, ROW, TH, TableCard } from "../GamingTable";
import { fmtTime, fmtWorked, resultText, type StatusDay } from "./ajimosAttendance";

/** One person on one day. No `rec` = they did not sign in. `off` = weekly off or holiday. */
export interface ReportDay { userId: string; name: string; date: string; off: boolean; today: boolean; rec?: StatusDay }

const MEASURES = [["online_secs", "Online"], ["manual_secs", "Manual calling"], ["meeting_secs", "Meeting"], ["break_secs", "Break"], ["counted_secs", "Counted hours"]] as const;
type Secs = Record<(typeof MEASURES)[number][0], number>;

const dayResult = (d: ReportDay) => (d.rec ? resultText(d.rec) : d.today ? "Not signed in yet" : "Absent (not signed in)");
export const isPresent = (d: ReportDay) => d.rec?.result === "present";
export const isAbsent = (d: ReportDay) => !d.off && !isPresent(d) && d.rec?.result !== "in_progress" && d.rec?.result !== "half_day" && (!!d.rec || !d.today);
const sum = (list: ReportDay[]) => ({
  signedIn: list.filter((d) => d.rec?.sign_in_time).length,
  present: list.filter(isPresent).length,
  absent: list.filter(isAbsent).length,
  ...(Object.fromEntries(MEASURES.map(([k]) => [k, list.reduce((a, d) => a + (d.rec?.[k] ?? 0), 0)])) as Secs),
});
const Time = ({ v, bold }: { v: number; bold?: boolean }) =>
  v >= 60 ? <span className={`whitespace-nowrap ${bold ? "font-semibold" : ""}`}>{fmtWorked(v)}</span> : <span className="text-muted-foreground/50">–</span>;

/** Attendance report: time in each status, day by day or totalled for the month; both can be downloaded. */
export function StatusAttendanceTable({ days, monthKey, monthLabel, loading, failed }: {
  days: ReportDay[]; monthKey: string; monthLabel: string; loading: boolean; failed: boolean;
}) {
  const [view, setView] = useUrlState<"day" | "month">("view", "day");
  const [person, setPerson] = useUrlState("person", "all");
  const people = [...new Map(days.map((d) => [d.userId, d.name]))].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
  const chosen = people.some((p) => p.id === person) ? person : "all";
  const shown = days.filter((d) => chosen === "all" || d.userId === chosen).sort((a, b) => b.date.localeCompare(a.date) || a.name.localeCompare(b.name));
  const months = people.filter((p) => chosen === "all" || p.id === chosen).map((p) => ({ ...p, ...sum(shown.filter((d) => d.userId === p.id)) }));
  const total = sum(shown);
  const monthly = view === "month";

  const download = () => {
    const times: ExportColumn[] = MEASURES.map(([k, label]) => ({ key: k, label }));
    const clock = (s: Secs) => Object.fromEntries(MEASURES.map(([k]) => [k, fmtWorked(s[k])]));
    if (monthly) {
      exportToCSV([...months, { name: "Total", ...total }].map((m) => ({ ...m, month: monthLabel, ...clock(m) })), [
        { key: "name", label: "Employee" }, { key: "month", label: "Month" }, { key: "signedIn", label: "Days signed in" },
        { key: "present", label: "Present" }, { key: "absent", label: "Absent" }, ...times,
      ], `attendance-by-status-monthwise-${monthKey}`);
      return;
    }
    const at = (iso?: string | null) => (iso ? fmtTime(iso) : "");
    exportToCSV(shown.map((d) => ({ ...d, day: format(parseISO(d.date), "EEEE"), in: at(d.rec?.sign_in_time), out: at(d.rec?.sign_out_time), result: dayResult(d), ...(d.rec?.has_hours ? clock(d.rec) : {}) })), [
      { key: "date", label: "Date" }, { key: "day", label: "Day" }, { key: "name", label: "Employee" }, { key: "in", label: "Sign in (Dubai)" },
      { key: "out", label: "Sign off (Dubai)" }, ...times, { key: "result", label: "Attendance" },
    ], `attendance-by-status-daywise-${monthKey}`);
  };

  const span = monthly ? 9 : 10;
  const note = loading ? "Loading…" : failed ? "Attendance could not be loaded. Please refresh the page." : !shown.length ? "No attendance in this month." : null;
  return (
    <TableCard
      title={`Attendance by status, ${monthLabel}`}
      subtitle="Counted hours = Online + Manual calling + Meeting, at most 8 a day; Break does not count. Times by status start from 11 Dec 2026. Dubai time."
      action={
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border bg-muted/40 p-1 text-sm" role="group" aria-label="View">
            {(["day", "month"] as const).map((v) => (
              <button key={v} type="button" onClick={() => setView(v)} aria-pressed={monthly === (v === "month")}
                className={`rounded-md px-3 py-1 font-medium transition-colors ${monthly === (v === "month") ? "bg-primary text-primary-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"}`}>
                {v === "day" ? "Day-wise" : "Month-wise"}
              </button>
            ))}
          </div>
          <Select value={chosen} onValueChange={setPerson}>
            <SelectTrigger className="h-9 w-44" aria-label="Employee"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All employees</SelectItem>
              {people.map((p) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}
            </SelectContent>
          </Select>
          <Button variant="outline" size="sm" className="h-9" onClick={download} disabled={!!note}><Download className="mr-2 h-4 w-4" />Download</Button>
        </div>
      }
    >
      <Table>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            {monthly ? <><TH>Employee</TH><TH right>Signed in</TH><TH right>Present</TH><TH right>Absent</TH></> : <><TH>Date</TH><TH>Employee</TH><TH right>Sign in</TH><TH right>Sign off</TH></>}
            {MEASURES.map(([k, label]) => <TH key={k} right>{label}</TH>)}
            {!monthly && <TH>Attendance</TH>}
          </TableRow>
        </TableHeader>
        <TableBody>
          {note ? (
            <TableRow><TableCell colSpan={span} className="py-8 text-center text-muted-foreground">{note}</TableCell></TableRow>
          ) : monthly ? (
            <>
              {months.map((m) => (
                <TableRow key={m.id} className={ROW}>
                  <TableCell className={CELL}><Person name={m.name} /></TableCell>
                  <TableCell className={NUM}>{m.signedIn}</TableCell>
                  <TableCell className={`${NUM} font-semibold text-emerald-700`}>{m.present}</TableCell>
                  <TableCell className={`${NUM} font-semibold text-rose-700`}>{m.absent}</TableCell>
                  {MEASURES.map(([k]) => <TableCell key={k} className={NUM}><Time v={m[k]} bold={k === "counted_secs"} /></TableCell>)}
                </TableRow>
              ))}
              {months.length > 1 && (
                <TableRow className="border-t-2 bg-muted/40 font-semibold">
                  <TableCell className={CELL}>Total</TableCell>
                  <TableCell className={NUM}>{total.signedIn}</TableCell><TableCell className={NUM}>{total.present}</TableCell><TableCell className={NUM}>{total.absent}</TableCell>
                  {MEASURES.map(([k]) => <TableCell key={k} className={NUM}><Time v={total[k]} bold /></TableCell>)}
                </TableRow>
              )}
            </>
          ) : shown.map((d) => (
            <TableRow key={`${d.userId}-${d.date}`} className={ROW}>
              <TableCell className={`${CELL} whitespace-nowrap`}>{format(parseISO(d.date), "EEE, d MMM")}</TableCell>
              <TableCell className={CELL}><Person name={d.name} /></TableCell>
              <TableCell className={`${NUM} whitespace-nowrap`}>{fmtTime(d.rec?.sign_in_time)}</TableCell>
              <TableCell className={`${NUM} whitespace-nowrap`}>{fmtTime(d.rec?.sign_out_time)}</TableCell>
              {MEASURES.map(([k]) => <TableCell key={k} className={NUM}><Time v={d.rec?.[k] ?? 0} bold={k === "counted_secs"} /></TableCell>)}
              <TableCell className={`${CELL} whitespace-nowrap ${isPresent(d) ? "text-emerald-700" : isAbsent(d) ? "text-rose-700" : "text-muted-foreground"}`}>{dayResult(d)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableCard>
  );
}
