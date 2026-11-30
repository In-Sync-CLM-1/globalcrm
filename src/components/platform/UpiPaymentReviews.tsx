import { useCallback, useEffect, useState } from "react";
import { format } from "date-fns";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Loader2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useNotification } from "@/hooks/useNotification";

type Row = {
  id: string;
  amount: number;
  transaction_type: string;
  created_at: string;
  metadata: { utr?: string; upi_order_no?: string } | null;
  organizations: { name: string } | null;
};

const inr = (n: number) =>
  new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2 }).format(n || 0);

/** UPI payments a client says they made (UTR entered) that Paytm did not confirm. Shown only when any are waiting. */
export function UpiPaymentReviews() {
  const notify = useNotification();
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data } = await supabase.functions.invoke("upi-payment", { body: { action: "list_review" } });
    setRows((data?.rows as Row[]) || []);
  }, []);

  useEffect(() => { load().catch(() => undefined); }, [load]);

  async function act(id: string, action: "approve" | "reject") {
    if (action === "reject" && !window.confirm("Reject this payment? The client's account will not be credited.")) return;
    setBusy(id);
    try {
      const { data, error } = await supabase.functions.invoke("upi-payment", { body: { action, payment_transaction_id: id } });
      if (error || data?.error) throw new Error(data?.error || error?.message);
      notify.success(action === "approve" ? "Payment approved" : "Payment rejected", action === "approve" ? "The client's account has been credited." : "");
      await load();
    } catch (e) {
      notify.error("Could not update", (e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  if (!rows.length) return null;

  return (
    <Card className="border-amber-300">
      <CardHeader className="pb-3"><CardTitle className="text-base">UPI payments to approve</CardTitle></CardHeader>
      <CardContent className="space-y-2">
        <p className="text-xs text-muted-foreground">Paytm did not confirm these. Check the UTR in the bank or Paytm before approving.</p>
        {rows.map((r) => (
          <div key={r.id} className="flex flex-col gap-2 rounded-md border p-3 text-sm sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="font-medium">{r.organizations?.name ?? "—"} · {inr(Number(r.amount))}</p>
              <p className="text-xs text-muted-foreground">
                {r.transaction_type === "wallet_topup" ? "Wallet top-up" : "Subscription"} · UTR {r.metadata?.utr ?? "—"} · {format(new Date(r.created_at), "d MMM, HH:mm")}
              </p>
            </div>
            <div className="flex gap-2">
              <Button size="sm" disabled={busy === r.id} onClick={() => act(r.id, "approve")}>
                {busy === r.id ? <Loader2 className="h-4 w-4 animate-spin" /> : "Approve"}
              </Button>
              <Button size="sm" variant="outline" disabled={busy === r.id} onClick={() => act(r.id, "reject")}>Reject</Button>
            </div>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
