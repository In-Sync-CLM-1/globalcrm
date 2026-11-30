import { useEffect, useRef, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { CheckCircle2, Loader2, Smartphone, Clock } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";

const POLL_MS = 5000;
const UTR_AFTER_MS = 10 * 60 * 1000;

const inr = (n: number) =>
  new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2 }).format(n || 0);

export interface UpiPayRequest {
  orgId: string;
  paymentFor: "wallet" | "subscription";
  /** Amount before GST (ignored when invoiceId is given — the invoice's balance is charged). */
  amount?: number;
  billingPeriod?: string;
  invoiceId?: string;
}

interface Props {
  request: UpiPayRequest | null;
  onClose: () => void;
  onPaid: () => void;
}

type Started = { payment_transaction_id: string; amount: number; vpa: string; payee: string; upi_link: string };

async function call(body: Record<string, unknown>) {
  const { data, error } = await supabase.functions.invoke("upi-payment", { body });
  if (error) {
    let msg = error.message;
    try { msg = (await (error as any).context?.json())?.error || msg; } catch { /* keep */ }
    throw new Error(msg);
  }
  if (data?.error) throw new Error(data.error);
  return data;
}

export function UpiPayDialog({ request, onClose, onPaid }: Props) {
  const [started, setStarted] = useState<Started | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<"pending" | "success" | "review">("pending");
  const [showUtr, setShowUtr] = useState(false);
  const [utr, setUtr] = useState("");
  const [utrBusy, setUtrBusy] = useState(false);
  const [utrError, setUtrError] = useState<string | null>(null);
  const startedAt = useRef(0);
  const onPaidRef = useRef(onPaid);
  onPaidRef.current = onPaid;
  const isMobile = typeof navigator !== "undefined" && /Android|iPhone|iPad/i.test(navigator.userAgent);

  // Start a payment each time the dialog opens.
  useEffect(() => {
    if (!request) return;
    setStarted(null); setError(null); setStatus("pending"); setShowUtr(false); setUtr(""); setUtrError(null);
    startedAt.current = Date.now();
    call({
      action: "start",
      org_id: request.orgId,
      payment_for: request.paymentFor,
      amount: request.amount,
      billing_period: request.billingPeriod,
      invoice_id: request.invoiceId,
    }).then(setStarted).catch((e) => setError(e.message));
  }, [request]);

  // Poll Paytm while waiting.
  useEffect(() => {
    if (!started || status !== "pending") return;
    const id = setInterval(async () => {
      if (Date.now() - startedAt.current > UTR_AFTER_MS) setShowUtr(true);
      try {
        const r = await call({ action: "check", payment_transaction_id: started.payment_transaction_id });
        if (r.status === "success") { setStatus("success"); onPaidRef.current(); }
      } catch { /* keep polling */ }
    }, POLL_MS);
    return () => clearInterval(id);
  }, [started, status]);

  async function submitUtr() {
    if (!started) return;
    setUtrBusy(true); setUtrError(null);
    try {
      const r = await call({ action: "submit_utr", payment_transaction_id: started.payment_transaction_id, utr });
      if (r.status === "success") { setStatus("success"); onPaidRef.current(); } else setStatus("review");
    } catch (e: any) {
      setUtrError(e.message);
    } finally {
      setUtrBusy(false);
    }
  }

  return (
    <Dialog open={!!request} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Pay by UPI</DialogTitle>
          <DialogDescription>Scan with GPay, PhonePe, Paytm, BHIM or any UPI app. Do not change the amount.</DialogDescription>
        </DialogHeader>

        {error && <p className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">{error}</p>}

        {!error && !started && (
          <div className="flex items-center justify-center py-10 text-sm text-muted-foreground">
            <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Preparing your QR code…
          </div>
        )}

        {started && status === "success" && (
          <div className="flex flex-col items-center gap-2 py-8 text-center">
            <CheckCircle2 className="h-12 w-12 text-emerald-600" />
            <p className="text-lg font-semibold">Payment received</p>
            <p className="text-sm text-muted-foreground">{inr(started.amount)} has been credited to your account.</p>
            <Button className="mt-3" onClick={onClose}>Done</Button>
          </div>
        )}

        {started && status === "review" && (
          <div className="flex flex-col items-center gap-2 py-8 text-center">
            <Clock className="h-12 w-12 text-amber-600" />
            <p className="text-lg font-semibold">We are checking your payment</p>
            <p className="text-sm text-muted-foreground">Your account will be credited as soon as we confirm UTR {utr}. You can close this window.</p>
            <Button className="mt-3" variant="outline" onClick={onClose}>Close</Button>
          </div>
        )}

        {started && status === "pending" && (
          <div className="space-y-4">
            <div className="text-center">
              <p className="text-3xl font-bold">{inr(started.amount)}</p>
              <p className="text-xs text-muted-foreground">to {started.payee} · {started.vpa}</p>
            </div>
            <div className="flex justify-center rounded-lg border bg-white p-4">
              <QRCodeSVG value={started.upi_link} size={220} level="M" />
            </div>
            {isMobile && (
              <Button asChild className="w-full gap-2">
                <a href={started.upi_link}><Smartphone className="h-4 w-4" /> Open UPI app</a>
              </Button>
            )}
            <p className="flex items-center justify-center text-xs text-muted-foreground">
              <Loader2 className="mr-1.5 h-3 w-3 animate-spin" /> Waiting for your payment — this updates by itself.
            </p>

            {showUtr ? (
              <div className="space-y-2 rounded-md border p-3">
                <Label htmlFor="upi-utr" className="text-sm">Paid but not confirmed? Enter the 12-digit UTR from your UPI app</Label>
                <div className="flex gap-2">
                  <Input id="upi-utr" inputMode="numeric" maxLength={12} value={utr} onChange={(e) => setUtr(e.target.value.replace(/\D/g, ""))} placeholder="e.g. 432198765432" />
                  <Button onClick={submitUtr} disabled={utrBusy || utr.length !== 12}>
                    {utrBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : "Submit"}
                  </Button>
                </div>
                {utrError && <p className="text-xs text-destructive">{utrError}</p>}
              </div>
            ) : (
              <button type="button" className="w-full text-center text-xs text-muted-foreground underline-offset-2 hover:underline" onClick={() => setShowUtr(true)}>
                Already paid and it still shows waiting?
              </button>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
