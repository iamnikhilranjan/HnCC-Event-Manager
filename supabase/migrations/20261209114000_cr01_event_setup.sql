begin;

alter table public.events
  add column start_date date,
  add column end_date date,
  add column venue text,
  add column created_by uuid references public.profiles on delete set null,
  add column cloned_from uuid references public.events on delete set null,
  add column identity_field text not null default 'roll_no' check (identity_field in ('roll_no', 'email')),
  add column next_participant_seq integer not null default 1 check (next_participant_seq > 0),
  add column csv_mapping jsonb,
  add column certificates_enabled boolean not null default true,
  add constraint events_dates check (
    (start_date is null and end_date is null)
    or (start_date is not null and end_date is not null and end_date - start_date + 1 = total_days)
  ),
  drop constraint events_status_check,
  add constraint events_status_check check (status in ('draft', 'open', 'closed', 'archived'));

create unique index events_code_prefix_uq on public.events (upper(code_prefix));

alter table public.event_volunteers rename to event_staff;
alter table public.event_staff rename column volunteer_id to profile_id;

-- Keep the already deployed roster bundle working during the frontend rollout.
create view public.event_volunteers with (security_invoker = true) as
select event_id, profile_id as volunteer_id, assigned_by, created_at from public.event_staff;
revoke all on public.event_volunteers from public, anon, authenticated;
grant select on public.event_volunteers to authenticated;

create type public.email_kind as enum ('qr_pass', 'certificate', 'other');
create table public.email_templates (
  event_id uuid not null references public.events on delete cascade,
  kind public.email_kind not null,
  subject text not null,
  body text not null,
  updated_by uuid references public.profiles on delete set null,
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  primary key (event_id, kind)
);
alter table public.email_templates enable row level security;
revoke all on public.email_templates from public, anon, authenticated;
grant select on public.email_templates to authenticated;
create policy "Verified admins can read email templates"
  on public.email_templates for select to authenticated using ((select private.is_admin()));

create function public.admin_events()
returns table (id uuid, name text, slug text, status text, start_date date, end_date date)
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;

  return query
    select e.id, e.name, e.slug, e.status, e.start_date, e.end_date
    from public.events e where e.status <> 'archived'
    order by case e.status when 'open' then 1 when 'draft' then 2 else 3 end, e.name, e.id;
end;
$$;

create function public.admin_create_event(payload jsonb)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  actor_id uuid := auth.uid();
  event_name text;
  event_slug text;
  prefix text;
  first_day date;
  last_day date;
  opens time;
  closes time;
  days integer;
  minimum integer;
  identity_field text;
  certificates boolean;
  created public.events%rowtype;
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;

  event_name := btrim(payload ->> 'name');
  event_slug := btrim(payload ->> 'slug');
  prefix := upper(btrim(payload ->> 'code_prefix'));
  first_day := (payload ->> 'start_date')::date;
  last_day := (payload ->> 'end_date')::date;
  opens := (payload ->> 'opens')::time;
  closes := (payload ->> 'closes')::time;
  identity_field := payload ->> 'identity_field';
  certificates := coalesce((payload ->> 'certificates_enabled')::boolean, true);
  if first_day is null or last_day is null or not isfinite(first_day) or not isfinite(last_day) then
    raise exception 'Valid event dates are required' using errcode = '22023';
  end if;
  days := last_day - first_day + 1;
  minimum := case when certificates then coalesce((payload ->> 'minimum_days')::integer, (2 * days + 2) / 3) else 1 end;

  if event_name is null or char_length(event_name) not between 1 and 120
    or event_slug is null or char_length(event_slug) > 80 or event_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$'
    or prefix is null or prefix !~ '^[A-Z0-9]{2,6}$'
    or days not between 1 and 31 or minimum not between 1 and days
    or opens is null or closes is null or opens >= closes or closes = '24:00'::time
    or identity_field is null or identity_field not in ('roll_no', 'email') then
    raise exception 'Invalid event settings' using errcode = '22023';
  end if;

  insert into public.events (
    name, slug, code_prefix, start_date, end_date, venue, total_days,
    min_days_for_certificate, identity_field, certificates_enabled, created_by
  ) values (
    event_name, event_slug, prefix, first_day, last_day, nullif(btrim(payload ->> 'venue'), ''),
    days, minimum, identity_field, certificates, actor_id
  ) returning * into created;

  insert into public.event_days (event_id, day_no, opens_at, closes_at)
  select created.id, day.index + 1,
    ((first_day + day.index) + opens) at time zone created.timezone,
    ((first_day + day.index) + closes) at time zone created.timezone
  from generate_series(0, days - 1) as day(index);

  insert into public.email_templates (event_id, kind, subject, body, updated_by)
  values (created.id, 'qr_pass', 'Your pass for {{event_name}}',
    'Hi {{name}}, open {{pass_link}} to view your event pass.', actor_id);
  if certificates then
    insert into public.email_templates (event_id, kind, subject, body, updated_by)
    values (created.id, 'certificate', 'Your certificate for {{event_name}}',
      'Hi {{name}}, your certificate for {{event_name}} is attached.', actor_id);
  end if;

  insert into public.audit_logs (actor, actor_role, action, entity, entity_id, after)
  values (actor_id, 'admin', 'event.create', 'event', created.id::text, to_jsonb(created));
  return created.id;
end;
$$;

revoke all on function public.admin_events(), public.admin_create_event(jsonb) from public, anon, authenticated;
grant execute on function public.admin_events(), public.admin_create_event(jsonb) to authenticated;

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

commit;
