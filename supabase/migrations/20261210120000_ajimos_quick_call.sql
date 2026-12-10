-- Applies to organisation: Ajimos only (checked in dialixa_org).
-- Quick call: the caller types a number. A number already in their list opens that contact; a new one becomes
-- their contact, so the call, its outcome and its talk time are recorded like any other call.
CREATE OR REPLACE FUNCTION public.ajimos_quick_call(_number text, _name text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_org uuid := public.dialixa_org();
  v_digits text := regexp_replace(COALESCE(_number, ''), '\D', '', 'g');
  v_name text := left(btrim(regexp_replace(COALESCE(_name, ''), '\s+', ' ', 'g')), 120);
  v_id uuid;
BEGIN
  PERFORM 1 FROM dialixa_extensions WHERE user_id = auth.uid() AND org_id = v_org;
  IF NOT FOUND THEN RAISE EXCEPTION 'You are not set up for Dialuno calling yet. Ask your administrator.'; END IF;

  v_digits := regexp_replace(v_digits, '^0+', '');
  IF length(v_digits) = 10 THEN v_digits := '91' || v_digits; END IF;
  IF length(v_digits) NOT BETWEEN 11 AND 15 OR (v_digits LIKE '91%' AND (length(v_digits) <> 12 OR v_digits !~ '^91[6-9]')) THEN
    RAISE EXCEPTION 'Enter a 10-digit Indian mobile number, or a full number with its country code';
  END IF;

  -- Two quick clicks on the same number make one contact.
  PERFORM pg_advisory_xact_lock(hashtext('ajimos_quick_call'), hashtext(right(v_digits, 10)));

  v_id := public.phone_app_match_contact(v_org, public.phone_app_is_privileged(v_org), v_digits);
  IF v_id IS NULL THEN
    IF public.dialixa_find_contact(v_org, auth.uid(), v_digits) IS NOT NULL THEN
      RAISE EXCEPTION 'This number is already with another caller. Ask your administrator to assign it to you.';
    END IF;
    INSERT INTO contacts (org_id, first_name, last_name, phone, source, status, created_by, assigned_to, pipeline_stage_id)
    VALUES (v_org, COALESCE(NULLIF(split_part(v_name, ' ', 1), ''), 'Quick call'),
            CASE WHEN position(' ' IN v_name) > 0 THEN substr(v_name, position(' ' IN v_name) + 1) END,
            '+' || v_digits, 'Quick call', 'new', auth.uid(), auth.uid(),
            (SELECT id FROM pipeline_stages WHERE org_id = v_org ORDER BY stage_order LIMIT 1))
    RETURNING id INTO v_id;
  END IF;
  RETURN (SELECT jsonb_build_object('id', id, 'name', btrim(concat_ws(' ', first_name, last_name))) FROM contacts WHERE id = v_id);
END;
$$;
REVOKE ALL ON FUNCTION public.ajimos_quick_call(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ajimos_quick_call(text, text) TO authenticated;
