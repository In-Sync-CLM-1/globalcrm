-- Applies to organisation: Ajimos (ajimos).
-- Talk time per caller for the Ajimos dashboard. A clean call is one where the talk lasted more than 40 seconds
-- (owner, 2026-12-09). Read from the call records the Dialuno results fill in, with the reader's own access.
CREATE OR REPLACE FUNCTION public.gaming_caller_talk(_org uuid, _from date, _to date)
RETURNS TABLE(agent_id uuid, talk_secs bigint, clean_calls bigint, clean_secs bigint)
LANGUAGE sql STABLE SET search_path TO 'public'
AS $function$
  select l.agent_id,
         coalesce(sum(l.conversation_duration), 0),
         count(*) filter (where l.conversation_duration > 40),
         coalesce(sum(l.conversation_duration) filter (where l.conversation_duration > 40), 0)
  from call_logs l
  where l.org_id = _org
    and l.agent_id is not null
    and l.caller_type = 'human'
    and l.phone_app_key like 'dialuno-%'
    and l.started_at >= (_from::timestamp at time zone 'Asia/Kolkata')
    and l.started_at <  ((_to + 1)::timestamp at time zone 'Asia/Kolkata')
  group by 1;
$function$;
GRANT EXECUTE ON FUNCTION public.gaming_caller_talk(uuid, date, date) TO authenticated;

-- Dialuno never sends its push reports, so its call report is read every 5 minutes instead.
DO $cron$
BEGIN
  PERFORM cron.unschedule('ajimos-dialuno-sync') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'ajimos-dialuno-sync');
  PERFORM cron.schedule('ajimos-dialuno-sync', '*/5 * * * *', $c$
    select net.http_post(
      url := 'https://ejzjrvazegaxrhqizgaa.supabase.co/functions/v1/dialuno-sync?key=' ||
             (select decrypted_secret from vault.decrypted_secrets where name = 'DIALUNO_WEBHOOK_KEY' limit 1),
      headers := '{"Content-Type": "application/json"}'::jsonb,
      body := '{}'::jsonb,
      timeout_milliseconds := 120000);
  $c$);
END $cron$;
