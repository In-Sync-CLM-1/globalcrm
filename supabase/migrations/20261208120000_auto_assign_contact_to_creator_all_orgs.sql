-- Owner rule, 2026-12-08: platform-wide, a contact someone adds (by hand or
-- by upload) is assigned to that person when no one else is chosen.
-- Previously opt-in per org (RMPL, then Ajimos). Now on for every org,
-- including orgs created later; an org can still opt out with
-- organization_settings.auto_assign_to_creator = false.

alter table public.organization_settings
  alter column auto_assign_to_creator set default true;

update public.organization_settings
   set auto_assign_to_creator = true
 where auto_assign_to_creator is distinct from true;

create or replace function public.assign_new_contact_to_creator()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.assigned_to is null
     and new.created_by is not null
     and not exists (
       select 1 from public.organization_settings os
       where os.org_id = new.org_id and os.auto_assign_to_creator = false
     )
  then
    new.assigned_to := new.created_by;
  end if;
  return new;
end;
$$;
