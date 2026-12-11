begin;

insert into auth.users (id, email, email_confirmed_at) values
  ('20000000-0000-4000-8000-000000000001', 'admin@example.test', now()),
  ('20000000-0000-4000-8000-000000000002', 'vol@example.test', now()),
  ('20000000-0000-4000-8000-000000000003', 'pending@example.test', null),
  ('20000000-0000-4000-8000-000000000004', 'gone@example.test', now());

insert into public.profiles (id, full_name, role, active) values
  ('20000000-0000-4000-8000-000000000001', 'Admin', 'admin', true),
  ('20000000-0000-4000-8000-000000000002', 'Volunteer', 'volunteer', true),
  ('20000000-0000-4000-8000-000000000003', 'Pending', 'volunteer', true),
  ('20000000-0000-4000-8000-000000000004', 'Inactive', 'volunteer', false);

set local role authenticated;

-- A volunteer cannot send links.
set local request.jwt.claim.sub = '20000000-0000-4000-8000-000000000002';
do $$
begin
  perform public.admin_staff_access_link('20000000-0000-4000-8000-000000000003');
  raise exception 'A volunteer must not send password links';
exception when insufficient_privilege then
  null;
end;
$$;

-- An admin without MFA cannot either.
set local request.jwt.claim.sub = '20000000-0000-4000-8000-000000000001';
set local request.jwt.claims = '{"aal":"aal1"}';
do $$
begin
  perform public.admin_staff_access_link('20000000-0000-4000-8000-000000000003');
  raise exception 'Password-only admin must not send password links';
exception when insufficient_privilege then
  null;
end;
$$;

set local request.jwt.claims = '{"aal":"aal2"}';
do $$
declare
  result jsonb;
begin
  result := public.admin_staff_access_link('20000000-0000-4000-8000-000000000002');
  if result ->> 'result' <> 'ok' or result ->> 'kind' <> 'recovery' or result ->> 'email' <> 'vol@example.test' then
    raise exception 'Accepted account must get a reset link, got %', result;
  end if;
  if public.admin_staff_access_link('20000000-0000-4000-8000-000000000002') ->> 'result' <> 'recent' then
    raise exception 'A second link within a minute must be refused';
  end if;
  result := public.admin_staff_access_link('20000000-0000-4000-8000-000000000003');
  if result ->> 'kind' <> 'invite' then
    raise exception 'Unaccepted invitation must be resent, got %', result;
  end if;
  if public.admin_staff_access_link('20000000-0000-4000-8000-000000000004') ->> 'result' <> 'inactive' then
    raise exception 'Deactivated accounts must not get links';
  end if;
  if public.admin_staff_access_link('20000000-0000-4000-8000-000000000001') ->> 'result' <> 'self' then
    raise exception 'Admins must not send a link to themselves';
  end if;
  if (select count(*) from public.audit_logs where action = 'staff.access_link') <> 2 then
    raise exception 'Each sent link must be audited once';
  end if;
end;
$$;

rollback;
