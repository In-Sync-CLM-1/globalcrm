// Credits a payment that has already been received and recorded as a
// payment_transactions row: settles invoices / restores the subscription, or
// credits the wallet, then unlocks the org and sends the receipt email.
// Shared by record-offline-payment (admin-recorded) and upi-payment (UPI QR).

type Db = any;

export interface ApplyPaymentInput {
  org_id: string;
  payment_for: 'wallet' | 'subscription';
  /** Total received, GST inclusive. */
  amount: number;
  payment_transaction_id: string;
  billing_period?: string | null;
  invoice_id?: string | null;
  /** Wallet ledger description, e.g. "Offline payment (excl. GST) — UPI · 1234". */
  wallet_description: string;
  admin_reason?: string | null;
  created_by?: string | null;
  /** Offline-billing orgs carry no wallet reserve floor. */
  clear_wallet_reserve?: boolean;
  /** Shown as the payment id in the receipt email. */
  receipt_ref: string;
}

export async function gstSplit(db: Db, amount: number) {
  const { data: pricing } = await db
    .from('subscription_pricing')
    .select('gst_percentage')
    .eq('is_active', true)
    .maybeSingle();
  const gstPct = Number(pricing?.gst_percentage ?? 18);
  const baseAmount = Math.round((amount / (1 + gstPct / 100)) * 100) / 100;
  const gstAmount = Math.round((amount - baseAmount) * 100) / 100;
  return { gstPct, baseAmount, gstAmount };
}

/** Billed-monthly orgs have no wallet: any payment is a bill / subscription payment. */
export async function effectivePaymentFor(db: Db, org_id: string, payment_for: 'wallet' | 'subscription') {
  const { data } = await db.from('organizations').select('settings').eq('id', org_id).maybeSingle();
  return (data?.settings as any)?.billing?.mode === 'monthly_postpaid' ? 'subscription' : payment_for;
}

export async function applyPayment(db: Db, p: ApplyPaymentInput): Promise<{ still_locked: boolean }> {
  const { org_id, payment_for, amount, billing_period, invoice_id } = p;
  const nowIso = new Date().toISOString();
  const { gstPct, baseAmount } = await gstSplit(db, amount);

  const { data: subRow } = await db
    .from('organization_subscriptions')
    .select('subscription_status, wallet_balance')
    .eq('org_id', org_id)
    .single();
  const prevStatus = (subRow?.subscription_status as string | undefined) ?? null;

  if (payment_for === 'subscription') {
    if (invoice_id) {
      await db
        .from('subscription_invoices')
        .update({ paid_amount: amount, payment_status: 'paid', paid_at: nowIso, updated_at: nowIso })
        .eq('id', invoice_id);
    } else {
      // Settle what the org owes (oldest first) before booking any surplus as a
      // fresh paid invoice — an untouched older invoice would re-lock the org
      // overnight (check_and_update_subscription_status).
      const { data: outstanding } = await db
        .from('subscription_invoices')
        .select('id, total_amount, paid_amount')
        .eq('org_id', org_id)
        .in('payment_status', ['pending', 'overdue'])
        .order('due_date', { ascending: true });

      let remaining = amount;
      for (const inv of outstanding ?? []) {
        if (remaining <= 0) break;
        const alreadyPaid = Number(inv.paid_amount || 0);
        const due = Math.round((Number(inv.total_amount || 0) - alreadyPaid) * 100) / 100;
        if (due <= 0) continue;
        const applied = Math.min(remaining, due);
        const fullySettled = applied >= due;
        const { error: settleError } = await db
          .from('subscription_invoices')
          .update({
            paid_amount: Math.round((alreadyPaid + applied) * 100) / 100,
            ...(fullySettled ? { payment_status: 'paid', paid_at: nowIso } : {}),
            updated_at: nowIso,
          })
          .eq('id', inv.id);
        if (settleError) {
          console.error(`Error settling invoice ${inv.id}:`, settleError);
          continue;
        }
        remaining = Math.round((remaining - applied) * 100) / 100;
      }

      if (remaining > 0) {
        const surplusBase = Math.round((remaining / (1 + gstPct / 100)) * 100) / 100;
        const surplusGst = Math.round((remaining - surplusBase) * 100) / 100;
        const invoiceNumber = `INV-${nowIso.split('T')[0].replace(/-/g, '')}-${org_id.substring(0, 8).toUpperCase()}`;
        const invoiceDate = nowIso.split('T')[0];
        const dueDate = new Date(nowIso);
        dueDate.setDate(dueDate.getDate() + 30);
        const { error: createInvoiceError } = await db.from('subscription_invoices').insert({
          org_id,
          invoice_number: invoiceNumber,
          invoice_date: invoiceDate,
          due_date: dueDate.toISOString().split('T')[0],
          billing_period_start: invoiceDate,
          billing_period_end: invoiceDate,
          base_subscription_amount: surplusBase,
          user_count: 1,
          subtotal: surplusBase,
          gst_amount: surplusGst,
          total_amount: remaining,
          paid_amount: remaining,
          payment_status: 'paid',
          paid_at: nowIso,
          invoice_type: 'invoice',
          billing_period: billing_period || 'monthly',
        });
        if (createInvoiceError) console.error('Error creating invoice for payment:', createInvoiceError);
      }
    }

    const period = billing_period || 'monthly';
    const monthsToAdd = period === 'annual' ? 12 : period === 'quarterly' ? 3 : 1;
    const nextBillingDate = new Date();
    nextBillingDate.setMonth(nextBillingDate.getMonth() + monthsToAdd);
    await db
      .from('organization_subscriptions')
      .update({
        subscription_status: 'active',
        billing_period: period,
        last_payment_date: nowIso,
        next_billing_date: nextBillingDate.toISOString().split('T')[0],
        suspension_date: null,
        suspension_reason: null,
        updated_at: nowIso,
      })
      .eq('org_id', org_id);
    await db.from('organizations').update({ services_enabled: true }).eq('id', org_id);
  } else {
    // Only the ex-GST base is wallet money.
    const before = Number(subRow?.wallet_balance || 0);
    const after = before + baseAmount;
    await db
      .from('organization_subscriptions')
      .update({ wallet_balance: after, wallet_last_topup_date: nowIso, updated_at: nowIso })
      .eq('org_id', org_id);
    await db.from('wallet_transactions').insert({
      org_id,
      transaction_type: 'topup',
      amount: baseAmount,
      balance_before: before,
      balance_after: after,
      payment_transaction_id: p.payment_transaction_id,
      description: p.wallet_description,
      admin_reason: p.admin_reason ?? null,
      created_by: p.created_by ?? null,
    });
  }

  // Unlock: reactivate a subscription suspended/cancelled for non-payment.
  const unlock: Record<string, unknown> = { updated_at: nowIso };
  if (p.clear_wallet_reserve) unlock.wallet_minimum_balance = 0;
  if (prevStatus === 'suspended_locked' || prevStatus === 'cancelled') {
    unlock.subscription_status = 'active';
    unlock.suspension_date = null;
    unlock.suspension_reason = null;
  }
  await db.from('organization_subscriptions').update(unlock).eq('org_id', org_id);
  await db.from('organizations').update({ services_enabled: true }).eq('id', org_id);

  // Reconcile against the nightly rule so the status left behind survives the night.
  let stillLocked = false;
  try {
    await db.rpc('check_and_update_subscription_status', { _org_id: org_id });
    const { data: lockedNow } = await db.rpc('is_org_locked', { _org_id: org_id });
    stillLocked = lockedNow === true;
    if (stillLocked) console.warn(`Org ${org_id} remains locked after ₹${amount} — arrears not fully cleared.`);
  } catch (e) {
    console.error('Post-payment status reconcile failed:', e);
  }

  try {
    await db.functions.invoke('send-subscription-email', {
      body: { org_id, template_type: 'payment_successful', data: { amount, payment_id: p.receipt_ref } },
    });
  } catch (_) { /* email is non-critical */ }

  return { still_locked: stillLocked };
}
