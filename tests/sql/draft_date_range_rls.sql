begin;

insert into auth.users (id) values ('60000000-0000-4000-8000-000000000001');
insert into public.profiles (id, full_name, role)
values ('60000000-0000-4000-8000-000000000001', 'Test Admin', 'admin');
insert into public.events (id, slug, name, code_prefix, total_days, min_days_for_certificate)
values ('60000000-0000-4000-8000-000000000002', 'date-range-fixture', 'Test Event', 'RANGE', 6, 4);

set local role authenticated;
set local request.jwt.claim.sub = '60000000-0000-4000-8000-000000000001';
set local request.jwt.claims = '{"aal":"aal2"}';
do $$
declare
  event_id constant uuid := '60000000-0000-4000-8000-000000000002';
begin
  if not public.admin_save_draft_date_range(event_id, '2026-12-10', '2026-12-14', '14:00', '17:00') then
    raise exception 'First date range must save';
  end if;
  if (select count(*) from public.attendance_schedule(event_id)) <> 5 then
    raise exception 'A first date range must use the chosen end date';
  end if;

  perform public.save_attendance_window(event_id, 1, '2026-12-10 15:00', '2026-12-10 17:00');
  perform public.admin_save_draft_date_range(event_id, '2026-12-10', '2026-12-16', '16:00', '18:00');
  if (select opens_local from public.attendance_schedule(event_id) where day_no = 1) <> '2026-12-10T15:00'
    or (select opens_local from public.attendance_schedule(event_id) where day_no = 7) <> '2026-12-16T16:00' then
    raise exception 'An extension must preserve saved windows and fill the new ones';
  end if;

  begin
    perform public.admin_save_draft_date_range(event_id, '2026-12-10', '2026-12-14', '14:00', '17:00');
    raise exception 'Shortening must require explicit confirmation when windows would be removed';
  exception when check_violation then null;
  end;

  perform public.admin_save_draft_date_range(event_id, '2026-12-10', '2026-12-14', '14:00', '17:00', true);
  if (select count(*) from public.attendance_schedule(event_id)) <> 5
    or (select count(*) from public.event_days) <> 5
    or not exists (
      select 1 from public.audit_logs where action = 'event.configure_dates'
      and jsonb_array_length(before -> 'removed_windows') = 2
    ) then
    raise exception 'A confirmed reduction must audit the removed windows';
  end if;
end;
$$;

rollback;
