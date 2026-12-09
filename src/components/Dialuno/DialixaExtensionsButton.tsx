import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Headphones } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useNotification } from "@/hooks/useNotification";
import { useOrgContext } from "@/hooks/useOrgContext";
import { useUserRole } from "@/hooks/useUserRole";
import { AJIMOS_ORG_ID } from "@/components/Gaming/gamingStats";
import { useDialixaStatus } from "@/hooks/useDialixa";

interface Row { user_id: string; name: string; extension: string | null; sip_username: string | null; has_password: boolean }

/** Ajimos admins: which Dialuno agent belongs to which caller. */
export function DialixaExtensionsButton() {
  const { effectiveOrgId } = useOrgContext();
  const { isAdmin, isSuperAdmin } = useUserRole();
  const [open, setOpen] = useState(false);
  const allowed = effectiveOrgId === AJIMOS_ORG_ID && (isAdmin || isSuperAdmin);
  const { data: rows, error } = useQuery({
    queryKey: ["dialixa-extensions"],
    queryFn: async (): Promise<Row[]> => {
      const { data, error: err } = await supabase.rpc("dialixa_extensions_list" as never);
      if (err) throw err;
      return (data ?? []) as unknown as Row[];
    },
    enabled: allowed && open,
  });
  if (!allowed) return null;
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline"><Headphones className="mr-2 h-4 w-4" /> Dialuno callers</Button>
      </DialogTrigger>
      <DialogContent className="max-h-[85vh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Dialuno callers</DialogTitle>
          <DialogDescription>
            A user with a Dialuno agent ID calls through Dialuno. Enter the agent ID, and the WebRTC login and password shown for that agent in the Dialuno console. Leave the agent ID empty to take calling away. A saved password cannot be shown again.
          </DialogDescription>
        </DialogHeader>
        {error ? <p className="text-sm text-destructive">The list could not be loaded.</p>
          : !rows ? <p className="text-sm text-muted-foreground">Loading…</p>
          : <div className="space-y-2">{rows.map((r) => <ExtensionRow key={r.user_id} row={r} />)}</div>}
        <CallGapSetting />
      </DialogContent>
    </Dialog>
  );
}

/** The gap between calls when a caller calls one contact after another. */
function CallGapSetting() {
  const notify = useNotification();
  const queryClient = useQueryClient();
  const { data: status } = useDialixaStatus();
  const [value, setValue] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const shown = value ?? String(status?.next_call_gap ?? 3);
  const save = async () => {
    const seconds = Number(shown);
    if (!Number.isInteger(seconds) || seconds < 0 || seconds > 600) { notify.error("Not saved", "Enter 0 to 600 seconds."); return; }
    setSaving(true);
    const { error } = await supabase.rpc("dialixa_set_call_gap" as never, { _seconds: seconds } as never);
    setSaving(false);
    if (error) { notify.error("Not saved", error); return; }
    setValue(null);
    notify.success("Saved", `Gap between calls: ${seconds} seconds`);
    queryClient.invalidateQueries({ queryKey: ["my-dialixa-status"] });
  };
  return (
    <div className="mt-4 flex flex-wrap items-center gap-2 border-t pt-4">
      <span className="text-sm font-medium">Gap between calls</span>
      <Input aria-label="Gap between calls in seconds" className="w-24" inputMode="numeric" value={shown} onChange={(e) => setValue(e.target.value.replace(/\D/g, ""))} />
      <span className="text-sm text-muted-foreground">seconds, after the outcome is saved, before the next contact is called.</span>
      <Button size="sm" onClick={save} disabled={saving}>{saving ? "Saving…" : "Save"}</Button>
    </div>
  );
}

function ExtensionRow({ row }: { row: Row }) {
  const notify = useNotification();
  const queryClient = useQueryClient();
  const [ext, setExt] = useState(row.extension ?? "");
  const [login, setLogin] = useState(row.sip_username ?? "");
  const [password, setPassword] = useState("");
  const [saving, setSaving] = useState(false);

  const save = async () => {
    setSaving(true);
    const { error } = await supabase.rpc("dialixa_set_extension" as never, {
      _user_id: row.user_id, _extension: ext, _sip_username: login || null, _sip_password: password || null,
    } as never);
    setSaving(false);
    if (error) { notify.error("Not saved", error); return; }
    setPassword("");
    notify.success("Saved", row.name);
    queryClient.invalidateQueries({ queryKey: ["dialixa-extensions"] });
    queryClient.invalidateQueries({ queryKey: ["my-dialixa-status"] });
  };

  return (
    <div className="grid items-center gap-2 rounded-md border p-2 sm:grid-cols-[1.2fr_1fr_1fr_1fr_auto]">
      <span className="text-sm font-medium">{row.name}</span>
      <Input aria-label={`Dialuno agent ID of ${row.name}`} placeholder="Agent ID" inputMode="numeric" value={ext} onChange={(e) => setExt(e.target.value.replace(/\D/g, ""))} />
      <Input aria-label={`Softphone login of ${row.name}`} placeholder="WebRTC login" autoComplete="off" value={login} onChange={(e) => setLogin(e.target.value)} />
      <Input aria-label={`Softphone password of ${row.name}`} type="password" autoComplete="new-password" placeholder={row.has_password ? "Password saved" : "Password"} value={password} onChange={(e) => setPassword(e.target.value)} />
      <Button size="sm" onClick={save} disabled={saving}>{saving ? "Saving…" : "Save"}</Button>
    </div>
  );
}
