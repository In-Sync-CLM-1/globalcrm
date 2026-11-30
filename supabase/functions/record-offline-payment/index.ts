import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.58.0';
import { applyPayment, effectivePaymentFor, gstSplit } from '../_shared/applyPayment.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

type PaymentFor = 'wallet' | 'subscription';
type OfflineMethod = 'bank_transfer' | 'upi' | 'cheque' | 'cash' | 'card_machine' | 'other';

interface RecordRequest {
  org_id: string;
  payment_for: PaymentFor;
  amount: number;
  method: OfflineMethod;
  reference?: string;          // UTR / cheque no / txn id
  notes?: string;
  // subscription-only
  billing_period?: 'monthly' | 'quarterly' | 'annual';
  invoice_id?: string;
  received_on?: string;        // ISO date the money actually arrived (optional)
}

const METHOD_LABEL: Record<OfflineMethod, string> = {
  bank_transfer: 'Bank transfer',
  upi: 'UPI',
  cheque: 'Cheque',
  cash: 'Cash',
  card_machine: 'Card machine',
  other: 'Other',
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    // 1. Authenticate the caller from their JWT.
    const authHeader = req.headers.get('Authorization');
    if (!authHeader) throw new Error('Unauthorized');

    const authClient = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_ANON_KEY') ?? ''
    );
    const { data: { user }, error: userError } = await authClient.auth.getUser(
      authHeader.replace('Bearer ', '')
    );
    if (userError || !user) throw new Error('Unauthorized');

    // 2. Service-role client for the privileged work.
    const db = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
    );

    // 3. Only a platform admin may record a payment that wasn't taken online.
    //    (Crediting money / unlocking an account must never be self-service.)
    const { data: caller } = await db
      .from('profiles')
      .select('is_platform_admin, first_name, last_name')
      .eq('id', user.id)
      .single();

    if (!caller?.is_platform_admin) {
      return new Response(
        JSON.stringify({ error: 'Only platform admins can record offline payments.' }),
        { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // 4. Validate input.
    const body: RecordRequest = await req.json();
    const { org_id, method, reference, notes, billing_period, invoice_id, received_on } = body;
    let payment_for = body.payment_for;
    const amount = Number(body.amount);

    if (!org_id) throw new Error('Organisation is required.');
    if (!(amount > 0)) throw new Error('Amount must be greater than zero.');
    if (payment_for !== 'wallet' && payment_for !== 'subscription') {
      throw new Error('payment_for must be "wallet" or "subscription".');
    }
    // Billed-monthly orgs have no wallet: whatever the screen sent, the payment is
    // a monthly bill / subscription payment, never a wallet top-up.
    payment_for = await effectivePaymentFor(db, org_id, payment_for);
    const methodLabel = METHOD_LABEL[method] ?? 'Offline';
    const refSuffix = reference ? ` · ${reference}` : '';
    const recordedBy = [caller.first_name, caller.last_name].filter(Boolean).join(' ') || user.email;
    const nowIso = new Date().toISOString();

    // The amount the admin enters is the total received, GST INCLUSIVE.
    const { gstPct, baseAmount, gstAmount } = await gstSplit(db, amount);

    // 5. One payment_transactions row of record (mirrors the Razorpay shape, but
    //    marked offline so it's auditable and never confused with an online charge).
    const { data: paymentTxn, error: txnError } = await db
      .from('payment_transactions')
      .insert({
        org_id,
        invoice_id: payment_for === 'subscription' ? (invoice_id || null) : null,
        transaction_type: payment_for === 'subscription' ? 'subscription_payment' : 'wallet_topup',
        amount,
        payment_status: 'success',
        payment_method: `offline_${method}`,
        initiated_by: user.id,
        initiated_at: nowIso,
        completed_at: nowIso,
        metadata: {
          offline: true,
          method,
          method_label: methodLabel,
          reference: reference || null,
          notes: notes || null,
          received_on: received_on || null,
          recorded_by: recordedBy,
          recorded_by_id: user.id,
          billing_period: billing_period || null,
          gst_percentage: gstPct,
          base_amount: baseAmount,
          gst_amount: gstAmount,
        },
      })
      .select()
      .single();

    if (txnError) throw txnError;

    // 6. Credit it: settle invoices / wallet, unlock, reconcile, receipt email.
    const { still_locked: stillLocked } = await applyPayment(db, {
      org_id,
      payment_for,
      amount,
      payment_transaction_id: paymentTxn.id,
      billing_period: billing_period || null,
      invoice_id: invoice_id || null,
      wallet_description: `Offline payment (excl. GST) — ${methodLabel}${refSuffix}`,
      admin_reason: notes || `₹${amount} received incl. GST · recorded by ${recordedBy}`,
      created_by: user.id,
      clear_wallet_reserve: true,
      receipt_ref: `offline:${methodLabel}${refSuffix}`,
    });

    console.log(`Offline ${payment_for} payment of ₹${amount} recorded for org ${org_id} by ${recordedBy}`);

    return new Response(
      JSON.stringify({ success: true, payment_transaction_id: paymentTxn.id, still_locked: stillLocked }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  } catch (error) {
    console.error('Error in record-offline-payment:', error);
    const message = error instanceof Error ? error.message : 'Unknown error occurred';
    return new Response(
      JSON.stringify({ error: message }),
      { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
