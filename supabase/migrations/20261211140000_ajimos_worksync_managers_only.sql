-- Callers do not get WorkSync (owner, 2026-12-11): everyone in a WorkSync
-- organisation can read all of its tasks, which could leak data. Only admins and
-- calling managers are sent as active; callers are sent as inactive, which
-- closes their access. A role change now reaches WorkSync at once too.

create or replace function public.push_people_to_worksync() returns void
language plpgsql security definer set search_path to 'public' as $$
declare
  c_org constant uuid := 'f07a3fa9-3a30-43bb-af2a-4c35bda2fce8';  -- Ajimos
  v_secret text;
  v_people jsonb;
begin
  select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'worksync_people_secret' limit 1;
  if v_secret is null then
    return;
  end if;

  select jsonb_agg(jsonb_build_object(
           'email', lower(u.email),
           'full_name', nullif(trim(concat_ws(' ', p.first_name, p.last_name)), ''),
           'manager_email', (select lower(m.email) from auth.users m where m.id = p.reports_to_user_id),
           'active', coalesce(p.is_active, false) and exists (
             select 1 from public.user_roles r where r.user_id = p.id and r.org_id = c_org and r.is_active
                and r.role in ('admin', 'sales_manager'))
         ))
    into v_people
    from public.profiles p
    join auth.users u on u.id = p.id
   where p.org_id = c_org and u.email is not null;

  perform net.http_post(
    url := 'https://dhbeivfeuewzkdeqkjpa.supabase.co/functions/v1/sync-crm-people',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-sync-secret', v_secret),
    body := jsonb_build_object('org', 'ajimos', 'people', coalesce(v_people, '[]'::jsonb)),
    timeout_milliseconds := 60000
  );
end;
$$;

revoke all on function public.push_people_to_worksync() from public, anon, authenticated;

drop trigger if exists trg_worksync_role_changed on public.user_roles;
create trigger trg_worksync_role_changed
  after update on public.user_roles for each row
  when (new.org_id = 'f07a3fa9-3a30-43bb-af2a-4c35bda2fce8'
        and (new.is_active, new.role) is distinct from (old.is_active, old.role))
  execute function public.trg_push_people_to_worksync();
