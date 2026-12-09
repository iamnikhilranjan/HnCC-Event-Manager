begin;

insert into auth.users (id) values
  ('50000000-0000-4000-8000-000000000001'),
  ('50000000-0000-4000-8000-000000000002');
insert into public.profiles (id, full_name, role) values
  ('50000000-0000-4000-8000-000000000001', 'Test Admin', 'admin'),
  ('50000000-0000-4000-8000-000000000002', 'Test Volunteer', 'volunteer');
insert into public.events (id, slug, name, code_prefix, total_days, min_days_for_certificate)
values ('50000000-0000-4000-8000-000000000003', 'undated-fixture', 'Test Event', 'LEG', 6, 4);
insert into public.event_days (event_id, day_no, opens_at, closes_at)
values ('50000000-0000-4000-8000-000000000003', 2, '2026-12-11 09:30+00', '2026-12-11 11:30+00');

set local role authenticated;
set local request.jwt.claim.sub = '50000000-0000-4000-8000-000000000001';
set local request.jwt.claims = '{"aal":"aal2"}';
do $$
declare
  event_id constant uuid := '50000000-0000-4000-8000-000000000003';
begin
  begin
    perform public.admin_configure_event_dates(event_id, '2026-12-11', '14:00', '17:00');
    raise exception 'Dates must match any existing window';
  exception when check_violation then null;
  end;

  if not public.admin_configure_event_dates(event_id, '2026-12-10', '14:00', '17:00') then
    raise exception 'An undated draft should accept a valid schedule';
  end if;

  if (select count(*) from public.attendance_schedule(event_id) where opens_local is not null) <> 6
    or (select opens_local from public.attendance_schedule(event_id) where day_no = 2) <> '2026-12-11T15:00'
    or (select opens_local from public.attendance_schedule(event_id) where day_no = 6) <> '2026-12-15T14:00' then
    raise exception 'Missing windows should be filled and existing windows preserved';
  end if;

  if public.admin_configure_event_dates(event_id, '2026-12-10', '14:00', '17:00') then
    raise exception 'Identical retries should be idempotent';
  end if;
  if (select count(*) from public.audit_logs where action = 'event.configure_dates') <> 1 then
    raise exception 'Only the successful configuration should be audited';
  end if;
  if not public.admin_set_event_status(event_id, 'open') then
    raise exception 'The configured legacy event should be able to open';
  end if;
end;
$$;

set local request.jwt.claim.sub = '50000000-0000-4000-8000-000000000002';
do $$
begin
  perform public.admin_configure_event_dates('50000000-0000-4000-8000-000000000003', '2026-12-10', '14:00', '17:00');
  raise exception 'Volunteer cannot configure event dates';
exception when insufficient_privilege then null;
end;
$$;

rollback;
