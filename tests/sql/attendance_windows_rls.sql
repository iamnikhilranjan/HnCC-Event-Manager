begin;

insert into auth.users (id) values
  ('30000000-0000-4000-8000-000000000001'),
  ('30000000-0000-4000-8000-000000000002');
insert into public.profiles (id, full_name, role) values
  ('30000000-0000-4000-8000-000000000001', 'Test Admin', 'admin'),
  ('30000000-0000-4000-8000-000000000002', 'Test Volunteer', 'volunteer');
insert into public.events (id, slug, name, code_prefix, timezone, total_days, min_days_for_certificate)
values ('30000000-0000-4000-8000-000000000003', 'window-fixture', 'Test Event', 'T', 'Asia/Kolkata', 2, 1);

set local role authenticated;
set local request.jwt.claim.sub = '30000000-0000-4000-8000-000000000001';
set local request.jwt.claims = '{"aal":"aal2"}';
do $$
declare
  event_id constant uuid := '30000000-0000-4000-8000-000000000003';
begin
  if (select count(*) from public.attendance_schedule(event_id)) <> 2 then
    raise exception 'Unset event days should still appear in the schedule';
  end if;
  if not public.save_attendance_window(event_id, 1, '2026-12-10 14:00', '2026-12-10 17:00')
    or public.save_attendance_window(event_id, 1, '2026-12-10 14:00', '2026-12-10 17:00') then
    raise exception 'New windows should save and identical retries should be idempotent';
  end if;
  if (select opens_at from public.event_days where day_no = 1) <> '2026-12-10 08:30+00'::timestamptz
    or (select opens_local from public.attendance_schedule(event_id) where day_no = 1) <> '2026-12-10T14:00' then
    raise exception 'Attendance windows must round-trip in the event time zone';
  end if;

  begin
    perform public.save_attendance_window(event_id, 2, '2026-12-10 16:59', '2026-12-10 18:00');
    raise exception 'Overlapping windows must be rejected';
  exception when exclusion_violation then null;
  end;

  if not public.save_attendance_window(event_id, 2, '2026-12-10 17:00', '2026-12-10 18:00') then
    raise exception 'Back-to-back windows should be permitted';
  end if;
  if (select count(*) from public.audit_logs where action = 'event.attendance_window_save') <> 2 then
    raise exception 'Only persisted changes should create audit records';
  end if;
end;
$$;

set local request.jwt.claim.sub = '30000000-0000-4000-8000-000000000002';
do $$
begin
  begin
    perform public.attendance_schedule('30000000-0000-4000-8000-000000000003');
    raise exception 'Volunteer must not read the admin schedule';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.save_attendance_window('30000000-0000-4000-8000-000000000003', 1, '2026-12-10 14:00', '2026-12-10 17:00');
    raise exception 'Volunteer must not write the schedule';
  exception when insufficient_privilege then null;
  end;
end;
$$;

rollback;
