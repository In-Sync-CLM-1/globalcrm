-- Applies to organisation: Ajimos (ajimos) only.
-- Owner instruction (TASK-0047): stop access of all Ajimos users. The organisation and its data stay.
-- Users are blocked from signing in (auth ban) and their open sessions are ended.
-- Platform admins are not touched. To restore access later: set banned_until back to NULL and is_active to true.

UPDATE auth.users u
   SET banned_until = 'infinity'
 WHERE u.id IN (
         SELECT p.id FROM public.profiles p
          JOIN public.organizations o ON o.id = p.org_id
         WHERE o.slug = 'ajimos'
       )
   AND NOT public.is_platform_admin(u.id);

DELETE FROM auth.sessions s
 WHERE s.user_id IN (
         SELECT p.id FROM public.profiles p
          JOIN public.organizations o ON o.id = p.org_id
         WHERE o.slug = 'ajimos'
       )
   AND NOT public.is_platform_admin(s.user_id);

UPDATE public.profiles p
   SET is_active = false
  FROM public.organizations o
 WHERE o.id = p.org_id AND o.slug = 'ajimos'
   AND NOT public.is_platform_admin(p.id);

UPDATE public.user_roles r
   SET is_active = false
  FROM public.organizations o
 WHERE o.id = r.org_id AND o.slug = 'ajimos'
   AND NOT public.is_platform_admin(r.user_id);
