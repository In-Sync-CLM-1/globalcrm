import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Activity, Clock, Phone, PhoneCall, Users } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

export interface TeamRow { user_id: string; name: string; calls: number; connected: number; talk_secs: number; activities: number; contacts: number }

export const indiaToday = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

export function fmtTalk(secs: number): string {
  if (!secs) return "—";
  const h = Math.floor(secs / 3600), m = Math.floor((secs % 3600) / 60), s = secs % 60;
  return h ? `${h}h ${String(m).padStart(2, "0")}m` : m ? `${m}m ${String(s).padStart(2, "0")}s` : `${s}s`;
}

export function useTeamSummary(from: string, to: string) {
  return useQuery({
    queryKey: ["viewer-team-summary", from, to],
    queryFn: async (): Promise<TeamRow[]> => {
      const { data, error } = await supabase.rpc("viewer_team_summary" as never, { _from: from, _to: to } as never);
      if (error) throw error;
      return ((data ?? []) as TeamRow[]).map((r) => ({
        ...r, calls: Number(r.calls), connected: Number(r.connected), talk_secs: Number(r.talk_secs), activities: Number(r.activities), contacts: Number(r.contacts),
      }));
    },
  });
}

export function DateRange({ from, to, onFrom, onTo }: { from: string; to: string; onFrom: (v: string) => void; onTo: (v: string) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <span className="text-muted-foreground">From</span>
      <Input aria-label="From" type="date" className="h-9 w-40" value={from} max={to} onChange={(e) => e.target.value && onFrom(e.target.value)} />
      <span className="text-muted-foreground">To</span>
      <Input aria-label="To" type="date" className="h-9 w-40" value={to} min={from} max={indiaToday()} onChange={(e) => e.target.value && onTo(e.target.value)} />
    </div>
  );
}

function Stat({ label, value, icon: Icon }: { label: string; value: string; icon: typeof Phone }) {
  return (
    <Card className="rounded-xl p-4 shadow-sm">
      <div className="flex items-start justify-between gap-2">
        <p className="text-sm text-muted-foreground">{label}</p>
        <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary"><Icon className="h-4 w-4" /></span>
      </div>
      <p className="mt-1 text-2xl font-semibold tabular-nums">{value}</p>
    </Card>
  );
}

/** Dashboard for a Dashboard viewer outside Ajimos: the chosen users' work, nobody else's. */
export function ViewerDashboard() {
  const [from, setFrom] = useState(indiaToday());
  const [to, setTo] = useState(indiaToday());
  const { data: rows = [], isLoading, isError } = useTeamSummary(from, to);
  const t = rows.reduce((a, r) => ({ calls: a.calls + r.calls, connected: a.connected + r.connected, talk: a.talk + r.talk_secs, act: a.act + r.activities }), { calls: 0, connected: 0, talk: 0, act: 0 });
  const n = (v: number) => v.toLocaleString("en-IN");
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold">Team overview</h1>
        <DateRange from={from} to={to} onFrom={setFrom} onTo={setTo} />
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Calls" value={n(t.calls)} icon={Phone} />
        <Stat label="Connected" value={n(t.connected)} icon={PhoneCall} />
        <Stat label="Talk time" value={fmtTalk(t.talk)} icon={Clock} />
        <Stat label="Activities" value={n(t.act)} icon={Activity} />
      </div>
      <Card className="overflow-hidden rounded-xl shadow-sm">
        <div className="flex items-center gap-2 border-b px-4 py-3"><Users className="h-4 w-4 text-primary" /><h2 className="text-sm font-semibold">Team</h2></div>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Person</TableHead><TableHead className="text-right">Calls</TableHead><TableHead className="text-right">Connected</TableHead>
              <TableHead className="text-right">Talk time</TableHead><TableHead className="text-right">Activities</TableHead><TableHead className="text-right">Contacts owned</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => (
              <TableRow key={r.user_id}>
                <TableCell className="font-medium">{r.name || "User"}</TableCell>
                <TableCell className="text-right tabular-nums">{n(r.calls)}</TableCell>
                <TableCell className="text-right tabular-nums">{n(r.connected)}</TableCell>
                <TableCell className="text-right tabular-nums">{fmtTalk(r.talk_secs)}</TableCell>
                <TableCell className="text-right tabular-nums">{n(r.activities)}</TableCell>
                <TableCell className="text-right tabular-nums">{n(r.contacts)}</TableCell>
              </TableRow>
            ))}
            {!isLoading && !rows.length && (
              <TableRow><TableCell colSpan={6} className="py-8 text-center text-sm text-muted-foreground">
                {isError ? "The figures could not be loaded." : "No one has been chosen for you yet. Ask your administrator."}
              </TableCell></TableRow>
            )}
          </TableBody>
        </Table>
      </Card>
    </div>
  );
}
