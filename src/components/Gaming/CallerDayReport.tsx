import { Fragment } from "react";
import { format, parseISO } from "date-fns";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHeader, TableRow } from "@/components/ui/table";
import { useUrlState } from "@/hooks/useUrlState";
import { exportToCSV, type ExportColumn } from "@/utils/exportUtils";
import { fmtWorked, resultText, type AttendanceDay } from "./attendance/ajimosAttendance";
import { CELL, Fig, NUM, Person, ROW, TH, TableCard } from "./GamingTable";
import { fmtClock, type Caller, type DayOutcomes, type DayStat } from "./gamingStats";


const MEASURES = [
  { key: "total", label: "Total" },
  { key: "new_dials", label: "New dials" },
  { key: "connected", label: "Connected" },
  { key: "interested", label: "Interested" },
  { key: "follow_up", label: "Follow-up" },
  { key: "registered", label: "Registered" },
  { key: "activated", label: "Activated" },
  { key: "not_interested", label: "Not interested" },
] as const;
type Figures = Record<(typeof MEASURES)[number]["key"], number>;
interface Line { day: string; figures: Figures; att?: AttendanceDay }

const sumLines = (lines: Line[]): Figures =>
  Object.fromEntries(MEASURES.map((m) => [m.key, lines.reduce((t, l) => t + l.figures[m.key], 0)])) as Figures;
const attSecs = (lines: Line[]) => lines.reduce((t, l) => t + workedSecs(l.att), 0);
const breakSecs = (lines: Line[]) => lines.reduce((t, l) => t + (l.att?.break_secs ?? 0), 0);
const presentDays = (lines: Line[]) => lines.filter((l) => l.att?.result === "present").length;
/** A day without a sign-off has no total. */
const workedSecs = (a?: AttendanceDay) => (a && !a.no_sign_off ? a.counted_secs : 0);

/** Each caller's days in the chosen dates: attendance, then calls by the outcome the caller saved. */
export function CallerDayReport({ callers, outcomes, stats, attendance, showAttendance, ready, canExport = true, from, to, onFrom, onTo }: {
  callers: Caller[]; outcomes: DayOutcomes[]; stats: DayStat[]; attendance: AttendanceDay[]; showAttendance: boolean;
  /** False until every figure for these dates has loaded, so a half-loaded report cannot be exported. */
  ready: boolean;
  canExport?: boolean;
  from: string; to: string; onFrom: (v: string) => void; onTo: (v: string) => void;
}) {
  const [callerParam, setCallerParam] = useUrlState("caller", "all");
  const shown = callers.filter((c) => callerParam === "all" || c.id === callerParam);

  const groups = shown.map((c) => {
    const mine = outcomes.filter((o) => o.agent_id === c.id);
    const att = showAttendance ? attendance.filter((a) => a.user_id === c.id) : [];
    const days = [...new Set([...mine.map((o) => o.day), ...att.map((a) => a.date)])].sort().reverse();
    const lines: Line[] = days.map((day) => {
      const o = mine.find((x) => x.day === day);
      const s = stats.find((x) => x.agent_id === c.id && x.day === day);
      return {
        day,
        att: att.find((a) => a.date === day),
        figures: {
          total: o?.total ?? 0, new_dials: s?.new_dials ?? 0, connected: o?.connected ?? 0, interested: o?.interested ?? 0,
          follow_up: o?.follow_up ?? 0, registered: o?.registered ?? 0, activated: o?.activated ?? 0, not_interested: o?.not_interested ?? 0,
        },
      };
    });
    return { caller: c, lines, totals: sumLines(lines) };
  });
  const all = groups.flatMap((g) => g.lines);
  const team = sumLines(all);

  const hours = (secs: number) => (secs > 0 ? <span className="whitespace-nowrap">{fmtWorked(secs)}</span> : <Fig v={0} />);
  const figureCells = (f: Figures, bold?: boolean) => MEASURES.map((m) => <TableCell key={m.key} className={NUM}><Fig v={f[m.key]} bold={bold} /></TableCell>);

  /** The report as it stands on screen: caller totals, their dates, then the grand total. */
  const exportReport = () => {
    const att = (a?: AttendanceDay) => ({ start: a?.sign_in_time ? fmtClock(a.sign_in_time) : "", end: a?.sign_out_time ? fmtClock(a.sign_out_time) : "", break: hrs(a?.break_secs ?? 0), attendance: a ? resultText(a) : "" });
    const hrs = (secs: number) => (secs > 0 ? fmtWorked(secs) : "");
    const rows = [
      ...groups.flatMap(({ caller, lines, totals }) => [
        { caller: caller.name, date: "Total", hours: hrs(attSecs(lines)), break: hrs(breakSecs(lines)), attendance: `${presentDays(lines)} present`, ...totals },
        ...lines.map((l) => ({ caller: caller.name, date: l.day, ...att(l.att), hours: hrs(workedSecs(l.att)), ...l.figures })),
      ]),
      { caller: "Grand total", date: "", hours: hrs(attSecs(all)), break: hrs(breakSecs(all)), attendance: `${presentDays(all)} present`, ...team },
    ];
    const columns: ExportColumn[] = [
      { key: "caller", label: "Caller" },
      { key: "date", label: "Date" },
      ...(showAttendance ? [{ key: "start", label: "Start" }, { key: "end", label: "End" }, { key: "hours", label: "Hours" }, { key: "break", label: "Break" }, { key: "attendance", label: "Attendance" }] : []),
      ...MEASURES,
    ];
    exportToCSV(rows, columns, `day-wise-calling-report-${from}-to-${to}`);
  };

  return (
    <TableCard
      title="Day-wise calling report"
      subtitle={`Counted from the outcomes callers saved. Connected = every outcome except Unreachable and Invalid Number. Registered = Registration Completed or ID Created. Activated = Deposit Completed.${showAttendance ? " Hours leave out breaks and stop at 8 a day; 8 hours make a day Present." : ""}`}
      action={
        <div className="flex flex-wrap items-center gap-2">
          <Select value={callerParam} onValueChange={setCallerParam}>
            <SelectTrigger className="h-9 w-48" aria-label="Caller"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All callers</SelectItem>
              {callers.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
            </SelectContent>
          </Select>
          <label htmlFor="report-from" className="text-sm text-muted-foreground">From</label>
          <Input id="report-from" type="date" className="h-9 w-40" value={from} max={to} onChange={(e) => e.target.value && onFrom(e.target.value)} />
          <label htmlFor="report-to" className="text-sm text-muted-foreground">To</label>
          <Input id="report-to" type="date" className="h-9 w-40" value={to} min={from} max={format(new Date(), "yyyy-MM-dd")} onChange={(e) => e.target.value && onTo(e.target.value)} />
          {canExport && (
            <Button variant="outline" size="sm" className="h-9" onClick={exportReport} disabled={!ready}>
            <Download className="mr-2 h-4 w-4" />Export
          </Button>
          )}
        </div>
      }
    >
      <Table className="[&_td:not(:first-child)]:px-2 [&_th:not(:first-child)]:px-2">
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TH>Caller / date</TH>
            {showAttendance && <><TH>Start</TH><TH>End</TH><TH right>Hours</TH><TH right>Break</TH><TH>Attendance</TH></>}
            {MEASURES.map((m) => <TH key={m.key} right>{m.label}</TH>)}
          </TableRow>
        </TableHeader>
        <TableBody>
          {groups.map(({ caller, lines, totals }) => (
            <Fragment key={caller.id}>
              <TableRow className="bg-muted/40 font-semibold hover:bg-muted/60">
                <TableCell className={CELL}><Person name={caller.name} sub={lines.length ? undefined : "No calls in these dates"} /></TableCell>
                {showAttendance && <><TableCell /><TableCell /><TableCell className={NUM}>{hours(attSecs(lines))}</TableCell><TableCell className={NUM}>{hours(breakSecs(lines))}</TableCell><TableCell className={`${CELL} whitespace-nowrap`}>{presentDays(lines)} present</TableCell></>}
                {figureCells(totals, true)}
              </TableRow>
              {lines.map((l) => (
                <TableRow key={l.day} className={ROW}>
                  <TableCell className={`${CELL} whitespace-nowrap pl-14 text-muted-foreground`}>{format(parseISO(l.day), "EEE d MMM")}</TableCell>
                  {showAttendance && <>
                    <TableCell className={`${CELL} tabular-nums`}>{fmtClock(l.att?.sign_in_time ?? null)}</TableCell>
                    <TableCell className={`${CELL} tabular-nums`}>{fmtClock(l.att?.sign_out_time ?? null)}</TableCell>
                    <TableCell className={NUM}>{hours(workedSecs(l.att))}</TableCell>
                    <TableCell className={NUM}>{hours(l.att?.break_secs ?? 0)}</TableCell>
                    <TableCell className={`${CELL} whitespace-nowrap`}>{l.att ? resultText(l.att) : "—"}</TableCell>
                  </>}
                  {figureCells(l.figures)}
                </TableRow>
              ))}
            </Fragment>
          ))}
          <TableRow className="border-t-2 bg-muted/50 font-semibold hover:bg-muted/50">
            <TableCell className={CELL}>Grand total</TableCell>
            {showAttendance && <><TableCell /><TableCell /><TableCell className={NUM}>{hours(attSecs(all))}</TableCell><TableCell className={NUM}>{hours(breakSecs(all))}</TableCell><TableCell className={`${CELL} whitespace-nowrap`}>{presentDays(all)} present</TableCell></>}
            {figureCells(team, true)}
          </TableRow>
        </TableBody>
      </Table>
    </TableCard>
  );
}
