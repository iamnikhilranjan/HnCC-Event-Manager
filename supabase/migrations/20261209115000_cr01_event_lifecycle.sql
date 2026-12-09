begin;

create function public.admin_set_event_status(p_event_id uuid, p_status text, p_reason text default null)
returns boolean
language plpgsql security definer
set search_path = ''
as $$
declare
  prior public.events%rowtype;
  updated public.events%rowtype;
  reason text := nullif(btrim(p_reason), '');
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;

  select * into prior from public.events where id = p_event_id for update;
  if not found or p_status is null then
    raise exception 'Event or status not found' using errcode = '22023';
  end if;
  if prior.status = p_status then return false; end if;

  if not (
    (prior.status = 'draft' and p_status = 'open')
    or (prior.status = 'open' and p_status = 'closed')
    or (prior.status = 'closed' and p_status in ('open', 'archived'))
  ) then
    raise exception 'Invalid event status transition' using errcode = '22023';
  end if;

  if prior.status = 'closed' and p_status = 'open' and reason is null then
    raise exception 'A reason is required to reopen an event' using errcode = '22023';
  end if;

  if p_status = 'open' and (
    prior.attendance_finalised_at is not null
    or prior.start_date is null
    or (select count(*) from public.event_days d where d.event_id = prior.id) <> prior.total_days
  ) then
    raise exception 'Event dates and attendance windows are required, and finalized events cannot reopen'
      using errcode = '23514';
  end if;

  update public.events set status = p_status where id = p_event_id returning * into updated;
  insert into public.audit_logs (actor, actor_role, action, entity, entity_id, before, after, reason)
  values (auth.uid(), 'admin', 'event.status_change', 'event', p_event_id::text,
    jsonb_build_object('status', prior.status), jsonb_build_object('status', updated.status), reason);
  return true;
end;
$$;

revoke all on function public.admin_set_event_status(uuid, text, text) from public, anon, authenticated;
grant execute on function public.admin_set_event_status(uuid, text, text) to authenticated;

create or replace function public.assign_event_volunteers(p_event_id uuid, p_volunteer_ids uuid[])
returns integer
language plpgsql security definer
set search_path = ''
as $$
declare
  actor_id uuid := (select auth.uid());
  assigned_count integer;
  matched_count integer;
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;

  if coalesce(cardinality(p_volunteer_ids), 0) not between 1 and 100
    or array_position(p_volunteer_ids, null) is not null then
    raise exception 'Select between 1 and 100 volunteers' using errcode = '22023';
  end if;

  perform 1 from public.events where id = p_event_id and status <> 'archived' for share;
  if not found then
    raise exception 'Event is missing or archived' using errcode = '22023';
  end if;

  perform p.id from public.profiles p
    where p.id = any (p_volunteer_ids) and p.active and p.role = 'volunteer'
    order by p.id for share;
  get diagnostics matched_count = row_count;
  if matched_count <> (select count(distinct id) from unnest(p_volunteer_ids) as id) then
    raise exception 'Every assignment must be for an active volunteer' using errcode = '22023';
  end if;

  with added as (
    insert into public.event_staff (event_id, profile_id, assigned_by)
    select p_event_id, id, actor_id from (select distinct unnest(p_volunteer_ids) as id) volunteers
    on conflict (event_id, profile_id) do nothing
    returning profile_id
  )
  insert into public.audit_logs (actor, actor_role, action, entity, entity_id, after)
  select actor_id, 'admin', 'event.volunteer_assign', 'event', p_event_id::text,
    jsonb_build_object('volunteer_id', profile_id)
  from added;
  get diagnostics assigned_count = row_count;
  return assigned_count;
end;
$$;

create or replace function public.save_attendance_window(
  p_event_id uuid,
  p_day_no integer,
  p_opens_local timestamp without time zone,
  p_closes_local timestamp without time zone
)
returns boolean
language plpgsql security definer
set search_path = ''
as $$
declare
  event_record public.events%rowtype;
  previous public.event_days%rowtype;
  saved public.event_days%rowtype;
  window_start timestamptz;
  window_end timestamptz;
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;

  select * into event_record from public.events e where e.id = p_event_id for update;
  if not found or p_day_no is null or p_day_no not between 1 and event_record.total_days
    or p_opens_local is null or p_closes_local is null
    or not isfinite(p_opens_local) or not isfinite(p_closes_local)
    or event_record.attendance_finalised_at is not null or event_record.status = 'archived' then
    raise exception 'Invalid or finalized attendance day' using errcode = '22023';
  end if;

  window_start := p_opens_local at time zone event_record.timezone;
  window_end := p_closes_local at time zone event_record.timezone;
  if window_start >= window_end
    or (window_start at time zone event_record.timezone) <> p_opens_local
    or (window_end at time zone event_record.timezone) <> p_closes_local then
    raise exception 'Invalid attendance window' using errcode = '22023';
  end if;

  select * into previous from public.event_days
    where event_id = p_event_id and day_no = p_day_no;

  insert into public.event_days as existing (event_id, day_no, opens_at, closes_at)
    values (p_event_id, p_day_no, window_start, window_end)
  on conflict (event_id, day_no) do update
    set opens_at = excluded.opens_at, closes_at = excluded.closes_at
    where (existing.opens_at, existing.closes_at) is distinct from (excluded.opens_at, excluded.closes_at)
  returning * into saved;

  if not found then return false; end if;

  insert into public.audit_logs (actor, actor_role, action, entity, entity_id, before, after)
    values (auth.uid(), 'admin', 'event.attendance_window_save', 'event_day',
      p_event_id::text || '/' || p_day_no::text, to_jsonb(previous), to_jsonb(saved));
  return true;
end;
$$;

commit;
