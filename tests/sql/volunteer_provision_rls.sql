begin;

insert into auth.users (id, email, email_confirmed_at) values
  ('70000000-0000-4000-8000-000000000001', 'admin@example.invalid', now()),
  ('70000000-0000-4000-8000-000000000002', 'pending@example.invalid', null),
  ('70000000-0000-4000-8000-000000000003', 'volunteer@example.invalid', now());
insert into public.profiles (id, full_name, role) values
  ('70000000-0000-4000-8000-000000000001', 'Test Admin', 'admin'),
  ('70000000-0000-4000-8000-000000000003', 'Test Volunteer', 'volunteer');
insert into public.events (id, slug, name, code_prefix, total_days, min_days_for_certificate)
values ('70000000-0000-4000-8000-000000000004', 'provision-fixture', 'Test Event', 'INVITE', 1, 1);

set local role authenticated;
set local request.jwt.claim.sub = '70000000-0000-4000-8000-000000000001';
set local request.jwt.claims = '{"aal":"aal1"}';
do $$
begin
  perform public.admin_provision_event_volunteer('70000000-0000-4000-8000-000000000004', 'pending@example.invalid', 'Pending Volunteer');
  raise exception 'Password-only admin must not provision volunteers';
exception when insufficient_privilege then null;
end;
$$;

set local request.jwt.claims = '{"aal":"aal2"}';
do $$
declare
  event_id constant uuid := '70000000-0000-4000-8000-000000000004';
begin
  if public.admin_provision_event_volunteer(event_id, 'separate@example.invalid', 'New Volunteer') <> 'missing'
    or public.admin_provision_event_volunteer(event_id, 'admin@example.invalid', 'Unexpected Admin Change') <> 'unavailable' then
    raise exception 'Missing accounts are identified without changing existing admins';
  end if;
  if public.admin_provision_event_volunteer(event_id, 'pending@example.invalid', 'Pending Volunteer') <> 'pending' then
    raise exception 'Pending profiles should be assigned before sending an invitation';
  end if;
  perform public.admin_provision_event_volunteer(event_id, 'PENDING@example.invalid', 'Preserve Existing Name');
  if public.admin_provision_event_volunteer(event_id, 'volunteer@example.invalid', 'Existing Volunteer') <> 'assigned' then
    raise exception 'Existing confirmed volunteers should be assigned without a new invite';
  end if;
  if (select count(*) from public.event_staff) <> 2 or
    (select count(*) from public.audit_logs where action = 'volunteer.provision') <> 1 then
    raise exception 'Retrying setup must not create a duplicate profile or event assignment';
  end if;
end;
$$;

set local request.jwt.claim.sub = '70000000-0000-4000-8000-000000000003';
do $$
begin
  perform public.admin_provision_event_volunteer('70000000-0000-4000-8000-000000000004', 'pending@example.invalid', 'Pending Volunteer');
  raise exception 'Volunteer cannot provision another volunteer';
exception when insufficient_privilege then null;
end;
$$;

rollback;
