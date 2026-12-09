begin;

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
grant usage on schema private to authenticated;

create function private.is_admin()
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select coalesce((select auth.jwt() ->> 'aal') = 'aal2', false)
    and exists (
      select 1 from public.profiles
      where id = (select auth.uid()) and active and role = 'admin'
    );
$$;

revoke all on function private.is_admin() from public, anon, authenticated;
grant execute on function private.is_admin() to authenticated;

create policy "Verified admins can read staff profiles"
  on public.profiles for select to authenticated
  using ((select private.is_admin()));

create function public.can_access_admin()
returns boolean
language sql stable security invoker
set search_path = ''
as $$ select private.is_admin(); $$;

revoke all on function public.can_access_admin() from public, anon, authenticated;
grant execute on function public.can_access_admin() to authenticated;

commit;
