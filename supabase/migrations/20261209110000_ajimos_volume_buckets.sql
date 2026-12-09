-- Applies to organisation: Ajimos (ajimos).
-- Every figure of the Callers table by day and hour, for the Call volume chart: outcomes saved (same rules as
-- gaming_caller_day_outcomes) and Dialuno talk time (same rules as gaming_caller_talk; clean = talk > 40 s).
CREATE OR REPLACE FUNCTION public.gaming_volume_buckets(_org uuid, _from date, _to date, _agent uuid DEFAULT NULL)
RETURNS TABLE(day date, hour int, total bigint, connected bigint, registered bigint, activated bigint,
              talk_secs bigint, clean_calls bigint, clean_secs bigint)
LANGUAGE sql STABLE SET search_path TO 'public'
AS $function$
  with base as (
    select l.*, (l.started_at at time zone 'Asia/Kolkata') as local_at
    from call_logs l
    where l.org_id = _org and l.agent_id is not null and l.caller_type = 'human'
      and (_agent is null or l.agent_id = _agent)
      and l.started_at >= (_from::timestamp at time zone 'Asia/Kolkata')
      and l.started_at <  ((_to + 1)::timestamp at time zone 'Asia/Kolkata')
  ), outcomes as (
    select b.local_at::date d, extract(hour from b.local_at)::int h,
           count(*) total,
           count(*) filter (where dd.name not in ('Unreachable', 'Not Connected')
                              and not (dd.name = 'Wrong Contact' and coalesce(s.name, '') = 'Invalid Number')) connected,
           count(*) filter (where dd.name = 'Registration' and s.name in ('Registration Completed', 'ID Created')) registered,
           count(*) filter (where dd.name = 'Deposit' and s.name = 'Deposit Completed') activated
    from base b
    join call_dispositions dd on dd.id = b.disposition_id
    left join call_sub_dispositions s on s.id = b.sub_disposition_id
    group by 1, 2
  ), talk as (
    select b.local_at::date d, extract(hour from b.local_at)::int h,
           coalesce(sum(b.conversation_duration), 0) talk_secs,
           count(*) filter (where b.conversation_duration > 40) clean_calls,
           coalesce(sum(b.conversation_duration) filter (where b.conversation_duration > 40), 0) clean_secs
    from base b
    where b.phone_app_key like 'dialuno-%'
    group by 1, 2
  )
  select coalesce(o.d, t.d), coalesce(o.h, t.h),
         coalesce(o.total, 0), coalesce(o.connected, 0), coalesce(o.registered, 0), coalesce(o.activated, 0),
         coalesce(t.talk_secs, 0), coalesce(t.clean_calls, 0), coalesce(t.clean_secs, 0)
  from outcomes o full join talk t on t.d = o.d and t.h = o.h
  order by 1, 2;
$function$;
GRANT EXECUTE ON FUNCTION public.gaming_volume_buckets(uuid, date, date, uuid) TO authenticated;
