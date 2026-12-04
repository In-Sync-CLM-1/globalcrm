-- Pipeline: filter by latest outcome (and sub-outcome) inside the database.
-- The page used to fetch every matching contact id and send them back in the
-- request address; past ~1,000 players that request was refused (Bad Request)
-- and the page kept retrying. This returns the contacts directly, so the page
-- can still filter, sort, count and page them as before. Runs as the caller,
-- so the usual row rules (own contacts for callers) still apply.
CREATE OR REPLACE FUNCTION public.pipeline_contacts_by_outcome(
  _disposition_id uuid DEFAULT NULL,
  _sub_disposition_id uuid DEFAULT NULL,
  _no_outcome boolean DEFAULT false
)
RETURNS SETOF public.contacts
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  WITH latest AS MATERIALIZED (
    SELECT l.contact_id, l.disposition_id, cl.sub_disposition_id
    FROM public.contact_latest_disposition l
    LEFT JOIN public.call_logs cl ON cl.id = l.call_log_id
  )
  SELECT c.*
  FROM public.contacts c
  WHERE CASE
    WHEN _no_outcome THEN NOT EXISTS (SELECT 1 FROM latest x WHERE x.contact_id = c.id)
    ELSE EXISTS (
      SELECT 1 FROM latest x
      WHERE x.contact_id = c.id
        AND (_disposition_id IS NULL OR x.disposition_id = _disposition_id)
        AND (_sub_disposition_id IS NULL OR x.sub_disposition_id = _sub_disposition_id)
    )
  END;
$$;

GRANT EXECUTE ON FUNCTION public.pipeline_contacts_by_outcome(uuid, uuid, boolean) TO authenticated;
