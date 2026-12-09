-- Ajimos: calls dialled from the system (Dialuno) count on the dashboard even when no outcome is picked.
-- A call counts when it has an outcome, or when it was dialled through Dialuno.
-- Connected = by the outcome when one is picked; otherwise the player answered.

CREATE OR REPLACE FUNCTION public.gaming_caller_day_outcomes(_org uuid, _from date, _to date)
 RETURNS TABLE(agent_id uuid, day date, total bigint, connected bigint, interested bigint, follow_up bigint, registered bigint, activated bigint, not_interested bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select l.agent_id,
         (l.started_at at time zone 'Asia/Kolkata')::date as day,
         count(*),
         count(*) filter (where case when d.id is null then l.answered_at is not null
                                     else d.name not in ('Unreachable', 'Not Connected')
                                          and not (d.name = 'Wrong Contact' and coalesce(s.name, '') = 'Invalid Number') end),
         count(*) filter (where d.name = 'Interested'),
         count(*) filter (where d.name = 'Follow-up'),
         count(*) filter (where d.name = 'Registration' and s.name in ('Registration Completed', 'ID Created')),
         count(*) filter (where d.name = 'Deposit' and s.name = 'Deposit Completed'),
         count(*) filter (where d.name in ('Not Interested', 'Do Not Contact'))
  from call_logs l
  left join call_dispositions d on d.id = l.disposition_id
  left join call_sub_dispositions s on s.id = l.sub_disposition_id
  where l.org_id = _org
    and l.agent_id is not null
    and l.caller_type = 'human'
    and (l.disposition_id is not null or l.phone_app_key like 'dialuno-%')
    and l.started_at >= (_from::timestamp at time zone 'Asia/Kolkata')
    and l.started_at <  ((_to + 1)::timestamp at time zone 'Asia/Kolkata')
  group by 1, 2
  order by 1, 2;
$function$;

CREATE OR REPLACE FUNCTION public.gaming_volume_buckets(_org uuid, _from date, _to date, _agent uuid DEFAULT NULL::uuid)
 RETURNS TABLE(day date, hour integer, total bigint, connected bigint, registered bigint, activated bigint, talk_secs bigint, clean_calls bigint, clean_secs bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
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
           count(*) filter (where case when dd.id is null then b.answered_at is not null
                                       else dd.name not in ('Unreachable', 'Not Connected')
                                            and not (dd.name = 'Wrong Contact' and coalesce(s.name, '') = 'Invalid Number') end) connected,
           count(*) filter (where dd.name = 'Registration' and s.name in ('Registration Completed', 'ID Created')) registered,
           count(*) filter (where dd.name = 'Deposit' and s.name = 'Deposit Completed') activated
    from base b
    left join call_dispositions dd on dd.id = b.disposition_id
    left join call_sub_dispositions s on s.id = b.sub_disposition_id
    where b.disposition_id is not null or b.phone_app_key like 'dialuno-%'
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

-- Disposition report: calls per caller, outcome and sub-option in the dates chosen.
-- System calls with no outcome picked come back with an empty disposition.
CREATE OR REPLACE FUNCTION public.gaming_disposition_report(_org uuid, _from date, _to date, _agent uuid DEFAULT NULL::uuid)
 RETURNS TABLE(agent_id uuid, disposition_id uuid, sub_disposition_id uuid, calls bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select l.agent_id, l.disposition_id, l.sub_disposition_id, count(*)
  from call_logs l
  where l.org_id = _org
    and l.agent_id is not null
    and l.caller_type = 'human'
    and (l.disposition_id is not null or l.phone_app_key like 'dialuno-%')
    and (_agent is null or l.agent_id = _agent)
    and l.started_at >= (_from::timestamp at time zone 'Asia/Kolkata')
    and l.started_at <  ((_to + 1)::timestamp at time zone 'Asia/Kolkata')
  group by 1, 2, 3;
$function$;

REVOKE ALL ON FUNCTION public.gaming_disposition_report(uuid, date, date, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.gaming_disposition_report(uuid, date, date, uuid) TO authenticated, service_role;
