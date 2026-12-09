begin;

create function public.admin_configure_event_dates(
  p_event_id uuid, p_start_date date, p_opens time, p_closes time
)
returns boolean
language plpgsql security definer
set search_path = ''
as $$
declare
  previous public.events%rowtype;
  final_day date;
  added integer;
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;

  if p_start_date is null or not isfinite(p_start_date) or p_opens is null
    or p_closes is null or p_opens >= p_closes or p_closes = '24:00'::time then
    raise exception 'Valid dates and opening hours are required' using errcode = '22023';
  end if;

  select * into previous from public.events where id = p_event_id for update;
  if not found or previous.status <> 'draft' then
    raise exception 'Only draft events can be configured here' using errcode = '22023';
  end if;
  if previous.start_date = p_start_date then return false; end if;
  if previous.start_date is not null then
    raise exception 'Event dates are already configured' using errcode = '22023';
  end if;

  final_day := p_start_date + previous.total_days - 1;
  if exists (
    select 1 from public.event_days d where d.event_id = p_event_id
    and (d.opens_at at time zone previous.timezone)::date <> p_start_date + d.day_no - 1
  ) then
    raise exception 'Existing day windows do not match these dates' using errcode = '23514';
  end if;

  update public.events set start_date = p_start_date, end_date = final_day
    where id = p_event_id;

  insert into public.event_days (event_id, day_no, opens_at, closes_at)
  select p_event_id, day.index + 1,
    ((p_start_date + day.index) + p_opens) at time zone previous.timezone,
    ((p_start_date + day.index) + p_closes) at time zone previous.timezone
  from generate_series(0, previous.total_days - 1) as day(index)
  where not exists (
    select 1 from public.event_days d where d.event_id = p_event_id and d.day_no = day.index + 1
  );
  get diagnostics added = row_count;

  insert into public.audit_logs (actor, actor_role, action, entity, entity_id, before, after)
  values (auth.uid(), 'admin', 'event.configure_dates', 'event', p_event_id::text,
    jsonb_build_object('start_date', previous.start_date, 'end_date', previous.end_date),
    jsonb_build_object('start_date', p_start_date, 'end_date', final_day, 'windows_added', added));
  return true;
end;
$$;

revoke all on function public.admin_configure_event_dates(uuid, date, time, time) from public, anon, authenticated;
grant execute on function public.admin_configure_event_dates(uuid, date, time, time) to authenticated;

commit;
