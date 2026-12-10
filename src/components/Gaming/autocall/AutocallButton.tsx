import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { PhoneForwarded, PhoneOff } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useNotification } from "@/hooks/useNotification";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { statusOf } from "../attendance/ajimosAttendance";

interface Row {
  user_id: string; name: string; signed_in: boolean; status: string | null;
  list: { id: string; status: "running" | "stopped" | "finished"; note: string; created_at: string; total: number; called: number; skipped: number } | null;
}
interface Props {
  /** The caller in the Assigned to filter, if any. */
  callerId?: string;
  /** The Pipeline filter in words. */
  filterText: string;
  filterKey: unknown;
  /** How many of this caller's contacts match the filter, and their ids. */
  count: (callerId: string) => Promise<number>;
  ids: (callerId: string) => Promise<string[]>;
}

function useAutocallBoard({ filterText, ids }: Pick<Props, "filterText" | "ids">) {
  const notify = useNotification();
  const client = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const board = useQuery({
    queryKey: ["ajimos-autocall-board"],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("ajimos_autocall_board" as never);
      if (error) throw error;
      return (data ?? []) as unknown as Row[];
    },
    refetchInterval: 10_000,
  });

  const act = async (id: string, work: () => Promise<void>) => {
    setBusy(id);
    try { await work(); } catch (e) { notify.error("Autocall not changed", (e as { message?: string })?.message || "Please try again."); }
    await client.invalidateQueries({ queryKey: ["ajimos-autocall-board"] });
    setBusy(null);
  };
  const start = (r: Row) => act(r.user_id, async () => {
    const { data, error } = await supabase.rpc("ajimos_autocall_start" as never, { _user: r.user_id, _contacts: await ids(r.user_id), _note: filterText } as never);
    if (error) throw error;
    const done = data as unknown as { total: number; left_out: number };
    notify.success(`Autocall started for ${r.name}`,
      `${done.total} contacts in the list${done.left_out ? `, ${done.left_out} left out (Do Not Contact)` : ""}. ${r.status === "online" ? "Dialling starts in a few seconds." : "Dialling starts when they are Online."}`);
  });
  const stop = (r: Row) => act(r.user_id, async () => {
    const { error } = await supabase.rpc("ajimos_autocall_stop" as never, { _list: r.list!.id } as never);
    if (error) throw error;
    notify.success(`Autocall stopped for ${r.name}`, "A call already open carries on.");
  });

  return { board, rows: board.data ?? [], busy, start, stop };
}

/**
 * Managers: starts autocall for the caller chosen in the Pipeline's Assigned to filter, with the contacts that filter shows.
 * With no caller in the filter it opens the list of callers.
 */
export function AutocallButton(p: Props) {
  const [open, setOpen] = useState(false);
  const { rows, busy, start, stop } = useAutocallBoard(p);
  const row = rows.find((r) => r.user_id === p.callerId);
  const matches = useQuery({
    queryKey: ["ajimos-autocall-matches", p.filterKey, row?.user_id],
    queryFn: () => p.count(row!.user_id),
    enabled: !!row,
    staleTime: 0,
  });
  if (!row) {
    return (
      <>
        <Button variant="outline" onClick={() => setOpen(true)}><PhoneForwarded className="mr-2 h-4 w-4" />Autocall</Button>
        {open && <AutocallDialog {...p} onClose={() => setOpen(false)} />}
      </>
    );
  }
  const running = row.list?.status === "running" ? row.list : null;
  const first = row.name.split(" ")[0];
  return (
    <>
      {running && (
        <Button variant="outline" disabled={!!busy} onClick={() => stop(row)} title={`${row.name}: ${running.note}`}>
          <PhoneOff className="mr-2 h-4 w-4" />Stop autocall · {running.called} of {running.total} called
        </Button>
      )}
      {/* A running list from this same filter needs no second start. */}
      {running?.note !== p.filterText && (
        <Button variant="outline" disabled={!!busy || !matches.data} onClick={() => start(row)}>
          <PhoneForwarded className="mr-2 h-4 w-4" />
          {busy ? "Please wait…" : `Start autocall for ${first}${matches.data === undefined ? "" : ` (${matches.data})`}`}
        </Button>
      )}
    </>
  );
}

function AutocallDialog({ filterText, filterKey, count, ids, onClose }: Props & { onClose: () => void }) {
  const [replace, setReplace] = useState<Row | null>(null);
  const { board, rows, busy, start, stop } = useAutocallBoard({ filterText, ids });
  const matches = useQuery({
    queryKey: ["ajimos-autocall-matches", filterKey, rows.map((r) => r.user_id).join(",")],
    queryFn: async () => Object.fromEntries(await Promise.all(rows.map(async (r) => [r.user_id, await count(r.user_id)] as const))) as Record<string, number>,
    enabled: rows.length > 0,
    staleTime: 0,
  });

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Autocall</DialogTitle>
          <DialogDescription>
            Filter: <span className="font-medium text-foreground">{filterText}</span>. Each caller gets only the contacts assigned to them.
          </DialogDescription>
        </DialogHeader>
        <Table>
          <TableHeader><TableRow><TableHead>Caller</TableHead><TableHead className="text-right">Match the filter</TableHead><TableHead>Current list</TableHead><TableHead /></TableRow></TableHeader>
          <TableBody>
            {rows.map((r) => {
              const s = statusOf(r.status);
              const n = matches.data?.[r.user_id];
              const on = r.list?.status === "running";
              return (
                <TableRow key={r.user_id}>
                  <TableCell>
                    <p className="font-medium">{r.name}</p>
                    <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      <span className={`h-2 w-2 rounded-full ${s?.dot ?? "bg-slate-300"}`} />{s?.label ?? (r.signed_in ? "Signed in" : "Not signed in")}
                    </p>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{matches.isError ? "—" : n ?? "…"}</TableCell>
                  <TableCell>
                    {r.list ? (
                      <>
                        <p className="tabular-nums">{r.list.called} of {r.list.total} called{r.list.skipped ? `, ${r.list.skipped} skipped` : ""}</p>
                        <p className="max-w-56 truncate text-xs text-muted-foreground" title={r.list.note}>
                          {on ? (r.status === "online" ? "Running" : "Waiting for Online") : r.list.status === "finished" ? "Finished" : "Stopped"} · {r.list.note}
                        </p>
                      </>
                    ) : <span className="text-muted-foreground">None</span>}
                  </TableCell>
                  <TableCell>
                    <div className="flex justify-end gap-2">
                      {on && <Button size="sm" variant="outline" disabled={!!busy} onClick={() => stop(r)}>Stop</Button>}
                      <Button size="sm" variant={on ? "outline" : "default"} disabled={!!busy || !n} onClick={() => (on ? setReplace(r) : start(r))}>
                        {busy === r.user_id ? "Please wait…" : on ? "Replace" : "Start autocall"}
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              );
            })}
            {board.isLoading && <TableRow><TableCell colSpan={4} className="py-6 text-center text-muted-foreground">Loading…</TableCell></TableRow>}
            {board.isError && <TableRow><TableCell colSpan={4} className="py-6 text-center text-muted-foreground">Autocall could not be loaded.</TableCell></TableRow>}
          </TableBody>
        </Table>
        <AlertDialog open={!!replace} onOpenChange={(o) => !o && setReplace(null)}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Replace {replace?.name}'s list?</AlertDialogTitle>
              <AlertDialogDescription>
                {replace?.list ? replace.list.total - replace.list.called - replace.list.skipped : 0} contacts in the running list have not been called. The new list uses the filter: {filterText}.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Keep the running list</AlertDialogCancel>
              <AlertDialogAction onClick={() => { const r = replace; if (r) void start(r); }}>Replace</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </DialogContent>
    </Dialog>
  );
}
