// UPI QR payments (replaces Razorpay for orgs with organization_settings.upi_qr_payments).
//
// The client is shown a UPI QR for the exact amount, payable to Prosync's
// Paytm for Business UPI ID with our order number in `tr`. Payment is confirmed
// by polling Paytm's (unofficial) merchant status endpoint by MID + order
// number, checking status, order number and exact amount. If Paytm cannot
// confirm, the client enters the UTR and a platform admin approves it.
//
// Actions: start | check | check_recent | submit_utr | list_review | approve | reject
// Secrets: PAYTM_MID, UPI_VPA, UPI_PAYEE_NAME (optional), PAYTM_STATUS_URL (optional)
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.58.0';
import { applyPayment, effectivePaymentFor, gstSplit } from '../_shared/applyPayment.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

const METHOD = 'upi_qr';
const STATUS_URL = Deno.env.get('PAYTM_STATUS_URL') || 'https://securegw.paytm.in/merchant-status/getTxnStatus';
const toPaise = (n: number | string) => Math.round(Number(n) * 100);
const round2 = (n: number) => Math.round(n * 100) / 100;

function upiConfig() {
  const mid = Deno.env.get('PAYTM_MID') || '';
  const vpa = Deno.env.get('UPI_VPA') || '';
  const payee = Deno.env.get('UPI_PAYEE_NAME') || 'Prosync AI Solutions';
  return { mid, vpa, payee, ready: !!mid && !!vpa };
}

function upiLink(vpa: string, payee: string, amount: number, orderNo: string, note: string) {
  const q = new URLSearchParams({ pa: vpa, pn: payee, am: amount.toFixed(2), cu: 'INR', tr: orderNo, tn: note });
  return `upi://pay?${q.toString()}`;
}

/** Ask Paytm whether order `orderNo` was paid in full. Any doubt = not confirmed. */
async function paytmConfirmed(orderNo: string, amount: number) {
  const { mid } = upiConfig();
  if (!mid) return { paid: false, reason: 'not_configured' };
  try {
    const url = `${STATUS_URL}?JsonData=${encodeURIComponent(JSON.stringify({ MID: mid, ORDERID: orderNo }))}`;
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 10000);
    const res = await fetch(url, { headers: { Accept: 'application/json' }, signal: ctl.signal });
    clearTimeout(t);
    const d = await res.json().catch(() => ({}));
    if (d?.STATUS !== 'TXN_SUCCESS') return { paid: false, reason: String(d?.STATUS || 'pending') };
    if (d?.ORDERID !== orderNo) return { paid: false, reason: 'order_mismatch' };
    if (!/^\d+(\.\d{1,2})?$/.test(String(d?.TXNAMOUNT ?? '')) || toPaise(d.TXNAMOUNT) !== toPaise(amount)) {
      return { paid: false, reason: 'amount_mismatch' };
    }
    if ((d?.CURRENCY ?? 'INR') !== 'INR') return { paid: false, reason: 'currency_mismatch' };
    const utr = String(d?.BANKTXNID || '').trim();
    const txnId = String(d?.TXNID || '').trim();
    if (!utr && !txnId) return { paid: false, reason: 'missing_reference' };
    return { paid: true, utr, txnId, txnDate: d?.TXNDATE ?? null };
  } catch (_) {
    return { paid: false, reason: 'paytm_unreachable' };
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });
  try {
    const authHeader = req.headers.get('Authorization');
    if (!authHeader) return json({ error: 'Unauthorized' }, 401);
    const authClient = createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_ANON_KEY') ?? '');
    const { data: { user } } = await authClient.auth.getUser(authHeader.replace('Bearer ', ''));
    if (!user) return json({ error: 'Unauthorized' }, 401);
    const db = createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '');

    const { data: me } = await db
      .from('profiles')
      .select('org_id, is_platform_admin, first_name, last_name')
      .eq('id', user.id)
      .single();
    const isAdmin = !!me?.is_platform_admin;
    const myName = [me?.first_name, me?.last_name].filter(Boolean).join(' ') || user.email || 'admin';
    const canUseOrg = (orgId: string) => isAdmin || me?.org_id === orgId;

    const body = await req.json().catch(() => ({}));
    const action = String(body.action || '');

    const loadTxn = async (id: string) => {
      const { data } = await db.from('payment_transactions').select('*').eq('id', id).maybeSingle();
      if (!data || data.payment_method !== METHOD) throw new Error('Payment not found.');
      if (!canUseOrg(data.org_id)) throw new Error('Payment not found.');
      return data;
    };

    // Mark success exactly once (guarded update), then credit.
    const complete = async (txn: any, ref: { utr?: string; txnId?: string; via: string; by?: string }) => {
      const nowIso = new Date().toISOString();
      const { data: claimed } = await db
        .from('payment_transactions')
        .update({
          payment_status: 'success',
          completed_at: nowIso,
          updated_at: nowIso,
          metadata: { ...txn.metadata, utr: ref.utr || txn.metadata?.utr || null, paytm_txn_id: ref.txnId || null, confirmed_via: ref.via, confirmed_by: ref.by || null },
        })
        .eq('id', txn.id)
        .in('payment_status', ['initiated', 'processing'])
        .select('id');
      if (!claimed?.length) return { already: true };
      const utr = ref.utr || txn.metadata?.utr || '';
      const refSuffix = utr ? ` · UTR ${utr}` : '';
      const r = await applyPayment(db, {
        org_id: txn.org_id,
        payment_for: txn.transaction_type === 'subscription_payment' ? 'subscription' : 'wallet',
        amount: Number(txn.amount),
        payment_transaction_id: txn.id,
        billing_period: txn.metadata?.billing_period || null,
        invoice_id: txn.invoice_id || null,
        wallet_description: `Wallet top-up by UPI (excl. GST)${refSuffix}`,
        admin_reason: ref.via === 'admin' ? `UTR approved by ${ref.by}` : null,
        created_by: ref.via === 'admin' ? user.id : null,
        clear_wallet_reserve: false,
        receipt_ref: `UPI${refSuffix}`,
      });
      return { already: false, ...r };
    };

    const checkOne = async (txn: any) => {
      if (txn.payment_status === 'success') return { status: 'success' };
      if (txn.payment_status === 'failed') return { status: 'failed', reason: txn.failure_reason };
      const r = await paytmConfirmed(txn.metadata?.upi_order_no, Number(txn.amount));
      if (r.paid) {
        await complete(txn, { utr: r.utr, txnId: r.txnId, via: 'paytm' });
        return { status: 'success' };
      }
      return { status: txn.payment_status === 'processing' ? 'review' : 'pending', reason: r.reason };
    };

    if (action === 'start') {
      const cfg = upiConfig();
      if (!cfg.ready) return json({ error: 'UPI payments are not set up yet. Please try again later.' }, 400);
      const orgId = String(body.org_id || '');
      if (!orgId || !canUseOrg(orgId)) return json({ error: 'Organisation not found.' }, 403);
      const { data: os } = await db.from('organization_settings').select('upi_qr_payments, allow_low_recharge').eq('org_id', orgId).maybeSingle();
      if (!os?.upi_qr_payments) return json({ error: 'UPI payments are not switched on for this organisation.' }, 400);

      let paymentFor: 'wallet' | 'subscription' = body.payment_for === 'subscription' ? 'subscription' : 'wallet';
      paymentFor = await effectivePaymentFor(db, orgId, paymentFor);
      const invoiceId: string | null = body.invoice_id || null;
      let total: number;
      if (invoiceId) {
        const { data: inv } = await db.from('subscription_invoices').select('org_id, total_amount, paid_amount, payment_status').eq('id', invoiceId).maybeSingle();
        if (!inv || inv.org_id !== orgId || !['pending', 'overdue'].includes(inv.payment_status)) return json({ error: 'This invoice is not open for payment.' }, 400);
        total = round2(Number(inv.total_amount || 0) - Number(inv.paid_amount || 0));
        paymentFor = 'subscription';
      } else {
        const base = Number(body.amount);
        if (!(base > 0)) return json({ error: 'Amount must be greater than zero.' }, 400);
        if (paymentFor === 'wallet') {
          const min = os?.allow_low_recharge ? 500 : 5000;
          if (base < min) return json({ error: `Minimum wallet recharge is ₹${min}.` }, 400);
        }
        const { data: pricing } = await db.from('subscription_pricing').select('gst_percentage').eq('is_active', true).single();
        total = round2(base * (1 + Number(pricing?.gst_percentage ?? 18) / 100));
      }
      if (!(total >= 1)) return json({ error: 'Nothing to pay.' }, 400);

      const { baseAmount, gstAmount } = await gstSplit(db, total);
      const orderNo = `GC${Date.now()}${Math.floor(Math.random() * 900 + 100)}`;
      const note = paymentFor === 'wallet' ? 'globalcrm wallet top-up' : 'globalcrm subscription';
      const nowIso = new Date().toISOString();
      const { data: txn, error } = await db
        .from('payment_transactions')
        .insert({
          org_id: orgId,
          invoice_id: invoiceId,
          transaction_type: paymentFor === 'subscription' ? 'subscription_payment' : 'wallet_topup',
          amount: total,
          payment_status: 'initiated',
          payment_method: METHOD,
          initiated_by: user.id,
          initiated_at: nowIso,
          metadata: { upi_order_no: orderNo, vpa: cfg.vpa, base_amount: baseAmount, gst_amount: gstAmount, billing_period: body.billing_period || null },
        })
        .select('id')
        .single();
      if (error) throw error;
      return json({
        payment_transaction_id: txn.id,
        order_no: orderNo,
        amount: total,
        vpa: cfg.vpa,
        payee: cfg.payee,
        upi_link: upiLink(cfg.vpa, cfg.payee, total, orderNo, note),
      });
    }

    if (action === 'check') {
      const txn = await loadTxn(String(body.payment_transaction_id || ''));
      return json(await checkOne(txn));
    }

    if (action === 'check_recent') {
      // Billing page load: confirm any UPI payment of the last 24 h the client closed the window on.
      const orgId = String(body.org_id || '');
      if (!orgId || !canUseOrg(orgId)) return json({ confirmed: 0 });
      const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
      const { data: rows } = await db
        .from('payment_transactions')
        .select('*')
        .eq('org_id', orgId)
        .eq('payment_method', METHOD)
        .in('payment_status', ['initiated', 'processing'])
        .gte('created_at', since);
      let confirmed = 0;
      for (const t of rows ?? []) if ((await checkOne(t)).status === 'success') confirmed++;
      return json({ confirmed });
    }

    if (action === 'submit_utr') {
      const txn = await loadTxn(String(body.payment_transaction_id || ''));
      const utr = String(body.utr || '').replace(/\s/g, '');
      if (!/^\d{12}$/.test(utr)) return json({ error: 'The UTR is the 12-digit number in your UPI app\'s payment details.' }, 400);
      if (txn.payment_status === 'success') return json({ status: 'success' });
      const first = await checkOne(txn);
      if (first.status === 'success') return json({ status: 'success' });
      const { data: dup } = await db.from('payment_transactions').select('id').eq('payment_method', METHOD).neq('id', txn.id).eq('metadata->>utr', utr).limit(1);
      if (dup?.length) return json({ error: 'This UTR has already been used for another payment.' }, 400);
      await db
        .from('payment_transactions')
        .update({ payment_status: 'processing', updated_at: new Date().toISOString(), metadata: { ...txn.metadata, utr, utr_submitted_by: user.id, utr_submitted_at: new Date().toISOString() } })
        .eq('id', txn.id);

      // Tell the platform admins (best effort).
      try {
        const key = Deno.env.get('RESEND_API_KEY');
        const { data: admins } = await db.from('profiles').select('email').eq('is_platform_admin', true);
        const { data: org } = await db.from('organizations').select('name').eq('id', txn.org_id).maybeSingle();
        const to = (admins ?? []).map((a: any) => a.email).filter(Boolean);
        if (key && to.length) {
          await fetch('https://api.resend.com/emails', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
            body: JSON.stringify({
              from: 'In-Sync Billing <notifications@globalcrm.in-sync.co.in>',
              to,
              subject: `UPI payment to approve: ${org?.name ?? 'client'} ₹${Number(txn.amount).toFixed(2)}`,
              html: `<p>${org?.name ?? 'A client'} says they paid <b>₹${Number(txn.amount).toFixed(2)}</b> by UPI (UTR <b>${utr}</b>), but Paytm has not confirmed it.</p><p>Check the UTR in the bank or Paytm, then approve or reject it in GlobalCRM &gt; Platform Admin &gt; UPI payments to approve.</p>`,
            }),
          });
        }
      } catch (_) { /* non-critical */ }
      return json({ status: 'review' });
    }

    if (action === 'list_review') {
      if (!isAdmin) return json({ error: 'Only platform admins.' }, 403);
      const { data } = await db
        .from('payment_transactions')
        .select('id, org_id, amount, transaction_type, metadata, created_at, organizations(name)')
        .eq('payment_method', METHOD)
        .eq('payment_status', 'processing')
        .order('created_at', { ascending: true });
      return json({ rows: data ?? [] });
    }

    if (action === 'approve' || action === 'reject') {
      if (!isAdmin) return json({ error: 'Only platform admins.' }, 403);
      const txn = await loadTxn(String(body.payment_transaction_id || ''));
      if (txn.payment_status !== 'processing') return json({ error: 'This payment is no longer waiting for approval.' }, 400);
      if (action === 'reject') {
        await db
          .from('payment_transactions')
          .update({ payment_status: 'failed', failure_reason: `UTR rejected by ${myName}`, updated_at: new Date().toISOString() })
          .eq('id', txn.id);
        return json({ status: 'failed' });
      }
      const r = await complete(txn, { via: 'admin', by: myName });
      return json({ status: 'success', ...r });
    }

    return json({ error: 'Unknown action.' }, 400);
  } catch (e) {
    console.error('upi-payment error:', e);
    return json({ error: e instanceof Error ? e.message : 'Something went wrong.' }, 400);
  }
});
