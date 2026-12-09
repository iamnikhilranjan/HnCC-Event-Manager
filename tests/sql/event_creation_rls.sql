begin;

insert into auth.users (id) values
  ('40000000-0000-4000-8000-000000000001'),
  ('40000000-0000-4000-8000-000000000002');
insert into public.profiles (id, full_name, role) values
  ('40000000-0000-4000-8000-000000000001', 'Test Admin', 'admin'),
  ('40000000-0000-4000-8000-000000000002', 'Test Volunteer', 'volunteer');
set local role authenticated;
set local request.jwt.claim.sub = '40000000-0000-4000-8000-000000000001';
set local request.jwt.claims = '{"aal":"aal2"}';

do $$
declare
  payload constant jsonb := '{"name":"First event","slug":"first-event","code_prefix":"ev01","start_date":"2026-12-10","end_date":"2026-12-15","opens":"14:00","closes":"17:00","identity_field":"email"}';
  first_id uuid;
  second_id uuid;
begin
  first_id := public.admin_create_event(payload);
  second_id := public.admin_create_event(payload || '{"name":"Second event","slug":"second-event","code_prefix":"EV02","certificates_enabled":false}');
  if (select count(*) from public.admin_events() where id in (first_id, second_id) and status = 'draft') <> 2 then
    raise exception 'Multiple events must start in draft and appear in the picker';
  end if;
  if (select count(*) from public.attendance_schedule(first_id) where opens_local is not null) <> 6
    or (select opens_local from public.attendance_schedule(first_id) where day_no = 6) <> '2026-12-15T14:00' then
    raise exception 'Default attendance time must be applied across all six days';
  end if;
  if (select count(*) from public.email_templates where event_id = first_id) <> 2
    or (select count(*) from public.email_templates where event_id = second_id) <> 1 then
    raise exception 'Draft event templates must honor the certificate setting';
  end if;
  begin
    perform public.admin_create_event(payload || '{"slug":"third-event","code_prefix":"EV01"}');
    raise exception 'Short codes must be unique regardless of case';
  exception when unique_violation then null;
  end;
  begin
    perform public.admin_set_event_status(first_id, 'archived');
    raise exception 'Drafts cannot be archived directly';
  exception when invalid_parameter_value then null;
  end;
  if not public.admin_set_event_status(first_id, 'open') then
    raise exception 'A configured draft should open';
  end if;
  if not public.admin_set_event_status(first_id, 'closed') then
    raise exception 'An open event should close';
  end if;
  begin
    perform public.admin_set_event_status(first_id, 'open', '  ');
    raise exception 'Reopening requires a reason';
  exception when invalid_parameter_value then null;
  end;
  if not public.admin_set_event_status(first_id, 'open', 'Resume after network maintenance') then
    raise exception 'A closed event can reopen with a reason';
  end if;
  perform public.admin_set_event_status(first_id, 'closed');
  perform public.admin_set_event_status(first_id, 'archived');
  if exists (select 1 from public.admin_events() where id = first_id) then
    raise exception 'Archived events must disappear from the normal switcher';
  end if;
  begin
    perform public.save_attendance_window(first_id, 1, '2026-12-10 15:00', '2026-12-10 17:00');
    raise exception 'Archived event schedules must be read-only';
  exception when invalid_parameter_value then null;
  end;
  if not exists (
    select 1 from public.audit_logs
    where action = 'event.status_change' and reason = 'Resume after network maintenance'
  ) then
    raise exception 'The reopen reason must be audited';
  end if;
  if (select count(*) from public.audit_logs where action = 'event.create') <> 2 then
    raise exception 'Only successfully created events should be audited';
  end if;
end;
$$;

set local request.jwt.claim.sub = '40000000-0000-4000-8000-000000000002';
do $$
begin
  begin
    perform public.admin_events();
    raise exception 'Volunteer cannot list global event settings';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.admin_create_event('{}');
    raise exception 'Volunteer cannot create an event';
  exception when insufficient_privilege then null;
  end;
end;
$$;

rollback;
