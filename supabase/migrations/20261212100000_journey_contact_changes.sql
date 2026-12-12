-- Customer Journey shows every change made to a contact (fields, phones, emails,
-- owner, team) for organisations with settings.journey_changes.enabled (RMPL).
-- The change log (activity_ledger) is readable by platform admins only, so this
-- function returns just one contact's changes to people who can see that contact.

CREATE INDEX IF NOT EXISTS idx_activity_ledger_ref_contact
  ON public.activity_ledger ((details -> 'ref' ->> 'contact_id'))
  WHERE entity_type IN ('contact_phones', 'contact_emails');

UPDATE public.organizations
   SET settings = COALESCE(settings, '{}'::jsonb) || '{"journey_changes": {"enabled": true}}'::jsonb
 WHERE slug = 'rmpl';

CREATE OR REPLACE FUNCTION public.get_contact_changes(p_contact_id uuid)
RETURNS TABLE (id uuid, occurred_at timestamptz, actor_name text, changes jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_uid uuid := auth.uid();
  c record;
  v_pii boolean := false;
  v_skip text[] := ARRAY['id','org_id','created_at','updated_at','created_by','pipeline_stage_id',
    'email_encrypted','phone_encrypted','email_hash','phone_hash','phone_numbers',
    'latitude','longitude','last_verified_location_at','last_enriched_at','enrichment_status',
    'apollo_person_id','person_locations','employment_history','education','organization_keywords',
    'departments','action_fired_at','action_channel','action_template','gclid','contact_id','is_primary'];
BEGIN
  IF v_uid IS NULL THEN RETURN; END IF;
  SELECT ct.id, ct.org_id, ct.created_at, ct.assigned_to, ct.created_by INTO c
    FROM contacts ct WHERE ct.id = p_contact_id;
  IF NOT FOUND OR c.org_id IS DISTINCT FROM get_user_org_id(v_uid) THEN RETURN; END IF;
  -- Same reach as the contacts read rule.
  IF NOT (has_role(v_uid, 'admin') OR has_role(v_uid, 'super_admin') OR has_role(v_uid, 'sales_manager')
          OR has_role(v_uid, 'support_manager') OR c.assigned_to = v_uid OR c.created_by = v_uid
          OR (is_dashboard_viewer() AND c.assigned_to IN (SELECT vs.user_id FROM viewer_scope vs WHERE vs.viewer_id = v_uid))) THEN
    RETURN;
  END IF;
  IF NOT COALESCE((SELECT (o.settings -> 'journey_changes' ->> 'enabled')::boolean FROM organizations o WHERE o.id = c.org_id), false) THEN
    RETURN;
  END IF;
  BEGIN v_pii := pii_protected(c.org_id); EXCEPTION WHEN OTHERS THEN v_pii := false; END;
  IF v_pii THEN v_skip := v_skip || ARRAY['phone','email']; END IF;

  RETURN QUERY
  WITH rows AS (
    SELECT l.id, l.occurred_at, l.actor_id, l.entity_type, l.event_type, l.details
      FROM activity_ledger l
     WHERE l.entity_type = 'contacts' AND l.entity_id = p_contact_id AND l.event_type = 'updated'
    UNION ALL
    SELECT l.id, l.occurred_at, l.actor_id, l.entity_type, l.event_type, l.details
      FROM activity_ledger l
     WHERE l.entity_type IN ('contact_phones', 'contact_emails')
       AND (l.details -> 'ref' ->> 'contact_id') = p_contact_id::text
  ),
  -- Leave out what was written while the contact was being created.
  later AS (SELECT * FROM rows r WHERE r.occurred_at > c.created_at + interval '5 seconds'),
  items AS (
    -- Field edits on the contact itself
    SELECT r.id, k.key AS field, r.details -> 'changes' -> k.key -> 'old' AS o, r.details -> 'changes' -> k.key -> 'new' AS n, 0 AS ord
      FROM later r, jsonb_object_keys(r.details -> 'changes') k(key)
     WHERE r.entity_type = 'contacts' AND k.key <> ALL (v_skip)
    UNION ALL
    -- Phone / email added or removed
    SELECT r.id,
           CASE WHEN r.entity_type = 'contact_phones' THEN 'phone' ELSE 'email' END,
           CASE WHEN r.event_type = 'deleted' THEN r.details -> 'snapshot' -> (CASE WHEN r.entity_type = 'contact_phones' THEN 'phone' ELSE 'email' END) END,
           CASE WHEN r.event_type = 'created' THEN r.details -> 'snapshot' -> (CASE WHEN r.entity_type = 'contact_phones' THEN 'phone' ELSE 'email' END) END,
           1
      FROM later r
     WHERE r.entity_type IN ('contact_phones', 'contact_emails') AND r.event_type IN ('created', 'deleted') AND NOT v_pii
    UNION ALL
    -- Phone / email edited
    SELECT r.id, (CASE WHEN r.entity_type = 'contact_phones' THEN 'phone' ELSE 'email' END) || CASE WHEN k.key LIKE '%_type' THEN '_type' ELSE '' END,
           r.details -> 'changes' -> k.key -> 'old', r.details -> 'changes' -> k.key -> 'new', 2
      FROM later r, jsonb_object_keys(r.details -> 'changes') k(key)
     WHERE r.entity_type IN ('contact_phones', 'contact_emails') AND r.event_type = 'updated'
       AND k.key IN ('phone', 'email', 'phone_type', 'email_type') AND NOT (v_pii AND k.key IN ('phone', 'email'))
  ),
  named AS (
    SELECT i.id, i.ord,
      CASE i.field
        WHEN 'assigned_to' THEN 'Assigned to' WHEN 'assigned_team_id' THEN 'Team'
        WHEN 'linkedin_url' THEN 'LinkedIn' WHEN 'twitter_url' THEN 'Twitter' WHEN 'github_url' THEN 'GitHub'
        WHEN 'facebook_url' THEN 'Facebook' WHEN 'photo_url' THEN 'Photo' WHEN 'source_url' THEN 'Source URL'
        WHEN 'phone_type' THEN 'Phone type' WHEN 'email_type' THEN 'Email type'
        WHEN 'do_not_call' THEN 'Do not call' WHEN 'do_not_email' THEN 'Do not email' WHEN 'do_not_whatsapp' THEN 'Do not WhatsApp'
        WHEN 'name_hi' THEN 'Name (Hindi)' WHEN 'utm_source' THEN 'UTM source' WHEN 'utm_medium' THEN 'UTM medium' WHEN 'utm_campaign' THEN 'UTM campaign'
        ELSE initcap(replace(i.field, '_', ' '))
      END AS label,
      CASE i.field
        WHEN 'assigned_to' THEN (SELECT trim(coalesce(p.first_name,'') || ' ' || coalesce(p.last_name,'')) FROM profiles p WHERE p.id::text = i.o #>> '{}')
        WHEN 'assigned_team_id' THEN (SELECT t.name FROM teams t WHERE t.id::text = i.o #>> '{}')
        ELSE i.o #>> '{}'
      END AS old_value,
      CASE i.field
        WHEN 'assigned_to' THEN (SELECT trim(coalesce(p.first_name,'') || ' ' || coalesce(p.last_name,'')) FROM profiles p WHERE p.id::text = i.n #>> '{}')
        WHEN 'assigned_team_id' THEN (SELECT t.name FROM teams t WHERE t.id::text = i.n #>> '{}')
        ELSE i.n #>> '{}'
      END AS new_value
    FROM items i
  )
  SELECT r.id, r.occurred_at,
         CASE WHEN r.actor_id IS NULL THEN 'System'
              ELSE (SELECT trim(coalesce(p.first_name,'') || ' ' || coalesce(p.last_name,'')) FROM profiles p WHERE p.id = r.actor_id) END,
         jsonb_agg(jsonb_build_object('label', nm.label, 'old', nm.old_value, 'new', nm.new_value) ORDER BY nm.ord, nm.label)
    FROM later r JOIN named nm ON nm.id = r.id
   WHERE nm.old_value IS DISTINCT FROM nm.new_value
   GROUP BY r.id, r.occurred_at, r.actor_id
   ORDER BY r.occurred_at DESC;
END;
$$;

REVOKE ALL ON FUNCTION public.get_contact_changes(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_contact_changes(uuid) TO authenticated;
