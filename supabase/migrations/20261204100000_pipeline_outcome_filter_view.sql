-- Pipeline outcome filter, take two: the function form could not be sorted
-- through the API ("column contacts.updated_at does not exist"), so the
-- filter now reads a view of contacts with their latest outcome attached.
-- security_invoker keeps the caller's row rules (callers see own contacts).
DROP FUNCTION IF EXISTS public.pipeline_contacts_by_outcome(uuid, uuid, boolean);

CREATE OR REPLACE VIEW public.pipeline_contacts_outcome
WITH (security_invoker = true) AS
SELECT c.*,
       x.disposition_id     AS latest_disposition_id,
       x.sub_disposition_id AS latest_sub_disposition_id
FROM public.contacts c
LEFT JOIN (
  SELECT l.contact_id, l.disposition_id, cl.sub_disposition_id
  FROM public.contact_latest_disposition l
  LEFT JOIN public.call_logs cl ON cl.id = l.call_log_id
) x ON x.contact_id = c.id;

GRANT SELECT ON public.pipeline_contacts_outcome TO authenticated;
