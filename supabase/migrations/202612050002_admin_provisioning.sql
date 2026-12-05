create or replace function public.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, role)
  values (new.id, 'user')
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists loctrack_on_auth_user_created on auth.users;
create trigger loctrack_on_auth_user_created
after insert on auth.users
for each row execute function public.handle_new_auth_user();

insert into public.profiles (id, role)
select id, 'user'
from auth.users
on conflict (id) do nothing;

create or replace function public.grant_admin_role(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from auth.users where id = p_user_id) then
    raise exception 'No Auth user exists with ID %', p_user_id
      using errcode = '22023';
  end if;

  insert into public.profiles (id, role)
  values (p_user_id, 'admin')
  on conflict (id) do update
  set role = 'admin';
end;
$$;

revoke all on function public.grant_admin_role(uuid) from public, anon, authenticated;
revoke insert, update, delete on public.profiles from anon, authenticated;
grant select on public.profiles to authenticated;
