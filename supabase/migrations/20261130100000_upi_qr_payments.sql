-- UPI QR payments in place of Razorpay, per organisation.
-- Same opt-in pattern as allow_low_recharge: defaults FALSE, so every other org
-- keeps Razorpay. Switched on per org once the Paytm for Business details are set
-- (secrets PAYTM_MID, UPI_VPA). First org: IEDUP.
alter table public.organization_settings
  add column if not exists upi_qr_payments boolean not null default false;

create index if not exists payment_transactions_upi_open_idx
  on public.payment_transactions (org_id, created_at)
  where payment_method = 'upi_qr' and payment_status in ('initiated', 'processing');
