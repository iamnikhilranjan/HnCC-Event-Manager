begin;

create schema if not exists extensions;
create extension if not exists btree_gist with schema extensions;
set local search_path = public, extensions;

create table public.event_days (
  event_id uuid not null references public.events (id) on delete cascade,
  day_no integer not null check (day_no between 1 and 31),
  opens_at timestamptz not null,
  closes_at timestamptz not null check (closes_at > opens_at),
  force_open boolean not null default false,
  force_closed boolean not null default false,
  created_at timestamptz not null default now(),
  primary key (event_id, day_no),
  exclude using gist (event_id with =, tstzrange(opens_at, closes_at, '[)') with &&)
);

alter table public.event_days enable row level security;
revoke all on public.event_days from public, anon, authenticated;
grant select on public.event_days to authenticated;
create policy "Verified admins can read attendance windows"
  on public.event_days for select to authenticated using ((select private.is_admin()));

create function public.attendance_schedule(p_event_id uuid)
returns table (day_no integer, timezone text, opens_local text, closes_local text)
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;

  return query
    select day.number, e.timezone,
      to_char(d.opens_at at time zone e.timezone, 'YYYY-MM-DD"T"HH24:MI'),
      to_char(d.closes_at at time zone e.timezone, 'YYYY-MM-DD"T"HH24:MI')
    from public.events e
    cross join lateral generate_series(1, e.total_days) as day(number)
    left join public.event_days d on d.event_id = e.id and d.day_no = day.number
    where e.id = p_event_id
    order by day.number;
end;
$$;

create function public.save_attendance_window(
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
    or event_record.attendance_finalised_at is not null then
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

revoke all on function public.attendance_schedule(uuid) from public, anon, authenticated;
revoke all on function public.save_attendance_window(uuid, integer, timestamp, timestamp) from public, anon, authenticated;
grant execute on function public.attendance_schedule(uuid) to authenticated;
grant execute on function public.save_attendance_window(uuid, integer, timestamp, timestamp) to authenticated;

commit;
