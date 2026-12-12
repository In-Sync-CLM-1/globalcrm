-- RMPL signs in by SSO and is not on the self-serve trial: no free-trial banner.
UPDATE public.organizations
   SET settings = jsonb_set(COALESCE(settings, '{}'::jsonb), '{billing}',
                            COALESCE(settings -> 'billing', '{}'::jsonb) || '{"hide_trial_banner": true}'::jsonb)
 WHERE slug = 'rmpl';
