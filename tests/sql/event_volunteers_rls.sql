begin;

insert into auth.users (id) values
  ('20000000-0000-4000-8000-000000000001'),
  ('20000000-0000-4000-8000-000000000002'),
  ('20000000-0000-4000-8000-000000000003');
insert into public.profiles (id, full_name, role) values
  ('20000000-0000-4000-8000-000000000001', 'Test Admin', 'admin'),
  ('20000000-0000-4000-8000-000000000002', 'Test Volunteer One', 'volunteer'),
  ('20000000-0000-4000-8000-000000000003', 'Test Volunteer Two', 'volunteer');
insert into public.events (id, slug, name, code_prefix, total_days, min_days_for_certificate)
values ('20000000-0000-4000-8000-000000000004', 'fixture-event', 'Test Event', 'T', 1, 1);

set local role authenticated;
set local request.jwt.claim.sub = '20000000-0000-4000-8000-000000000001';
set local request.jwt.claims = '{"aal":"aal1"}';
do $$
begin
  perform public.assign_event_volunteers('20000000-0000-4000-8000-000000000004', array['20000000-0000-4000-8000-000000000002'::uuid]);
  raise exception 'Admins must verify MFA before assigning volunteers';
exception when insufficient_privilege then null;
end;
$$;

set local request.jwt.claims = '{"aal":"aal2"}';
do $$
declare
  event_id constant uuid := '20000000-0000-4000-8000-000000000004';
  volunteers constant uuid[] := array[
    '20000000-0000-4000-8000-000000000002'::uuid, '20000000-0000-4000-8000-000000000003'::uuid
  ];
begin
  if public.assign_event_volunteers(event_id, volunteers) <> 2 then
    raise exception 'Admin must be able to assign two volunteers together';
  end if;
  if public.assign_event_volunteers(event_id, volunteers) <> 0 then
    raise exception 'Retried assignment must not create duplicates';
  end if;
  if (select count(*) from public.audit_logs where action = 'event.volunteer_assign') <> 2 then
    raise exception 'Each successful assignment must be audited once';
  end if;
end;
$$;

set local request.jwt.claim.sub = '20000000-0000-4000-8000-000000000002';
do $$
begin
  if (select count(*) from public.event_volunteers) <> 1 then
    raise exception 'Volunteer must see only their own assignments';
  end if;
  if (select name from public.events) is distinct from 'Test Event' then
    raise exception 'Volunteer must see their assigned event name';
  end if;
  if exists (select 1 from public.audit_logs) then
    raise exception 'Volunteer must not see audit logs';
  end if;
  begin
    perform public.assign_event_volunteers('20000000-0000-4000-8000-000000000004', array['20000000-0000-4000-8000-000000000003'::uuid]);
    raise exception 'Volunteer must not assign volunteers';
  exception when insufficient_privilege then null;
  end;
end;
$$;

rollback;
