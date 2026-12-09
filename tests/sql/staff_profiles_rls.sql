begin;

insert into auth.users (id) values
  ('10000000-0000-4000-8000-000000000001'),
  ('10000000-0000-4000-8000-000000000002'),
  ('10000000-0000-4000-8000-000000000003');

insert into public.profiles (id, full_name, role, active) values
  ('10000000-0000-4000-8000-000000000001', 'Test Volunteer', 'volunteer', true),
  ('10000000-0000-4000-8000-000000000002', 'Test Admin', 'admin', true),
  ('10000000-0000-4000-8000-000000000003', 'Inactive Staff', 'volunteer', false);

set local role anon;
do $$
begin
  perform 1 from public.profiles;
  raise exception 'Anonymous profile reads must be denied';
exception when insufficient_privilege then
  null;
end;
$$;

set local role authenticated;
set local request.jwt.claim.sub = '10000000-0000-4000-8000-000000000001';
do $$
begin
  if (select array_agg(role::text) from public.profiles) is distinct from array['volunteer'] then
    raise exception 'A volunteer must see only their own profile';
  end if;

  begin
    update public.profiles set role = 'admin' where id = auth.uid();
    raise exception 'Staff must not be able to assign their own role';
  exception when insufficient_privilege then
    null;
  end;
end;
$$;

set local request.jwt.claim.sub = '10000000-0000-4000-8000-000000000003';
do $$
begin
  if exists (select 1 from public.profiles) then
    raise exception 'Inactive staff must not see an active profile';
  end if;
end;
$$;

set local request.jwt.claim.sub = '10000000-0000-4000-8000-000000000002';
set local request.jwt.claims = '{"aal":"aal1"}';
do $$
begin
  if public.can_access_admin() or (select count(*) from public.profiles) <> 1 then
    raise exception 'Password alone must not unlock admin access';
  end if;
end;
$$;

set local request.jwt.claims = '{"aal":"aal2"}';
do $$
begin
  if not public.can_access_admin() or (select count(*) from public.profiles) <> 3 then
    raise exception 'An active admin with MFA must have admin access';
  end if;
end;
$$;

set local request.jwt.claim.sub = '10000000-0000-4000-8000-000000000001';
do $$
begin
  if public.can_access_admin() or (select count(*) from public.profiles) <> 1 then
    raise exception 'MFA must not add admin privileges to a volunteer';
  end if;
end;
$$;

rollback;
