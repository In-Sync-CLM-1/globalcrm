-- Ajimos "Database by upload": each load of players, with players counted by their latest outcome.
-- Ajimos lists were loaded directly, so there is no upload record: players added by the same person
-- with no more than 2 minutes between them form one upload. Loads of fewer than 5 players are
-- reported together as "added one by one" (upload_at null).
CREATE OR REPLACE FUNCTION public.gaming_upload_dispositions(_org uuid, _from date, _to date, _agent uuid DEFAULT NULL::uuid)
 RETURNS TABLE(upload_at timestamptz, upload_by uuid, holder uuid, players bigint, called bigint, disposition_id uuid, sub_disposition_id uuid, contacts bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  with c as (
    select c.id, c.created_at, c.created_by, c.assigned_to
    from contacts c
    where c.org_id = _org
  ), marked as (
    select c.*, case when lag(c.created_at) over w is null or c.created_at - lag(c.created_at) over w > interval '2 minutes' then 1 else 0 end as starts
    from c window w as (partition by c.created_by order by c.created_at, c.id)
  ), grouped as (
    select m.*, sum(m.starts) over (partition by m.created_by order by m.created_at, m.id) as gid from marked m
  ), batches as (
    select g.created_by, g.gid, min(g.created_at) as first_at, count(*) as n,
           mode() within group (order by g.assigned_to) as holder
    from grouped g group by 1, 2
  ), per_contact as (
    select g.id, g.assigned_to,
           case when b.n >= 5 then b.first_at end as upload_at,
           case when b.n >= 5 then g.created_by end as upload_by,
           case when b.n >= 5 then b.holder end as holder
    from grouped g join batches b on b.created_by is not distinct from g.created_by and b.gid = g.gid
    where (_agent is null or g.assigned_to = _agent)
      and b.first_at >= (_from::timestamp at time zone 'Asia/Kolkata')
      and b.first_at <  ((_to + 1)::timestamp at time zone 'Asia/Kolkata')
  ), outcome as (
    select p.*, l.disposition_id, cl.sub_disposition_id,
           exists (select 1 from call_logs x where x.contact_id = p.id) as was_called
    from per_contact p
    left join contact_latest_disposition l on l.contact_id = p.id
    left join call_logs cl on cl.id = l.call_log_id
  ), totals as (
    select upload_at, upload_by, holder, count(*) as players, count(*) filter (where was_called) as called
    from outcome group by 1, 2, 3
  )
  select t.upload_at, t.upload_by, t.holder, t.players, t.called, o.disposition_id, o.sub_disposition_id, count(o.id)
  from totals t
  join outcome o on o.upload_at is not distinct from t.upload_at and o.upload_by is not distinct from t.upload_by and o.holder is not distinct from t.holder
  group by 1, 2, 3, 4, 5, 6, 7;
$function$;

REVOKE ALL ON FUNCTION public.gaming_upload_dispositions(uuid, date, date, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.gaming_upload_dispositions(uuid, date, date, uuid) TO authenticated, service_role;
