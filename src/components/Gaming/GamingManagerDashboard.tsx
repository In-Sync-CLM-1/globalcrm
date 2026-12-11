import { DUBAI } from "@/lib/orgTimeZone";
import { useViewerScope } from "@/hooks/useViewerScope";
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { BadgeCheck, Phone, PhoneCall, Star, UserCheck } from "lucide-react";
import { Table, TableBody, TableCell, TableHeader, TableRow } from "@/components/ui/table";
import { CELL, Fig, NUM, Person, ROW, TH, TableCard } from "./GamingTable";
import { fmtTalk, sumOutcomes, useCallerTalk, useCallersWithHistory, useDayOutcomes, useVolumeBuckets } from "./gamingStats";
import { RunningAutocallsButton } from "./autocall/AutocallButton";
import { PeriodSwitch, StatCard, VolumeCard, connectRate, usePeriod } from "./simpleDashboard";

/** Ajimos calling manager and admins: one row of figures, one chart, one table. The detail is under Reports. */
export function GamingManagerDashboard({ orgId }: { orgId: string }) {
  const { period, setPeriod, from, to, prevFrom, prevTo, versus } = usePeriod();
  const { data: allCallers = [] } = useCallersWithHistory(orgId);
  // A Dashboard viewer sees only the callers an admin chose for them.
  const scope = useViewerScope();
  const callers = scope ? allCallers.filter((c) => scope.has(c.id)) : allCallers;
  const now = useDayOutcomes(orgId, from, to);
  const before = useDayOutcomes(orgId, prevFrom, prevTo);
  // The Call volume graph can show one caller.
  const [graphOf, setGraphOf] = useState("all");
  const buckets = useVolumeBuckets(orgId, from, to, graphOf === "all" ? null : graphOf);
  // The Callers table has its own From–To dates; they follow the period switch until changed.
  const [tFrom, setTFrom] = useState(from);
  const [tTo, setTTo] = useState(to);
  useEffect(() => { setTFrom(from); setTTo(to); }, [from, to]);
  const today = new Date().toLocaleDateString("en-CA", { timeZone: DUBAI });
  const tableNow = useDayOutcomes(orgId, tFrom, tTo);
  const talk = useCallerTalk(orgId, tFrom, tTo);
  const talkOf = (ids: (id: string) => boolean) => (talk.data ?? []).filter((r) => ids(r.agent_id)).reduce(
    (a, r) => ({ talk: a.talk + r.talk_secs, clean: a.clean + r.clean_calls, cleanSecs: a.cleanSecs + r.clean_secs }),
    { talk: 0, clean: 0, cleanSecs: 0 });
  const t = sumOutcomes(now.data ?? []);
  const p = before.data ? sumOutcomes(before.data) : undefined;

  // People who call but do not have the caller role (an admin or the calling manager) are shown by name too.
  const listed = new Set(allCallers.map((c) => c.id));
  const extraIds = scope || !allCallers.length ? [] : [...new Set([...(tableNow.data ?? []), ...(talk.data ?? []), ...(now.data ?? [])].map((r) => r.agent_id))].filter((id) => id && !listed.has(id)).sort();
  const extra = useQuery({
    queryKey: ["gaming-other-callers", orgId, extraIds.join(",")],
    queryFn: async () => {
      const { data } = await supabase.from("profiles").select("id, first_name, last_name").eq("org_id", orgId).in("id", extraIds);
      return (data ?? []).map((p) => ({ id: p.id, active: false, name: [p.first_name, p.last_name].filter(Boolean).join(" ") || "Unnamed" }));
    },
    enabled: extraIds.length > 0,
    placeholderData: (prev) => prev,
  });
  const people = [...callers, ...(extraIds.length ? extra.data ?? [] : [])];

  const calledNow = new Set((now.data ?? []).map((r) => r.agent_id));
  const graphPeople = people.filter((c) => c.active || calledNow.has(c.id) || c.id === graphOf).sort((a, b) => a.name.localeCompare(b.name));

  const rows = people
    .map((c) => ({ ...c, ...sumOutcomes((tableNow.data ?? []).filter((r) => r.agent_id === c.id)), ...talkOf((id) => id === c.id) }))
    .filter((c) => c.active || c.total > 0 || c.talk > 0)
    .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
  // Anyone who could not be named, so the table adds up to the figures above.
  const known = new Set(people.map((c) => c.id));
  const others = { ...sumOutcomes((tableNow.data ?? []).filter((r) => !known.has(r.agent_id))), ...talkOf((id) => !known.has(id)) };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold text-foreground">Overview</h1>
        <div className="flex flex-wrap items-center gap-2">
          {!scope && <RunningAutocallsButton />}
          <PeriodSwitch value={period} onChange={setPeriod} />
        </div>
      </div>

      <div className="order-1 grid grid-cols-2 gap-3 md:order-none md:grid-cols-3 xl:grid-cols-5">
        <StatCard label="Total calls" value={t.total} prev={p?.total} versus={versus} icon={Phone} />
        <StatCard label="Connected" value={t.connected} prev={p?.connected} versus={versus} icon={PhoneCall} hint={`${connectRate(t.connected, t.total)} of calls`} />
        <StatCard label="Interested" value={t.interested} prev={p?.interested} versus={versus} icon={Star} />
        <StatCard label="Registered" value={t.registered} prev={p?.registered} versus={versus} icon={UserCheck} />
        <StatCard label="Activated" value={t.activated} prev={p?.activated} versus={versus} icon={BadgeCheck} />
      </div>

      <VolumeCard period={period} from={from} to={to} buckets={buckets.data ?? []} action={
        <Select value={graphOf} onValueChange={setGraphOf}>
          <SelectTrigger className="h-9 w-44" aria-label="Caller"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All callers</SelectItem>
            {graphPeople.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
          </SelectContent>
        </Select>
      } />

      <div className="order-2 md:order-none">
      <TableCard title="Callers" action={
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-muted-foreground">From</span>
          <Input aria-label="From" type="date" className="h-9 w-40" value={tFrom} max={tTo} onChange={(e) => e.target.value && setTFrom(e.target.value)} />
          <span className="text-muted-foreground">To</span>
          <Input aria-label="To" type="date" className="h-9 w-40" value={tTo} min={tFrom} max={today} onChange={(e) => e.target.value && setTTo(e.target.value)} />
        </div>
      }>
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent"><TH>Caller</TH><TH right>Calls</TH><TH right>Connected</TH><TH right>Interested</TH><TH right>Registered</TH><TH right>Activated</TH><TH right>Talk time</TH><TH right>Clean calls</TH><TH right>Clean time</TH></TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((c) => (
              <TableRow key={c.id} className={ROW}>
                <TableCell className={CELL}><Person name={c.name} /></TableCell>
                <TableCell className={NUM}><Fig v={c.total} bold /></TableCell>
                <TableCell className={NUM}>{c.total ? connectRate(c.connected, c.total) : <Fig v={0} />}</TableCell>
                <TableCell className={NUM}><Fig v={c.interested} /></TableCell>
                <TableCell className={NUM}><Fig v={c.registered} /></TableCell>
                <TableCell className={NUM}><Fig v={c.activated} /></TableCell>
                <TableCell className={NUM}>{fmtTalk(c.talk)}</TableCell>
                <TableCell className={NUM}><Fig v={c.clean} /></TableCell>
                <TableCell className={NUM}>{fmtTalk(c.cleanSecs)}</TableCell>
              </TableRow>
            ))}
            {(others.total > 0 || others.talk > 0) && (
              <TableRow className={ROW}>
                <TableCell className={CELL}><Person name="Others" /></TableCell>
                <TableCell className={NUM}><Fig v={others.total} bold /></TableCell>
                <TableCell className={NUM}>{connectRate(others.connected, others.total)}</TableCell>
                <TableCell className={NUM}><Fig v={others.interested} /></TableCell>
                <TableCell className={NUM}><Fig v={others.registered} /></TableCell>
                <TableCell className={NUM}><Fig v={others.activated} /></TableCell>
                <TableCell className={NUM}>{fmtTalk(others.talk)}</TableCell>
                <TableCell className={NUM}><Fig v={others.clean} /></TableCell>
                <TableCell className={NUM}>{fmtTalk(others.cleanSecs)}</TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </TableCard>
      </div>
    </div>
  );
}
