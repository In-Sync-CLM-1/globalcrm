-- Applies to organisation: Ajimos only. Ajimos works from Dubai (owner, 10 Dec 2026): its dashboards and reports count
-- days and hours on Dubai time. These functions serve only the Ajimos screens; only their time zone changes.
DO $$
DECLARE r record; n int := 0;
BEGIN
  FOR r IN
    SELECT pg_get_functiondef(p.oid) AS def FROM pg_proc p JOIN pg_namespace s ON s.oid = p.pronamespace
    WHERE s.nspname = 'public' AND p.proname IN ('ajimos_player_calls', 'dialixa_call_report', 'gaming_caller_day_outcomes',
      'gaming_caller_day_stats', 'gaming_caller_talk', 'gaming_disposition_counts', 'gaming_disposition_report',
      'gaming_hourly_counts', 'gaming_upload_dispositions', 'gaming_volume_buckets')
      AND p.prosrc LIKE '%Asia/Kolkata%'
  LOOP
    EXECUTE replace(r.def, 'Asia/Kolkata', 'Asia/Dubai');
    n := n + 1;
  END LOOP;
  RAISE NOTICE 'Moved % functions to Dubai time', n;
END $$;

-- The daily reminder email (9 AM) and follow-up reminders.
UPDATE public.organizations SET settings = jsonb_set(settings, '{timezone}', '"Asia/Dubai"') WHERE slug = 'ajimos';
