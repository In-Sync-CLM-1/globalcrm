import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Loader2, Phone } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { PhoneCallTarget } from "@/components/PhoneApp/PhoneCallDialog";
import { useDialixaStatus } from "@/hooks/useDialixa";
import { useDialixa } from "./DialixaProvider";

/** Opens the number box in the softphone. Shown only to callers who have a Dialuno seat. */
export function QuickCallButton() {
  const { data: status } = useDialixaStatus();
  const { openQuickCall } = useDialixa();
  if (!status?.enabled || !status.extension) return null;
  return <Button variant="outline" onClick={openQuickCall}><Phone className="h-4 w-4 mr-2" />Quick call</Button>;
}

/** Type a number and call it. A new number is saved as the caller's contact, so the call is recorded. */
export function QuickCallForm({ canCall, onCall }: { canCall: boolean; onCall: (t: PhoneCallTarget) => void }) {
  const queryClient = useQueryClient();
  const [number, setNumber] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => { box.current?.focus(); }, []);

  const call = async () => {
    setBusy(true); setError("");
    const { data, error: failed } = await supabase.rpc("ajimos_quick_call" as never, { _number: number, _name: name || null } as never);
    setBusy(false);
    if (failed || !data) { setError(failed?.message || "The call could not be started. Try again."); return; }
    queryClient.invalidateQueries({ queryKey: ["pipeline-contacts"] });
    onCall(data as unknown as PhoneCallTarget);
  };

  return (
    <form className="space-y-3 pt-3" onSubmit={(e) => { e.preventDefault(); if (!busy && canCall && number.trim()) call(); }}>
      <div className="space-y-1">
        <Label htmlFor="qc-number">Phone number</Label>
        <Input id="qc-number" ref={box} type="tel" inputMode="tel" autoComplete="off" placeholder="10-digit mobile number" maxLength={20}
          value={number} onChange={(e) => { setNumber(e.target.value.replace(/[^\d+\s()-]/g, "")); setError(""); }} />
      </div>
      <div className="space-y-1">
        <Label htmlFor="qc-name">Name (optional)</Label>
        <Input id="qc-name" autoComplete="off" maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
      </div>
      {error && <p className="text-sm text-destructive">{error}</p>}
      <Button type="submit" className="w-full" disabled={busy || !canCall || number.replace(/\D/g, "").length < 10}>
        {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Phone className="mr-2 h-4 w-4" />} Call
      </Button>
    </form>
  );
}
