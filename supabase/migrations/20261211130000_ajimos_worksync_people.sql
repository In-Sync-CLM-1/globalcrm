-- Ajimos people get WorkSync accounts by themselves, so the Work-Sync button in
-- the side menu signs them straight in (owner, 2026-12-11: same as Redefine).
-- GlobalCRM is the source: the full people list goes to WorkSync's
-- sync-crm-people the moment someone is added, changed, made inactive or
-- removed, and every 15 minutes as a safety net. No phone numbers are sent.
--
-- The key is kept in Vault as 'worksync_people_secret' (set outside this file).
-- To add another organisation: list it here and in WorkSync's sync-crm-people.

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
             select 1 from public.user_roles r where r.user_id = p.id and r.org_id = c_org and r.is_active)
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

create or replace function public.trg_push_people_to_worksync() returns trigger
language plpgsql security definer set search_path to 'public' as $$
begin
  perform public.push_people_to_worksync();
  return null;
exception when others then
  -- Never block saving a person because WorkSync could not be reached; the
  -- 15-minute run catches up.
  raise warning 'push_people_to_worksync failed: %', sqlerrm;
  return null;
end;
$$;

revoke all on function public.trg_push_people_to_worksync() from public, anon, authenticated;

drop trigger if exists trg_worksync_people_added on public.profiles;
create trigger trg_worksync_people_added
  after insert on public.profiles for each row
  when (new.org_id = 'f07a3fa9-3a30-43bb-af2a-4c35bda2fce8')
  execute function public.trg_push_people_to_worksync();

drop trigger if exists trg_worksync_people_changed on public.profiles;
create trigger trg_worksync_people_changed
  after update on public.profiles for each row
  when ((new.org_id = 'f07a3fa9-3a30-43bb-af2a-4c35bda2fce8' or old.org_id = 'f07a3fa9-3a30-43bb-af2a-4c35bda2fce8')
        and (new.org_id, new.is_active, new.reports_to_user_id, new.email)
            is distinct from (old.org_id, old.is_active, old.reports_to_user_id, old.email))
  execute function public.trg_push_people_to_worksync();

drop trigger if exists trg_worksync_people_removed on public.profiles;
create trigger trg_worksync_people_removed
  after delete on public.profiles for each row
  when (old.org_id = 'f07a3fa9-3a30-43bb-af2a-4c35bda2fce8')
  execute function public.trg_push_people_to_worksync();

drop trigger if exists trg_worksync_role_added on public.user_roles;
create trigger trg_worksync_role_added
  after insert on public.user_roles for each row
  when (new.org_id = 'f07a3fa9-3a30-43bb-af2a-4c35bda2fce8')
  execute function public.trg_push_people_to_worksync();

drop trigger if exists trg_worksync_role_changed on public.user_roles;
create trigger trg_worksync_role_changed
  after update on public.user_roles for each row
  when (new.org_id = 'f07a3fa9-3a30-43bb-af2a-4c35bda2fce8' and new.is_active is distinct from old.is_active)
  execute function public.trg_push_people_to_worksync();

drop trigger if exists trg_worksync_role_removed on public.user_roles;
create trigger trg_worksync_role_removed
  after delete on public.user_roles for each row
  when (old.org_id = 'f07a3fa9-3a30-43bb-af2a-4c35bda2fce8')
  execute function public.trg_push_people_to_worksync();

select cron.schedule('ajimos-worksync-people', '*/15 * * * *', 'select public.push_people_to_worksync();');
