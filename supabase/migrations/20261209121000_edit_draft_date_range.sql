begin;

create function public.admin_save_draft_date_range(
  p_event_id uuid, p_start_date date, p_end_date date,
  p_opens time, p_closes time, p_remove_extra_windows boolean default false
)
returns boolean
language plpgsql security definer
set search_path = ''
as $$
declare
  previous public.events%rowtype;
  day_count integer;
  removed jsonb;
  added integer;
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;
  if p_start_date is null or p_end_date is null or not isfinite(p_start_date)
    or not isfinite(p_end_date) or p_opens is null or p_closes is null
    or p_opens >= p_closes or p_closes = '24:00'::time then
    raise exception 'Valid dates and opening hours are required' using errcode = '22023';
  end if;

  day_count := p_end_date - p_start_date + 1;
  select * into previous from public.events where id = p_event_id for update;
  if not found or previous.status <> 'draft' or previous.attendance_finalised_at is not null
    or day_count not between 1 and 31 then
    raise exception 'Valid draft event dates are required' using errcode = '22023';
  end if;
  if day_count < previous.min_days_for_certificate then
    raise exception 'The date range is shorter than the certificate threshold' using errcode = 'P0001';
  end if;
  if previous.start_date is not null and previous.start_date <> p_start_date then
    raise exception 'The configured start date must be kept' using errcode = '23514';
  end if;
  if exists (
    select 1 from public.event_days d where d.event_id = p_event_id and d.day_no <= day_count
    and (d.opens_at at time zone previous.timezone)::date <> p_start_date + d.day_no - 1
  ) then
    raise exception 'Existing windows do not match these dates' using errcode = '23514';
  end if;

  select coalesce(jsonb_agg(to_jsonb(d) order by d.day_no), '[]'::jsonb)
    into removed from public.event_days d where d.event_id = p_event_id and d.day_no > day_count;
  if removed <> '[]'::jsonb and p_remove_extra_windows is not true then
    raise exception 'Confirm removal of out-of-range windows' using errcode = '23514';
  end if;
  if removed <> '[]'::jsonb then
    delete from public.event_days where event_id = p_event_id and day_no > day_count;
  end if;

  update public.events set start_date = p_start_date, end_date = p_end_date, total_days = day_count
    where id = p_event_id;
  insert into public.event_days (event_id, day_no, opens_at, closes_at)
  select p_event_id, day.index + 1,
    ((p_start_date + day.index) + p_opens) at time zone previous.timezone,
    ((p_start_date + day.index) + p_closes) at time zone previous.timezone
  from generate_series(0, day_count - 1) as day(index)
  where not exists (
    select 1 from public.event_days d where d.event_id = p_event_id and d.day_no = day.index + 1
  );
  get diagnostics added = row_count;

  if (previous.start_date, previous.end_date) is not distinct from (p_start_date, p_end_date)
    and added = 0 and removed = '[]'::jsonb then
    return false;
  end if;
  insert into public.audit_logs (actor, actor_role, action, entity, entity_id, before, after)
  values (auth.uid(), 'admin', 'event.configure_dates', 'event', p_event_id::text,
    jsonb_build_object('start_date', previous.start_date, 'end_date', previous.end_date, 'removed_windows', removed),
    jsonb_build_object('start_date', p_start_date, 'end_date', p_end_date, 'windows_added', added));
  return true;
end;
$$;

revoke all on function public.admin_save_draft_date_range(uuid, date, date, time, time, boolean) from public, anon, authenticated;
grant execute on function public.admin_save_draft_date_range(uuid, date, date, time, time, boolean) to authenticated;

commit;
