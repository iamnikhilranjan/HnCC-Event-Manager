begin;

create table public.events (
  id uuid primary key default gen_random_uuid(),
  slug text unique not null,
  name text not null,
  code_prefix text not null,
  timezone text not null default 'Asia/Kolkata',
  total_days integer not null check (total_days between 1 and 31),
  min_days_for_certificate integer not null
    check (min_days_for_certificate between 1 and total_days),
  status text not null default 'draft' check (status in ('draft', 'open', 'closed')),
  attendance_finalised_at timestamptz,
  settings jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table public.event_volunteers (
  event_id uuid not null references public.events (id) on delete cascade,
  volunteer_id uuid not null references public.profiles (id) on delete cascade,
  assigned_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (event_id, volunteer_id)
);
create index event_volunteers_by_volunteer on public.event_volunteers (volunteer_id, event_id);

create table public.audit_logs (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  actor uuid,
  actor_role public.app_role,
  action text not null,
  entity text not null,
  entity_id text,
  before jsonb,
  after jsonb,
  reason text,
  created_at timestamptz not null default now()
);

alter table public.events enable row level security;
alter table public.event_volunteers enable row level security;
alter table public.audit_logs enable row level security;
revoke all on public.events, public.event_volunteers, public.audit_logs from public, anon, authenticated;
grant select (id, name) on public.events to authenticated;
grant select on public.event_volunteers, public.audit_logs to authenticated;

create policy "Admins or assigned active volunteers can view assignments"
  on public.event_volunteers for select to authenticated
  using (
    (select private.is_admin())
    or (
      volunteer_id = (select auth.uid())
      and exists (
        select 1 from public.profiles p
        where p.id = volunteer_id and p.active and p.role = 'volunteer'
      )
    )
  );

create policy "Admins or assigned active volunteers can view events"
  on public.events for select to authenticated
  using (
    (select private.is_admin())
    or exists (
      select 1 from public.event_volunteers assignment
      where assignment.event_id = events.id and assignment.volunteer_id = (select auth.uid())
    )
  );

create policy "Verified admins can read audit history"
  on public.audit_logs for select to authenticated
  using ((select private.is_admin()));

create function public.assign_event_volunteers(p_event_id uuid, p_volunteer_ids uuid[])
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

  perform 1 from public.events where id = p_event_id for key share;
  if not found then
    raise exception 'Event not found' using errcode = '22023';
  end if;

  perform p.id from public.profiles p
    where p.id = any (p_volunteer_ids) and p.active and p.role = 'volunteer'
    order by p.id for share;
  get diagnostics matched_count = row_count;
  if matched_count <> (select count(distinct id) from unnest(p_volunteer_ids) as id) then
    raise exception 'Every assignment must be for an active volunteer' using errcode = '22023';
  end if;

  with added as (
    insert into public.event_volunteers (event_id, volunteer_id, assigned_by)
    select p_event_id, id, actor_id from (select distinct unnest(p_volunteer_ids) as id) volunteers
    on conflict (event_id, volunteer_id) do nothing
    returning volunteer_id
  )
  insert into public.audit_logs (actor, actor_role, action, entity, entity_id, after)
  select actor_id, 'admin', 'event.volunteer_assign', 'event', p_event_id::text,
    jsonb_build_object('volunteer_id', volunteer_id)
  from added;
  get diagnostics assigned_count = row_count;
  return assigned_count;
end;
$$;

revoke all on function public.assign_event_volunteers(uuid, uuid[]) from public, anon, authenticated;
grant execute on function public.assign_event_volunteers(uuid, uuid[]) to authenticated;

commit;
