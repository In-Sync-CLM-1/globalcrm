-- Ajimos: a caller's past results never shrink.
-- Owner, 9 Dec 2026: "protect the past performance by using the blockchain method that we used for RMPL";
-- "The calling report, the disposition report etc all need to be covered by the same."
--
-- Applies to organisation: Ajimos (ajimos) only, through organizations.settings.call_history.kept_from.
--
-- Calls already stay with the caller who made them when players move between callers (reports count by
-- call_logs.agent_id). What could still shrink a caller's figures is a call record being deleted.
-- call_logs_kept = the live calls plus every call deleted since kept_from, taken from its copy in the
-- permanent, tamper-proof activity_ledger (the same chained record RMPL reports read). Every Ajimos
-- report and dashboard figure now reads call_logs_kept instead of call_logs.
-- Deletions before kept_from (October demo data, 9 Nov test calls, the old Dialixa calls removed on
-- 1 Dec at the owner's request) were intended and stay out.
-- Other organisations: no kept_from, so call_logs_kept is exactly call_logs for them.

UPDATE public.organizations
SET settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{call_history}',
      coalesce(settings->'call_history', '{}'::jsonb) || jsonb_build_object('kept_from', now()))
WHERE slug = 'ajimos' AND (settings->'call_history'->>'kept_from') IS NULL;

-- Deleted calls of the signed-in user's organisation, rebuilt from the ledger. Same reading limits as
-- call_logs: own organisation only, and a dashboard viewer sees only the callers chosen for them.
CREATE OR REPLACE FUNCTION public.kept_deleted_calls()
RETURNS SETOF public.call_logs
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  WITH me AS (
    SELECT o.id AS org_id, (o.settings->'call_history'->>'kept_from')::timestamptz AS kept_from
    FROM public.organizations o
    WHERE o.id = (SELECT public.get_user_org_id(auth.uid()))
      AND (o.settings->'call_history'->>'kept_from') IS NOT NULL
  ), gone AS (
    SELECT DISTINCT ON (l.entity_id) l.details->'snapshot' AS snap
    FROM public.activity_ledger l, me
    WHERE l.entity_type = 'call_logs' AND l.event_type = 'deleted'
      AND l.occurred_at >= me.kept_from
      AND l.details->'ref'->>'org_id' = me.org_id::text
    ORDER BY l.entity_id, l.occurred_at DESC
  )
  SELECT r.*
  FROM gone, LATERAL jsonb_populate_record(NULL::public.call_logs, gone.snap) r
  WHERE NOT EXISTS (SELECT 1 FROM public.call_logs c WHERE c.id = r.id)
    AND ((NOT (SELECT public.is_dashboard_viewer()))
         OR r.agent_id IN (SELECT v.user_id FROM public.viewer_scope v WHERE v.viewer_id = (SELECT auth.uid())));
$$;
REVOKE ALL ON FUNCTION public.kept_deleted_calls() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.kept_deleted_calls() TO authenticated, service_role;

CREATE OR REPLACE VIEW public.call_logs_kept WITH (security_invoker = true) AS
  SELECT * FROM public.call_logs
  UNION ALL
  SELECT * FROM public.kept_deleted_calls();
REVOKE ALL ON public.call_logs_kept FROM anon;
GRANT SELECT ON public.call_logs_kept TO authenticated, service_role;

-- Ajimos report and dashboard calculations, unchanged except that they read call_logs_kept.
CREATE OR REPLACE FUNCTION public.ajimos_player_calls(_from date, _to date, _agent uuid DEFAULT NULL::uuid, _type text DEFAULT NULL::text, _limit integer DEFAULT 25, _offset integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  WITH o AS (SELECT id FROM organizations WHERE slug = 'ajimos' AND id = public.get_user_org_id(auth.uid())),
  r AS (
    SELECT l.contact_id, min(l.started_at) AS first_in, max(l.started_at) AS last_in, count(*) AS calls
    FROM call_logs_kept l JOIN o ON o.id = l.org_id
    WHERE l.contact_id IS NOT NULL AND l.caller_type = 'human' AND (_agent IS NULL OR l.agent_id = _agent)
      AND NOT (l.direction = 'inbound' AND l.answered_at IS NULL)
      AND l.started_at >= (_from::timestamp AT TIME ZONE 'Asia/Kolkata') AND l.started_at < ((_to + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')
    GROUP BY l.contact_id
  ),
  p AS (
    SELECT r.*, c.id AS cid, trim(concat_ws(' ', c.first_name, c.last_name)) AS name,
      CASE WHEN EXISTS (SELECT 1 FROM call_logs_kept b WHERE b.contact_id = r.contact_id AND b.caller_type = 'human'
                          AND b.started_at < (_from::timestamp AT TIME ZONE 'Asia/Kolkata')) OR r.calls > 1
           THEN 'returning' ELSE 'new' END AS type
    FROM r JOIN contacts c ON c.id = r.contact_id
  )
  SELECT jsonb_build_object(
    'new', (SELECT count(*) FROM p WHERE type = 'new'), 'returning', (SELECT count(*) FROM p WHERE type = 'returning'),
    'rows', COALESCE((SELECT jsonb_agg(x) FROM (
      SELECT cid AS contact_id, name, first_in, last_in, calls, type FROM p WHERE _type IS NULL OR type = _type
      ORDER BY last_in DESC, cid LIMIT LEAST(_limit, 5000) OFFSET _offset) x), '[]'::jsonb));
$function$

;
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
  from call_logs_kept l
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
$function$

;
CREATE OR REPLACE FUNCTION public.gaming_caller_day_stats(_org uuid, _from date, _to date, _agent uuid DEFAULT NULL::uuid)
 RETURNS TABLE(agent_id uuid, day date, login_at timestamp with time zone, logout_at timestamp with time zone, work_secs bigint, idle_secs bigint, calls bigint, new_dials bigint, connected_calls bigint, clean_calls bigint, registrations bigint, activations bigint, talk_secs bigint, phone_calls bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  with ranked as (
    select l.id, l.agent_id, l.contact_id, l.started_at, l.answered_at, l.call_duration, l.disposition_id, l.sub_disposition_id,
           l.phone_app_key, l.direction,
           row_number() over (partition by l.contact_id order by l.started_at) as nth
    from call_logs_kept l
    where l.org_id = _org and l.started_at is not null and l.caller_type = 'human'
      and not (l.direction = 'inbound' and l.answered_at is null)
  ),
  c as (
    select r.agent_id,
           (r.started_at at time zone 'Asia/Kolkata')::date as day,
           r.started_at,
           r.started_at + make_interval(secs => coalesce(r.call_duration, 0)) as ended,
           coalesce(r.call_duration, 0) as dur,
           (r.nth = 1) as is_new,
           (r.answered_at is not null) as answered,
           (r.disposition_id is not null) as has_outcome,
           (r.phone_app_key is not null) as from_phone,
           d.name as dname,
           sd.name as sname
    from ranked r
    left join call_dispositions d on d.id = r.disposition_id
    left join call_sub_dispositions sd on sd.id = r.sub_disposition_id
    where r.agent_id is not null
      and (_agent is null or r.agent_id = _agent)
      and r.started_at >= (_from::timestamp at time zone 'Asia/Kolkata')
      and r.started_at <  ((_to + 1)::timestamp at time zone 'Asia/Kolkata')
  ),
  g as (
    select c.*, c.started_at - lag(c.ended) over (partition by c.agent_id, c.day order by c.started_at) as gap
    from c
  ),
  s as (
    select agent_id, day,
           min(started_at) as first_start, max(ended) as last_end,
           sum(extract(epoch from gap)) filter (where gap > interval '5 minutes') as gap_idle,
           count(*) filter (where has_outcome) as calls,
           count(*) filter (where is_new) as new_dials,
           count(*) filter (where answered) as connected_calls,
           count(*) filter (where dur >= 60) as clean_calls,
           count(*) filter (where dname = 'Registered' or (dname = 'Registration' and sname = 'Registration Completed')) as registrations,
           count(*) filter (where dname = 'Activated' or (dname = 'Deposit' and sname = 'Deposit Completed')) as activations,
           sum(dur) as talk_secs,
           count(*) filter (where from_phone) as phone_calls
    from g group by agent_id, day
  ),
  j as (
    select s.*, coalesce(a.sign_in_time, s.first_start) as login_at, coalesce(a.sign_out_time, s.last_end) as logout_at
    from s
    left join attendance_records a
      on a.org_id = _org and a.user_id = s.agent_id and a.date = s.day
  )
  select j.agent_id, j.day, j.login_at, j.logout_at,
         greatest(0, extract(epoch from (j.logout_at - j.login_at))
           - (coalesce(j.gap_idle, 0)
              + greatest(0, extract(epoch from (j.first_start - j.login_at)))
              + greatest(0, extract(epoch from (j.logout_at - j.last_end)))))::bigint as work_secs,
         greatest(0, least(extract(epoch from (j.logout_at - j.login_at)),
           coalesce(j.gap_idle, 0)
           + greatest(0, extract(epoch from (j.first_start - j.login_at)))
           + greatest(0, extract(epoch from (j.logout_at - j.last_end)))))::bigint as idle_secs,
         j.calls, j.new_dials, j.connected_calls, j.clean_calls, j.registrations, j.activations, j.talk_secs::bigint, j.phone_calls
  from j
  order by j.day, j.agent_id;
$function$

;
CREATE OR REPLACE FUNCTION public.gaming_caller_talk(_org uuid, _from date, _to date)
 RETURNS TABLE(agent_id uuid, talk_secs bigint, clean_calls bigint, clean_secs bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select l.agent_id,
         coalesce(sum(l.conversation_duration), 0),
         count(*) filter (where l.conversation_duration > 40),
         coalesce(sum(l.conversation_duration) filter (where l.conversation_duration > 40), 0)
  from call_logs_kept l
  where l.org_id = _org
    and l.agent_id is not null
    and l.caller_type = 'human'
    and l.phone_app_key like 'dialuno-%'
    and l.started_at >= (_from::timestamp at time zone 'Asia/Kolkata')
    and l.started_at <  ((_to + 1)::timestamp at time zone 'Asia/Kolkata')
  group by 1;
$function$

;
CREATE OR REPLACE FUNCTION public.gaming_disposition_counts(_org uuid, _from date, _to date, _agent uuid DEFAULT NULL::uuid)
 RETURNS TABLE(agent_id uuid, disposition_id uuid, sub_disposition_id uuid, calls bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select l.agent_id, l.disposition_id, l.sub_disposition_id, count(*)
  from call_logs_kept l
  where l.org_id = _org
    and l.agent_id is not null
    and l.disposition_id is not null
    and (_agent is null or l.agent_id = _agent)
    and l.started_at >= (_from::timestamp at time zone 'Asia/Kolkata')
    and l.started_at <  ((_to + 1)::timestamp at time zone 'Asia/Kolkata')
  group by 1, 2, 3;
$function$

;
CREATE OR REPLACE FUNCTION public.gaming_disposition_report(_org uuid, _from date, _to date, _agent uuid DEFAULT NULL::uuid)
 RETURNS TABLE(agent_id uuid, disposition_id uuid, sub_disposition_id uuid, calls bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select l.agent_id, l.disposition_id, l.sub_disposition_id, count(*)
  from call_logs_kept l
  where l.org_id = _org
    and l.agent_id is not null
    and l.caller_type = 'human'
    and (l.disposition_id is not null or l.phone_app_key like 'dialuno-%')
    and (_agent is null or l.agent_id = _agent)
    and l.started_at >= (_from::timestamp at time zone 'Asia/Kolkata')
    and l.started_at <  ((_to + 1)::timestamp at time zone 'Asia/Kolkata')
  group by 1, 2, 3;
$function$

;
CREATE OR REPLACE FUNCTION public.gaming_hourly_counts(_org uuid, _from date, _to date, _agent uuid DEFAULT NULL::uuid)
 RETURNS TABLE(day date, hour integer, calls bigint, new_dials bigint, connected_calls bigint, clean_calls bigint, phone_calls bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  with ranked as (
    select l.agent_id, l.started_at, l.answered_at, l.call_duration, l.disposition_id, l.phone_app_key,
           row_number() over (partition by l.contact_id order by l.started_at) as nth
    from call_logs_kept l
    where l.org_id = _org and l.started_at is not null and l.caller_type = 'human'
      and not (l.direction = 'inbound' and l.answered_at is null)
  )
  select (r.started_at at time zone 'Asia/Kolkata')::date as day,
         extract(hour from (r.started_at at time zone 'Asia/Kolkata'))::int as hour,
         count(*) filter (where r.disposition_id is not null) as calls,
         count(*) filter (where r.nth = 1) as new_dials,
         count(*) filter (where r.answered_at is not null) as connected_calls,
         count(*) filter (where coalesce(r.call_duration, 0) >= 60) as clean_calls,
         count(*) filter (where r.phone_app_key is not null) as phone_calls
  from ranked r
  where r.agent_id is not null
    and (_agent is null or r.agent_id = _agent)
    and r.started_at >= (_from::timestamp at time zone 'Asia/Kolkata')
    and r.started_at <  ((_to + 1)::timestamp at time zone 'Asia/Kolkata')
  group by 1, 2
  order by 1, 2;
$function$

;
CREATE OR REPLACE FUNCTION public.gaming_volume_buckets(_org uuid, _from date, _to date, _agent uuid DEFAULT NULL::uuid)
 RETURNS TABLE(day date, hour integer, total bigint, connected bigint, registered bigint, activated bigint, talk_secs bigint, clean_calls bigint, clean_secs bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  with base as (
    select l.*, (l.started_at at time zone 'Asia/Kolkata') as local_at
    from call_logs_kept l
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
$function$


;

-- Leads by stage for one caller: the players they hold now plus the players they have called, so a
-- caller's worked players stay in their figures after a move. Counts only; callers can ask only for
-- themselves, admins and managers for anyone in their own organisation.
CREATE OR REPLACE FUNCTION public.gaming_caller_stage_counts(_org uuid, _agent uuid)
RETURNS TABLE(stage_id uuid, players bigint)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  WITH ok AS (
    SELECT 1 WHERE _org = (SELECT public.get_user_org_id(auth.uid()))
      AND (_agent = (SELECT auth.uid())
           OR EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id = (SELECT auth.uid()) AND r.org_id = _org
                        AND r.is_active AND r.role IN ('admin', 'super_admin', 'sales_manager')))
  ), worked AS (
    SELECT DISTINCT k.contact_id FROM public.call_logs_kept k
    WHERE k.org_id = _org AND k.agent_id = _agent AND k.contact_id IS NOT NULL
  )
  SELECT c.pipeline_stage_id, count(*)
  FROM public.contacts c, ok
  WHERE c.org_id = _org
    AND (c.assigned_to = _agent OR c.id IN (SELECT contact_id FROM worked))
  GROUP BY 1;
$$;
REVOKE ALL ON FUNCTION public.gaming_caller_stage_counts(uuid, uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.gaming_caller_stage_counts(uuid, uuid) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
