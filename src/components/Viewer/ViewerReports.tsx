import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Download } from "lucide-react";
import DashboardLayout from "@/components/Layout/DashboardLayout";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { exportToCSV } from "@/utils/exportUtils";
import { DateRange, fmtTalk, indiaToday, useTeamSummary } from "./ViewerDashboard";

interface CallRow { id: string; agent_id: string; contact_id: string | null; created_at: string; status: string | null; direction: string | null; conversation_duration: number | null }
const PAGE = 50;

/** Reports for a Dashboard viewer outside Ajimos: every call by the chosen users, with dates, person and export. */
export default function ViewerReports() {
  const [from, setFrom] = useState(indiaToday());
  const [to, setTo] = useState(indiaToday());
  const [person, setPerson] = useState("all");
  const [page, setPage] = useState(0);
  const { data: team = [] } = useTeamSummary(from, to);
  const nameOf = (id: string) => team.find((t) => t.user_id === id)?.name || "User";
  const range = { a: new Date(`${from}T00:00:00+05:30`).toISOString(), b: new Date(new Date(`${to}T00:00:00+05:30`).getTime() + 86400_000).toISOString() };

  const fetchCalls = async (limit?: number, offset = 0) => {
    let q = supabase.from("call_logs").select("id, agent_id, contact_id, created_at, status, direction, conversation_duration", { count: "exact" })
      .gte("created_at", range.a).lt("created_at", range.b).not("agent_id", "is", null).order("created_at", { ascending: false });
    if (person !== "all") q = q.eq("agent_id", person);
    if (limit) q = q.range(offset, offset + limit - 1);
    const { data, count, error } = await q;
    if (error) throw error;
    const rows = (data ?? []) as CallRow[];
    const ids = [...new Set(rows.map((r) => r.contact_id).filter(Boolean))] as string[];
    const { data: cs } = ids.length ? await supabase.from("contacts").select("id, first_name, last_name").in("id", ids) : { data: [] };
    const cname = new Map((cs ?? []).map((c) => [c.id, `${c.first_name ?? ""} ${c.last_name ?? ""}`.trim()]));
    return { rows: rows.map((r) => ({ ...r, contact: r.contact_id ? cname.get(r.contact_id) ?? "" : "" })), count: count ?? 0 };
  };

  const { data, isLoading } = useQuery({ queryKey: ["viewer-calls", from, to, person, page], queryFn: () => fetchCalls(PAGE, page * PAGE) });
  const pages = Math.max(1, Math.ceil((data?.count ?? 0) / PAGE));
  const when = (iso: string) => new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Kolkata" });

  const download = async () => {
    const all = await fetchCalls();
    exportToCSV(all.rows.map((r) => ({ at: when(r.created_at), person: nameOf(r.agent_id), contact: r.contact, direction: r.direction ?? "", status: r.status ?? "", talk: fmtTalk(r.conversation_duration ?? 0) })),
      [{ key: "at", label: "Date and time" }, { key: "person", label: "Person" }, { key: "contact", label: "Contact" }, { key: "direction", label: "Direction" }, { key: "status", label: "Status" }, { key: "talk", label: "Talk time" }],
      `team-calls-${from}-to-${to}`);
  };

  return (
    <DashboardLayout>
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-xl font-semibold">Call report</h1>
          <div className="flex flex-wrap items-center gap-2">
            <DateRange from={from} to={to} onFrom={(v) => { setFrom(v); setPage(0); }} onTo={(v) => { setTo(v); setPage(0); }} />
            <Select value={person} onValueChange={(v) => { setPerson(v); setPage(0); }}>
              <SelectTrigger className="h-9 w-44"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Everyone</SelectItem>
                {team.map((t) => <SelectItem key={t.user_id} value={t.user_id}>{t.name || "User"}</SelectItem>)}
              </SelectContent>
            </Select>
            <Button variant="outline" size="sm" onClick={download}><Download className="mr-1.5 h-4 w-4" />Export</Button>
          </div>
        </div>
        <Card className="overflow-hidden rounded-xl shadow-sm">
          <Table>
            <TableHeader>
              <TableRow><TableHead>Date and time</TableHead><TableHead>Person</TableHead><TableHead>Contact</TableHead><TableHead>Direction</TableHead><TableHead>Status</TableHead><TableHead className="text-right">Talk time</TableHead></TableRow>
            </TableHeader>
            <TableBody>
              {(data?.rows ?? []).map((r) => (
                <TableRow key={r.id}>
                  <TableCell className="tabular-nums">{when(r.created_at)}</TableCell><TableCell>{nameOf(r.agent_id)}</TableCell><TableCell>{r.contact || "—"}</TableCell>
                  <TableCell className="capitalize">{r.direction ?? "—"}</TableCell><TableCell className="capitalize">{r.status ?? "—"}</TableCell>
                  <TableCell className="text-right tabular-nums">{fmtTalk(r.conversation_duration ?? 0)}</TableCell>
                </TableRow>
              ))}
              {!isLoading && !data?.rows.length && <TableRow><TableCell colSpan={6} className="py-8 text-center text-sm text-muted-foreground">No calls in these dates.</TableCell></TableRow>}
            </TableBody>
          </Table>
          <div className="flex items-center justify-end gap-2 border-t px-4 py-2 text-sm">
            <Button variant="outline" size="sm" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</Button>
            <span className="tabular-nums text-muted-foreground">{page + 1} / {pages}</span>
            <Button variant="outline" size="sm" disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>Next</Button>
          </div>
        </Card>
      </div>
    </DashboardLayout>
  );
}
