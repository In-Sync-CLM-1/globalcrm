import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router-dom";
import { addDays, format, parseISO } from "date-fns";
import {
  ArrowLeft, CalendarDays, ChevronRight, Download, FileText, Headphones, Layers, ListChecks, PhoneMissed, Trophy,
  type LucideIcon,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import DashboardLayout from "@/components/Layout/DashboardLayout";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHeader, TableRow } from "@/components/ui/table";
import { useDialixaStatus } from "@/hooks/useDialixa";
import { useFeatureAccess } from "@/hooks/useFeatureAccess";
import { useGamingAccess } from "@/hooks/useGamingAccess";
import { useNotification } from "@/hooks/useNotification";
import { useUrlState } from "@/hooks/useUrlState";
import { useUserRole } from "@/hooks/useUserRole";
import { useViewerScope } from "@/hooks/useViewerScope";
import { exportToCSV, type ExportColumn } from "@/utils/exportUtils";
import { CallerDayReport, type DayAttendance } from "./CallerDayReport";
import { DialixaCallReport } from "./DialixaCallReport";
import { CELL, Fig, NUM, Person, ROW, StatusChip, TH, TableCard, type Tone } from "./GamingTable";
import {
  pct, sumOutcomes, useCallersWithHistory, useDayOutcomes, useDayStats, useDispositionCatalog,
  type CallerWithHistory,
} from "./gamingStats";

const PAGE = 25;
const CATEGORY_TONE: Record<string, Tone> = { positive: "good", follow_up: "warn", negative: "bad", neutral: "neutral" };
const n = (v: number) => v.toLocaleString("en-IN");
const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
const when = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Kolkata" }) : "—";
const nextDay = (d: string) => format(addDays(parseISO(d), 1), "yyyy-MM-dd");

interface Ctx {
  orgId: string; from: string; to: string;
  /** null = everyone; a caller is always limited to their own id. */
  agent: string | null;
  manager: boolean; canExport: boolean; callers: CallerWithHistory[];
}

interface ReportDef {
  key: string; group: "Call reports" | "Caller reports" | "Outcome reports"; title: string; about: string; icon: LucideIcon;
  who?: "manager" | "caller"; dates?: boolean; callerFilter?: boolean;
}

const REPORTS: ReportDef[] = [
  { key: "calls", group: "Call reports", title: "Call detail", about: "Every call, with its outcome", icon: FileText, dates: true, callerFilter: true },
  { key: "not-connected", group: "Call reports", title: "Not-connected calls", about: "Calls that did not reach the player", icon: PhoneMissed, dates: true, callerFilter: true },
  { key: "dialixa", group: "Call reports", title: "Dialuno calls and talk time", about: "Calls as Dialuno recorded them", icon: Headphones, who: "manager", dates: true },
  { key: "day-wise", group: "Caller reports", title: "Day-wise calling", about: "Each caller, day by day", icon: CalendarDays },
  { key: "team", group: "Caller reports", title: "Team ranking", about: "Calls by caller in the dates chosen", icon: Trophy, who: "caller", dates: true },
  { key: "dispositions", group: "Outcome reports", title: "Disposition report", about: "Calls by caller, outcome and sub-option", icon: ListChecks, dates: true, callerFilter: true },
  { key: "stages", group: "Outcome reports", title: "Leads by stage", about: "Where the players stand now", icon: Layers },
];

function ExportButton({ rows, columns, name, show, disabled }: { rows: () => Promise<Record<string, unknown>[]> | Record<string, unknown>[]; columns: ExportColumn[]; name: string; show: boolean; disabled?: boolean }) {
  const notify = useNotification();
  const [busy, setBusy] = useState(false);
  if (!show) return null;
  return (
    <Button variant="outline" size="sm" className="h-9" disabled={busy || disabled} onClick={async () => {
      setBusy(true);
      try { exportToCSV(await rows(), columns, name); } catch (e) { notify.error("Nothing exported", e as Error); }
      setBusy(false);
    }}>
      <Download className="mr-2 h-4 w-4" />{busy ? "Exporting…" : "Export CSV"}
    </Button>
  );
}

function Pager({ page, pages, onPage }: { page: number; pages: number; onPage: (p: number) => void }) {
  if (pages <= 1) return null;
  return (
    <div className="flex items-center justify-between border-t px-4 py-2 text-sm text-muted-foreground">
      <span>Page {page + 1} of {pages}</span>
      <div className="flex gap-2">
        <Button size="sm" variant="outline" disabled={page === 0} onClick={() => onPage(page - 1)}>Previous</Button>
        <Button size="sm" variant="outline" disabled={page + 1 >= pages} onClick={() => onPage(page + 1)}>Next</Button>
      </div>
    </div>
  );
}

const Empty = ({ cols, text }: { cols: number; text: string }) => (
  <TableRow><TableCell colSpan={cols} className="py-10 text-center text-sm text-muted-foreground">{text}</TableCell></TableRow>
);

/* ------------------------------------------------------------------ call detail, not connected */

interface CallRow {
  id: string; started_at: string | null; agent_id: string | null; direction: string | null; status: string | null; conversation_duration: number | null; contact_id: string | null;
  contacts: { first_name: string | null; last_name: string | null } | null;
  call_dispositions: { name: string; category: string | null } | null; call_sub_dispositions: { name: string } | null;
}

function CallsReport({ c, missed }: { c: Ctx; missed?: boolean }) {
  const { data: catalog } = useDispositionCatalog(c.orgId);
  const [dispo, setDispo] = useUrlState("dispo", "all");
  const [page, setPage] = useState(0);
  useEffect(() => setPage(0), [c.from, c.to, c.agent, dispo]);
  const nameOf = useMemo(() => Object.fromEntries(c.callers.map((x) => [x.id, x.name])), [c.callers]);

  const run = async (first: number, last: number) => {
    let q = supabase.from("call_logs")
      .select("id, started_at, agent_id, direction, status, conversation_duration, contact_id, contacts:contact_id(first_name, last_name), call_dispositions:disposition_id(name, category), call_sub_dispositions:sub_disposition_id(name)", { count: "exact" })
      .eq("org_id", c.orgId).eq("caller_type", "human")
      .gte("started_at", `${c.from}T00:00:00+05:30`).lt("started_at", `${nextDay(c.to)}T00:00:00+05:30`)
      .order("started_at", { ascending: false }).order("id").range(first, last);
    if (c.agent) q = q.eq("agent_id", c.agent);
    if (missed) {
      const off = (catalog?.dispositions ?? []).filter((d) => d.name === "Unreachable" || d.name === "Not Connected").map((d) => d.id);
      const invalid = (catalog?.subs ?? []).filter((s) => s.name === "Invalid Number" && catalog?.dispositions.some((d) => d.id === s.disposition_id && d.name === "Wrong Contact")).map((s) => s.id);
      const parts = ["and(disposition_id.is.null,status.in.(no-answer,missed,failed,rejected))"];
      if (off.length) parts.push(`disposition_id.in.(${off.join(",")})`);
      if (invalid.length) parts.push(`sub_disposition_id.in.(${invalid.join(",")})`);
      q = q.or(parts.join(","));
    } else if (/^[0-9a-f-]{36}$/i.test(dispo)) q = q.eq("disposition_id", dispo);
    const { data, count, error } = await q;
    if (error) throw error;
    return { rows: (data ?? []) as unknown as CallRow[], count: count ?? 0 };
  };
  const list = useQuery({
    queryKey: ["gaming-report-calls", c.orgId, c.from, c.to, c.agent, dispo, !!missed, page],
    queryFn: () => run(page * PAGE, page * PAGE + PAGE - 1),
    enabled: !!catalog,
  });
  const player = (r: CallRow) => (r.contacts ? `${r.contacts.first_name ?? ""} ${r.contacts.last_name ?? ""}`.trim() : "") || "Unknown player";
  const exportRows = async () => {
    const out: CallRow[] = [];
    for (let i = 0; i < 100; i++) {
      const { rows, count } = await run(i * 1000, i * 1000 + 999);
      out.push(...rows);
      if (!rows.length || out.length >= count) break;
    }
    return out.map((r) => ({ at: when(r.started_at), caller: nameOf[r.agent_id ?? ""] ?? "", player: player(r), direction: r.direction === "inbound" ? "Incoming" : "Outgoing", outcome: r.call_dispositions?.name ?? "", sub: r.call_sub_dispositions?.name ?? "", talk: r.conversation_duration ? clock(r.conversation_duration) : "" }));
  };
  const count = list.data?.count ?? 0;

  return (
    <TableCard title={`${n(count)} calls`} action={
      <div className="flex flex-wrap items-center gap-2">
        {!missed && (
          <Select value={dispo} onValueChange={setDispo}>
            <SelectTrigger className="h-9 w-44" aria-label="Outcome"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="all">All outcomes</SelectItem>{(catalog?.dispositions ?? []).map((d) => <SelectItem key={d.id} value={d.id}>{d.name}</SelectItem>)}</SelectContent>
          </Select>
        )}
        <ExportButton show={c.canExport} rows={exportRows} disabled={!count} name={`${missed ? "not-connected-calls" : "call-detail"}-${c.from}-to-${c.to}`}
          columns={[{ key: "at", label: "Date and time" }, { key: "caller", label: "Caller" }, { key: "player", label: "Player" }, { key: "direction", label: "Direction" }, { key: "outcome", label: "Outcome" }, { key: "sub", label: "Sub-option" }, { key: "talk", label: "Talk time" }]} />
      </div>
    }>
      <Table>
        <TableHeader><TableRow className="hover:bg-transparent"><TH>When</TH><TH>Caller</TH><TH>Player</TH><TH>Direction</TH><TH>Outcome</TH><TH>Sub-option</TH><TH right>Talk time</TH></TableRow></TableHeader>
        <TableBody>
          {(list.data?.rows ?? []).map((r) => (
            <TableRow key={r.id} className={ROW}>
              <TableCell className={`${CELL} whitespace-nowrap`}>{when(r.started_at)}</TableCell>
              <TableCell className={CELL}>{nameOf[r.agent_id ?? ""] ?? "Others"}</TableCell>
              <TableCell className={CELL}>{r.contact_id ? <Link className="text-primary underline" to={`/contacts/${r.contact_id}`}>{player(r)}</Link> : player(r)}</TableCell>
              <TableCell className={CELL}>{r.direction === "inbound" ? "Incoming" : "Outgoing"}</TableCell>
              <TableCell className={CELL}>{r.call_dispositions ? <StatusChip tone={CATEGORY_TONE[r.call_dispositions.category ?? "neutral"] ?? "neutral"}>{r.call_dispositions.name}</StatusChip> : <Fig v={0} />}</TableCell>
              <TableCell className={`${CELL} text-muted-foreground`}>{r.call_sub_dispositions?.name ?? ""}</TableCell>
              <TableCell className={NUM}>{r.conversation_duration ? clock(r.conversation_duration) : <Fig v={0} />}</TableCell>
            </TableRow>
          ))}
          {list.isSuccess && count === 0 && <Empty cols={7} text="No calls in these dates." />}
          {list.isLoading && <Empty cols={7} text="Loading…" />}
          {list.isError && <Empty cols={7} text="The calls could not be loaded." />}
        </TableBody>
      </Table>
      <Pager page={page} pages={Math.max(1, Math.ceil(count / PAGE))} onPage={setPage} />
    </TableCard>
  );
}

/* ------------------------------------------------------------------ disposition report */

const NO_OUTCOME = "none";

function DispositionReport({ c }: { c: Ctx }) {
  const { data: catalog } = useDispositionCatalog(c.orgId);
  const [dispo, setDispo] = useUrlState("dispo", "all");
  const [sub, setSub] = useUrlState("sub", "all");
  const nameOf = useMemo(() => Object.fromEntries(c.callers.map((x) => [x.id, x.name])), [c.callers]);
  const list = useQuery({
    queryKey: ["gaming-report-dispositions", c.orgId, c.from, c.to, c.agent],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("gaming_disposition_report" as never, { _org: c.orgId, _from: c.from, _to: c.to, _agent: c.agent } as never);
      if (error) throw error;
      return ((data ?? []) as { agent_id: string; disposition_id: string | null; sub_disposition_id: string | null; calls: number }[]).map((r) => ({ ...r, calls: Number(r.calls) }));
    },
  });
  // People who call but are not callers (e.g. the calling manager) are shown by name too.
  const others = [...new Set((list.data ?? []).map((r) => r.agent_id))].filter((id) => !nameOf[id]).sort();
  const { data: otherNames = {} } = useQuery({
    queryKey: ["gaming-report-other-names", others.join(",")],
    queryFn: async () => {
      const { data } = await supabase.from("profiles").select("id, first_name, last_name").in("id", others);
      return Object.fromEntries((data ?? []).map((p) => [p.id, [p.first_name, p.last_name].filter(Boolean).join(" ")])) as Record<string, string>;
    },
    enabled: others.length > 0,
  });
  const dispoName = useMemo(() => Object.fromEntries((catalog?.dispositions ?? []).map((d) => [d.id, d])), [catalog]);
  const subName = useMemo(() => Object.fromEntries((catalog?.subs ?? []).map((s) => [s.id, s.name])), [catalog]);
  const subsShown = (catalog?.subs ?? []).filter((s) => s.disposition_id === dispo);
  const order = (id: string | null) => { const i = (catalog?.dispositions ?? []).findIndex((d) => d.id === id); return i < 0 ? 999 : i; };

  const rows = (list.data ?? [])
    .filter((r) => dispo === "all" || (dispo === NO_OUTCOME ? !r.disposition_id : r.disposition_id === dispo))
    .filter((r) => sub === "all" || r.sub_disposition_id === sub)
    .map((r) => ({
      agent_id: r.agent_id, caller: nameOf[r.agent_id] ?? otherNames[r.agent_id] ?? "Others",
      outcome: r.disposition_id ? (dispoName[r.disposition_id]?.name ?? "Other outcome") : "No outcome picked",
      category: r.disposition_id ? dispoName[r.disposition_id]?.category ?? "neutral" : null,
      sub: r.sub_disposition_id ? (subName[r.sub_disposition_id] ?? "") : "", calls: r.calls, o: order(r.disposition_id),
    }))
    .sort((a, b) => a.caller.localeCompare(b.caller) || a.o - b.o || a.sub.localeCompare(b.sub));
  const total = rows.reduce((t, r) => t + r.calls, 0);

  return (
    <TableCard title={`${n(total)} calls`} action={
      <div className="flex flex-wrap items-center gap-2">
        <Select value={dispo} onValueChange={(v) => { setDispo(v); setSub("all"); }}>
          <SelectTrigger className="h-9 w-48" aria-label="Disposition"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All dispositions</SelectItem>
            {(catalog?.dispositions ?? []).map((d) => <SelectItem key={d.id} value={d.id}>{d.name}</SelectItem>)}
            <SelectItem value={NO_OUTCOME}>No outcome picked</SelectItem>
          </SelectContent>
        </Select>
        <Select value={sub} onValueChange={setSub} disabled={!subsShown.length}>
          <SelectTrigger className="h-9 w-52" aria-label="Sub-disposition"><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value="all">All sub-dispositions</SelectItem>{subsShown.map((s) => <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>)}</SelectContent>
        </Select>
        <ExportButton show={c.canExport} rows={() => rows} disabled={!rows.length} name={`disposition-report-${c.from}-to-${c.to}`}
          columns={[{ key: "caller", label: "Caller" }, { key: "outcome", label: "Disposition" }, { key: "sub", label: "Sub-disposition" }, { key: "calls", label: "Calls" }]} />
      </div>
    }>
      <Table>
        <TableHeader><TableRow className="hover:bg-transparent"><TH>Caller</TH><TH>Disposition</TH><TH>Sub-disposition</TH><TH right>Calls</TH><TH right>Share</TH></TableRow></TableHeader>
        <TableBody>
          {rows.map((r, i) => (
            <TableRow key={`${r.agent_id}-${r.outcome}-${r.sub}-${i}`} className={ROW}>
              <TableCell className={CELL}>{r.caller}</TableCell>
              <TableCell className={CELL}>{r.category ? <StatusChip tone={CATEGORY_TONE[r.category] ?? "neutral"}>{r.outcome}</StatusChip> : <span className="text-muted-foreground">{r.outcome}</span>}</TableCell>
              <TableCell className={`${CELL} text-muted-foreground`}>{r.sub}</TableCell>
              <TableCell className={NUM}>{n(r.calls)}</TableCell>
              <TableCell className={NUM}>{pct(r.calls, total)}%</TableCell>
            </TableRow>
          ))}
          {list.isSuccess && !rows.length && <Empty cols={5} text="No calls in these dates." />}
          {list.isLoading && <Empty cols={5} text="Loading…" />}
          {list.isError && <Empty cols={5} text="The report could not be loaded." />}
        </TableBody>
      </Table>
    </TableCard>
  );
}

/* ------------------------------------------------------------------ peak hours */

/* ------------------------------------------------------------------ caller reports */

function useAttendance(c: Ctx, enabled: boolean) {
  return useQuery({
    queryKey: ["gaming-attendance", c.orgId, c.from, c.to, c.agent],
    queryFn: async (): Promise<DayAttendance[]> => {
      let q = supabase.from("attendance_records").select("user_id, date, sign_in_time, sign_out_time, total_hours").eq("org_id", c.orgId).gte("date", c.from).lte("date", c.to);
      if (c.agent) q = q.eq("user_id", c.agent);
      const { data } = await q;
      return (data ?? []) as DayAttendance[];
    },
    enabled,
  });
}

function DayWiseReport({ c, onFrom, onTo }: { c: Ctx; onFrom: (v: string) => void; onTo: (v: string) => void }) {
  const { canAccessFeature } = useFeatureAccess();
  const showAttendance = canAccessFeature("attendance");
  const outcomes = useDayOutcomes(c.orgId, c.from, c.to);
  const stats = useDayStats(c.orgId, c.from, c.to, c.agent);
  const att = useAttendance(c, true);
  const callers = c.callers.filter((x) => (!c.agent || x.id === c.agent) && (x.active || (outcomes.data ?? []).some((o) => o.agent_id === x.id)));
  return (
    <CallerDayReport callers={callers} outcomes={outcomes.data ?? []} stats={stats.data ?? []} attendance={att.data ?? []} showAttendance={showAttendance}
      ready={outcomes.isSuccess && stats.isSuccess && att.isSuccess} canExport={c.manager} from={c.from} to={c.to} onFrom={onFrom} onTo={onTo} />
  );
}

function TeamReport({ c }: { c: Ctx }) {
  const outcomes = useDayOutcomes(c.orgId, c.from, c.to);
  const rows = c.callers.map((x) => ({ ...x, calls: sumOutcomes((outcomes.data ?? []).filter((r) => r.agent_id === x.id)).total })).filter((x) => x.active).sort((a, b) => b.calls - a.calls);
  return (
    <TableCard title="Team ranking" subtitle="Calls (outcomes saved)">
      <Table>
        <TableHeader><TableRow className="hover:bg-transparent"><TH className="w-10">#</TH><TH>Caller</TH><TH right>Calls</TH></TableRow></TableHeader>
        <TableBody>{rows.map((r, i) => (
          <TableRow key={r.id} className={`${ROW} ${r.id === c.agent ? "bg-primary/5" : ""}`}>
            <TableCell className={`${CELL} tabular-nums text-muted-foreground`}>{i + 1}</TableCell><TableCell className={CELL}><Person name={r.name} sub={r.id === c.agent ? "You" : undefined} /></TableCell><TableCell className={NUM}><Fig v={r.calls} bold /></TableCell>
          </TableRow>
        ))}</TableBody>
      </Table>
    </TableCard>
  );
}

/* ------------------------------------------------------------------ outcome reports */

function StagesReport({ c }: { c: Ctx }) {
  const stages = useQuery({
    queryKey: ["gaming-stage-counts", c.orgId, c.manager ? "all" : c.agent],
    queryFn: async () => {
      const { data: st } = await supabase.from("pipeline_stages").select("id, name, stage_order").eq("org_id", c.orgId).order("stage_order");
      return Promise.all((st ?? []).map(async (s) => {
        let q = supabase.from("contacts").select("id", { count: "exact", head: true }).eq("org_id", c.orgId).eq("pipeline_stage_id", s.id);
        if (!c.manager && c.agent) q = q.eq("assigned_to", c.agent);
        return { id: s.id, name: s.name, count: (await q).count ?? 0 };
      }));
    },
  });
  const rows = stages.data ?? [];
  const total = rows.reduce((t, r) => t + r.count, 0);
  return (
    <TableCard title={`${n(total)} players`} action={<ExportButton show={c.canExport} disabled={!rows.length} rows={() => rows.map((r) => ({ ...r, share: `${pct(r.count, total)}%` }))} name="leads-by-stage" columns={[{ key: "name", label: "Stage" }, { key: "count", label: "Players" }, { key: "share", label: "Share" }]} />}>
      <Table>
        <TableHeader><TableRow className="hover:bg-transparent"><TH>Stage</TH><TH right>Players</TH><TH right>Share</TH></TableRow></TableHeader>
        <TableBody>{rows.map((r) => <TableRow key={r.id} className={ROW}><TableCell className={CELL}>{r.name}</TableCell><TableCell className={NUM}><Fig v={r.count} bold /></TableCell><TableCell className={NUM}>{pct(r.count, total)}%</TableCell></TableRow>)}</TableBody>
      </Table>
    </TableCard>
  );
}

/* ------------------------------------------------------------------ the page */

/** Ajimos Reports: cards that each open one report. Callers see only their own figures. */
/** The reports this person may open: managers and callers see different ones. */
function useShownReports() {
  const { isAdmin, isSuperAdmin, isSalesManager, isViewer, loading } = useUserRole();
  const { data: dialixa } = useDialixaStatus();
  const manager = isAdmin || isSuperAdmin || isSalesManager || isViewer;
  // A Dashboard viewer gets the team reports, but not the Dialuno report (it is organisation-wide).
  const shown = REPORTS.filter((r) => (!r.who || (r.who === "manager") === manager)
    && (r.key !== "dialixa" || (!!dialixa?.reports && !isViewer)));
  return { shown, manager, loading };
}

/** One-click buttons on the Ajimos dashboard, each opening one report. */
export function DashboardReportButtons() {
  const { shown, loading } = useShownReports();
  if (loading || !shown.length) return null;
  return (
    <Card className="rounded-xl p-4 shadow-sm">
      <p className="mb-3 text-sm font-semibold text-foreground">Reports</p>
      <div className="flex flex-wrap gap-2">
        {shown.map((r) => (
          <Button key={r.key} asChild variant="outline" size="sm" className="gap-2">
            <Link to={`/reports?report=${r.key}`}><r.icon className="h-4 w-4 text-primary" />{r.title}</Link>
          </Button>
        ))}
      </div>
    </Card>
  );
}

export default function GamingReports({ orgId }: { orgId: string }) {
  const { shown, manager, loading } = useShownReports();
  const navigate = useNavigate();
  const gaming = useGamingAccess();
  const [userId, setUserId] = useState<string | null>(null);
  useEffect(() => { supabase.auth.getUser().then(({ data }) => setUserId(data.user?.id ?? null)); }, []);
  const { data: allCallers = [] } = useCallersWithHistory(orgId);
  const scope = useViewerScope();
  const callers = scope ? allCallers.filter((x) => scope.has(x.id)) : allCallers;

  const [open, setOpen] = useUrlState("report", "", { push: true });
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  const [fromParam, setFrom] = useUrlState("from", "");
  const [toParam, setTo] = useUrlState("to", "");
  const [caller, setCaller] = useUrlState("caller", "all");
  const last = toParam || today;
  const first = fromParam || format(addDays(parseISO(last), -6), "yyyy-MM-dd");
  const [from, to] = first <= last ? [first, last] : [last, first];

  const def = shown.find((r) => r.key === open);

  if (loading || !userId) return <DashboardLayout><p className="p-6 text-sm text-muted-foreground">Loading reports…</p></DashboardLayout>;

  const agent = manager ? (def?.callerFilter && caller !== "all" ? caller : null) : userId;
  const c: Ctx = { orgId, from, to, agent, manager, canExport: gaming.canExport, callers };

  const body: Record<string, () => ReactNode> = {
    calls: () => <CallsReport c={c} />, "not-connected": () => <CallsReport c={c} missed />,
    dialixa: () => <DialixaCallReport from={from} to={to} />, "day-wise": () => <DayWiseReport c={c} onFrom={setFrom} onTo={setTo} />,
    team: () => <TeamReport c={c} />, stages: () => <StagesReport c={c} />, dispositions: () => <DispositionReport c={c} />,
  };

  return (
    <DashboardLayout>
      {def ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <Button variant="outline" size="icon" onClick={() => navigate("/dashboard")} aria-label="Back to the dashboard"><ArrowLeft className="h-4 w-4" /></Button>
              <div><p className="text-xs text-muted-foreground">Reports › {def.group}</p><h1 className="text-xl font-semibold text-foreground">{def.title}</h1></div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {def.callerFilter && manager && (
                <Select value={caller} onValueChange={setCaller}>
                  <SelectTrigger className="h-9 w-48" aria-label="Caller"><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value="all">All callers</SelectItem>{callers.map((x) => <SelectItem key={x.id} value={x.id}>{x.name}</SelectItem>)}</SelectContent>
                </Select>
              )}
              {def.dates && (
                <>
                  <Input aria-label="From" type="date" className="h-9 w-40" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} />
                  <span className="text-sm text-muted-foreground">to</span>
                  <Input aria-label="To" type="date" className="h-9 w-40" value={to} min={from} max={today} onChange={(e) => e.target.value && setTo(e.target.value)} />
                </>
              )}
            </div>
          </div>
          {body[def.key]()}
        </div>
      ) : (
        <div className="space-y-6">
          <h1 className="text-xl font-semibold text-foreground">Reports</h1>
          {(["Call reports", "Caller reports", "Outcome reports"] as const).map((g) => (
            <section key={g} className="space-y-3">
              <h2 className="text-sm font-semibold text-muted-foreground">{g}</h2>
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {shown.filter((r) => r.group === g).map((r) => (
                  <button key={r.key} type="button" onClick={() => setOpen(r.key)} className="text-left">
                    <Card className="flex h-full items-center gap-4 rounded-xl p-4 shadow-sm transition-shadow hover:shadow-md">
                      <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary"><r.icon className="h-5 w-5" /></span>
                      <span className="min-w-0 flex-1"><span className="block font-medium text-foreground">{r.title}</span><span className="block text-xs text-muted-foreground">{r.about}</span></span>
                      <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
                    </Card>
                  </button>
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
    </DashboardLayout>
  );
}
