-- M6: dashboard, attendance grid, report exports, all-events screen, clone (CR-01 §4.5/4.6),
-- users screen and audit log. Read-only RPCs return jsonb; every mutating RPC is audited.
--
-- Definitions (plan §6.4, used exactly):
--   present on day N  = a non-voided attendance row exists for that participant and day
--   absent on day N   = approved, the day's window has opened (opens_at <= now()), and no such row
--   days elapsed      = days whose opens_at is in the past
--   attendance %      = days_attended / days_elapsed during the event, days_attended / total_days after
-- Dashboard counts are over participants whose status is currently 'approved', so
-- present + absent = approved for every opened day.
begin;

-- One row per approved participant: their per-day marks, days attended and both percentages.
create function private.attendance_grid(p_event_id uuid)
returns table (
  participant_id uuid, participant_code text, name text, roll_no text, branch text, sessions text,
  days jsonb, days_attended integer, days_elapsed integer, total_days integer,
  pct_elapsed numeric, pct_total numeric
)
language sql stable set search_path = ''
as $$
  with ev as (
    select e.id, e.total_days,
      (select count(*)::integer from public.event_days d where d.event_id = e.id and d.opens_at <= now()) as elapsed
    from public.events e where e.id = p_event_id
  ), marks as (
    select a.participant_id, a.day_no, a.checked_in_at, a.method
    from public.attendance a where a.event_id = p_event_id and a.voided_at is null
  ), counted as (
    select p.*, (select count(*)::integer from marks m where m.participant_id = p.id) as attended
    from public.participants p where p.event_id = p_event_id and p.status = 'approved'
  )
  select c.id, c.participant_code, c.name, c.roll_no, c.branch,
    (select string_agg(s.name, ', ' order by s.name) from public.participant_sessions ps
       join public.sessions s on s.id = ps.session_id where ps.participant_id = c.id),
    coalesce((select jsonb_agg(jsonb_build_object('day_no', d.day_no, 'opened', d.opens_at <= now(),
        'at', m.checked_in_at, 'method', m.method) order by d.day_no)
      from public.event_days d left join marks m on m.participant_id = c.id and m.day_no = d.day_no
      where d.event_id = p_event_id), '[]'),
    c.attended, ev.elapsed, ev.total_days,
    case when ev.elapsed > 0 then least(100, round(100.0 * c.attended / ev.elapsed, 1)) end,
    round(100.0 * c.attended / ev.total_days, 1)
  from counted c cross join ev
  order by c.participant_code;
$$;

create function public.dashboard_summary(p_event_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  ev public.events%rowtype;
  live integer;
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;
  select * into ev from public.events where id = p_event_id;
  if not found then
    raise exception 'Event not found' using errcode = '22023';
  end if;
  live := case when ev.status = 'open' then private.current_day(p_event_id) end;

  return jsonb_build_object(
    'generated_at', now(),
    'event', jsonb_build_object('id', ev.id, 'name', ev.name, 'status', ev.status, 'timezone', ev.timezone,
      'total_days', ev.total_days, 'live_day', live, 'finalised', ev.attendance_finalised_at is not null,
      'days_elapsed', (select count(*) from public.event_days d where d.event_id = ev.id and d.opens_at <= now())),
    'totals', (select jsonb_build_object(
        'registered', count(*),
        'pending', count(*) filter (where p.status = 'imported'),
        'approved', count(*) filter (where p.status = 'approved'),
        'rejected', count(*) filter (where p.status = 'rejected'),
        'withdrawn', count(*) filter (where p.status = 'withdrawn'))
      from public.participants p where p.event_id = ev.id),
    'days', coalesce((select jsonb_agg(jsonb_build_object(
        'day_no', d.day_no, 'opens_at', d.opens_at, 'closes_at', d.closes_at,
        'opened', d.opens_at <= now(), 'live', d.day_no = live,
        'force_open', d.force_open, 'force_closed', d.force_closed,
        'present', x.present,
        'absent', case when d.opens_at <= now() then x.approved - x.present end) order by d.day_no)
      from public.event_days d cross join lateral (
        select count(*) filter (where p.status = 'approved') as approved,
          count(*) filter (where p.status = 'approved' and exists (select 1 from public.attendance a
            where a.participant_id = p.id and a.day_no = d.day_no and a.voided_at is null)) as present
        from public.participants p where p.event_id = ev.id) x
      where d.event_id = ev.id), '[]'),
    'sessions', coalesce((select jsonb_agg(jsonb_build_object(
        'id', s.id, 'name', s.name, 'registered', x.registered, 'approved', x.approved,
        'present_today', case when live is not null then x.present_today end,
        'avg_pct', x.avg_pct) order by s.name)
      from public.sessions s cross join lateral (
        select count(*) as registered,
          count(*) filter (where p.status = 'approved') as approved,
          count(*) filter (where p.status = 'approved' and exists (select 1 from public.attendance a
            where a.participant_id = p.id and a.day_no = live and a.voided_at is null)) as present_today,
          (select round(avg(g.pct_elapsed), 1) from private.attendance_grid(ev.id) g
            join public.participant_sessions gs on gs.participant_id = g.participant_id
            where gs.session_id = s.id) as avg_pct
        from public.participant_sessions ps join public.participants p on p.id = ps.participant_id
        where ps.session_id = s.id) x
      where s.event_id = ev.id), '[]'),
    'qr', (with latest as (
        select distinct on (j.participant_id) j.participant_id, j.state
        from public.email_jobs j where j.event_id = ev.id and j.kind = 'qr_pass'
        order by j.participant_id, j.created_at desc)
      select jsonb_build_object(
        'approved', count(*),
        'issued', count(*) filter (where exists (select 1 from public.qr_tokens t
          where t.participant_id = p.id and t.revoked_at is null)),
        'emailed', count(*) filter (where l.state in ('sent', 'delivered')),
        'in_progress', count(*) filter (where l.state in ('queued', 'sending')),
        'failed', count(*) filter (where l.state in ('failed', 'bounced', 'complained')),
        'not_sent', count(*) filter (where l.state is null or l.state = 'cancelled'))
      from public.participants p left join latest l on l.participant_id = p.id
      where p.event_id = ev.id and p.status = 'approved'),
    'email', (select coalesce(jsonb_object_agg(state, total), '{}') from (
        select j.state, count(*) as total from public.email_jobs j
        where j.event_id = ev.id and j.kind = 'qr_pass' group by 1) as states),
    'recent', coalesce((select jsonb_agg(r order by r.at desc) from (
        select se.created_at as at, se.result, se.day_no, p.participant_code, p.name, sp.full_name as scanner
        from public.scan_events se
        left join public.participants p on p.id = se.participant_id
        left join public.profiles sp on sp.id = se.scanner_id
        where se.event_id = ev.id and se.result is not null
        order by se.created_at desc limit 10) r), '[]')
  );
end;
$$;

create function private.check_page(p_offset integer, p_limit integer)
returns void
language plpgsql immutable set search_path = ''
as $$
begin
  if p_offset is null or p_offset < 0 or p_limit is null or p_limit not between 1 and 1000 then
    raise exception 'Invalid page' using errcode = '22023';
  end if;
end;
$$;

-- Six-day grid (plan §12.1 screen 7, §13 matrix export). Paginated by offset; ordered by code.
create function public.admin_attendance_grid(p_event_id uuid, p_offset integer default 0, p_limit integer default 1000)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;
  perform private.check_page(p_offset, p_limit);
  return coalesce((select jsonb_agg(to_jsonb(g) order by g.participant_code)
    from (select * from private.attendance_grid(p_event_id) offset p_offset limit p_limit) g), '[]');
end;
$$;

-- Report rows (plan §13). Times are rendered in the event's time zone for spreadsheets.
create function public.report_participants(p_event_id uuid, p_offset integer default 0, p_limit integer default 1000)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  tz text;
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;
  perform private.check_page(p_offset, p_limit);
  select timezone into tz from public.events where id = p_event_id;
  return coalesce((select jsonb_agg(r order by r.participant_code) from (
    select p.participant_code, p.name, p.certificate_name, p.email::text as email, p.roll_no, p.branch,
      p.contact_number, p.whatsapp_number,
      (select string_agg(s.name, ', ' order by s.name) from public.participant_sessions ps
         join public.sessions s on s.id = ps.session_id where ps.participant_id = p.id) as sessions,
      p.status::text as status,
      (select 'v' || t.version from public.qr_tokens t
         where t.participant_id = p.id and t.revoked_at is null) as qr,
      (select j.state::text from public.email_jobs j where j.participant_id = p.id and j.kind = 'qr_pass'
         order by j.created_at desc limit 1) as email_status,
      p.email_bad,
      to_char(p.registered_at at time zone tz, 'YYYY-MM-DD HH24:MI') as registered_at,
      -- Extra CSV fields the mapping marks for export, in mapping order, under their labels.
      (select coalesce(jsonb_agg(jsonb_build_object('label', coalesce(m.item ->> 'label', m.item ->> 'key'),
          'value', p.extra ->> (m.item ->> 'key')) order by m.ord), '[]')
        from public.events e, jsonb_array_elements(coalesce(e.csv_mapping, '[]')) with ordinality as m(item, ord)
        where e.id = p.event_id and m.item ->> 'field' = 'extra'
          and coalesce((m.item ->> 'includeInExports')::boolean, true)) as extra
    from public.participants p where p.event_id = p_event_id
    order by p.participant_code offset p_offset limit p_limit) r), '[]');
end;
$$;

create function public.report_attendance_long(p_event_id uuid, p_offset integer default 0, p_limit integer default 1000)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  tz text;
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;
  perform private.check_page(p_offset, p_limit);
  select timezone into tz from public.events where id = p_event_id;
  return coalesce((select jsonb_agg(r) from (
    select p.participant_code, p.name, a.day_no,
      to_char(a.checked_in_at at time zone tz, 'YYYY-MM-DD HH24:MI:SS') as checked_in_at,
      a.method::text as method, sp.full_name as scanned_by, a.note,
      a.voided_at is not null as voided,
      to_char(a.voided_at at time zone tz, 'YYYY-MM-DD HH24:MI:SS') as voided_at,
      vp.full_name as voided_by, a.void_reason
    from public.attendance a
    join public.participants p on p.id = a.participant_id
    join public.profiles sp on sp.id = a.scanned_by
    left join public.profiles vp on vp.id = a.voided_by
    where a.event_id = p_event_id
    order by a.checked_in_at, a.id offset p_offset limit p_limit) r), '[]');
end;
$$;

create function public.report_email_log(p_event_id uuid, p_offset integer default 0, p_limit integer default 1000)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  tz text;
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;
  perform private.check_page(p_offset, p_limit);
  select timezone into tz from public.events where id = p_event_id;
  return coalesce((select jsonb_agg(r) from (
    select to_char(j.created_at at time zone tz, 'YYYY-MM-DD HH24:MI:SS') as queued_at,
      p.participant_code, p.name, j.to_email::text as to_email, j.kind::text as kind, j.state::text as state,
      j.attempts, j.is_resend,
      to_char(j.sent_at at time zone tz, 'YYYY-MM-DD HH24:MI:SS') as sent_at,
      to_char(j.delivered_at at time zone tz, 'YYYY-MM-DD HH24:MI:SS') as delivered_at,
      j.bounce_type, j.last_error
    from public.email_jobs j join public.participants p on p.id = j.participant_id
    where j.event_id = p_event_id
    order by j.created_at, j.id offset p_offset limit p_limit) r), '[]');
end;
$$;

-- CR-01 §4.6: all events, newest first, archived included.
create function public.admin_all_events()
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;
  return coalesce((select jsonb_agg(r order by r.start_date desc nulls last, r.created_at desc) from (
    select e.id, e.name, e.slug, e.code_prefix, e.status, e.start_date, e.end_date, e.created_at,
      src.name as cloned_from,
      (select count(*) from public.participants p where p.event_id = e.id) as participants,
      (select count(distinct j.participant_id) from public.email_jobs j
         where j.event_id = e.id and j.kind = 'qr_pass' and j.state in ('sent', 'delivered')) as qr_sent,
      case when e.status = 'open' then (select count(*) from public.attendance a
         where a.event_id = e.id and a.voided_at is null and a.day_no = private.current_day(e.id)) end as present_today
    from public.events e left join public.events src on src.id = e.cloned_from) r), '[]');
end;
$$;

-- CR-01 §4.5. Copies settings, windows shifted to the new start date (same local times), identity
-- field, CSV mapping, email text and optionally volunteers. Never participants, attendance, tokens,
-- emails or certificates. The clone is a draft.
create function public.admin_clone_event(
  p_source_id uuid, p_name text, p_code_prefix text, p_start_date date, p_copy_staff boolean default false
)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  actor_id uuid := auth.uid();
  src public.events%rowtype;
  created public.events%rowtype;
  event_name text := btrim(p_name);
  prefix text := upper(btrim(p_code_prefix));
  base_slug text;
  new_slug text;
  suffix integer := 1;
  shift integer;
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;
  select * into src from public.events where id = p_source_id;
  if not found then
    raise exception 'Event not found' using errcode = '22023';
  end if;
  if src.start_date is null then
    raise exception 'The source event has no dates' using errcode = '23514';
  end if;
  if event_name is null or char_length(event_name) not between 1 and 120
    or prefix is null or prefix !~ '^[A-Z0-9]{2,6}$'
    or p_start_date is null or not isfinite(p_start_date) then
    raise exception 'Invalid event settings' using errcode = '22023';
  end if;
  shift := p_start_date - src.start_date;

  base_slug := left(trim(both '-' from regexp_replace(lower(event_name), '[^a-z0-9]+', '-', 'g')), 70);
  if base_slug = '' then base_slug := 'event'; end if;
  new_slug := base_slug;
  while exists (select 1 from public.events where slug = new_slug) loop
    suffix := suffix + 1;
    new_slug := base_slug || '-' || suffix;
  end loop;

  insert into public.events (
    name, slug, code_prefix, timezone, total_days, min_days_for_certificate, status, settings,
    start_date, end_date, venue, created_by, cloned_from, identity_field, csv_mapping, certificates_enabled
  ) values (
    event_name, new_slug, prefix, src.timezone, src.total_days, src.min_days_for_certificate, 'draft', src.settings,
    p_start_date, src.end_date + shift, src.venue, actor_id, src.id, src.identity_field, src.csv_mapping,
    src.certificates_enabled
  ) returning * into created;

  -- Same local wall-clock times, shifted by whole days in the event's time zone.
  insert into public.event_days (event_id, day_no, opens_at, closes_at)
  select created.id, d.day_no,
    ((d.opens_at at time zone src.timezone) + make_interval(days => shift)) at time zone src.timezone,
    ((d.closes_at at time zone src.timezone) + make_interval(days => shift)) at time zone src.timezone
  from public.event_days d where d.event_id = src.id;

  insert into public.email_templates (event_id, kind, subject, body, updated_by)
  select created.id, t.kind, t.subject, t.body, actor_id from public.email_templates t where t.event_id = src.id;

  if coalesce(p_copy_staff, false) then
    insert into public.event_staff (event_id, profile_id)
    select created.id, s.profile_id from public.event_staff s
    join public.profiles pr on pr.id = s.profile_id and pr.active
    where s.event_id = src.id;
  end if;

  insert into public.audit_logs (actor, actor_role, action, entity, entity_id, after)
  values (actor_id, 'admin', 'event.clone', 'event', created.id::text,
    to_jsonb(created) || jsonb_build_object('cloned_from', src.id, 'copied_staff', coalesce(p_copy_staff, false)));
  return created.id;
end;
$$;

-- The event switcher also needs the time zone (grid and report times). Same rows as before.
drop function public.admin_events();
create function public.admin_events()
returns table (id uuid, name text, slug text, status text, start_date date, end_date date, timezone text)
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;

  return query
    select e.id, e.name, e.slug, e.status, e.start_date, e.end_date, e.timezone
    from public.events e where e.status <> 'archived'
    order by case e.status when 'open' then 1 when 'draft' then 2 else 3 end, e.name, e.id;
end;
$$;
revoke all on function public.admin_events() from public, anon, authenticated;
grant execute on function public.admin_events() to authenticated;

-- Users screen (plan §12.1 screen 11).
create function public.admin_staff()
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;
  return coalesce((select jsonb_agg(r order by r.active desc, r.role, lower(r.full_name)) from (
    select pr.id, pr.full_name, pr.role, pr.active, pr.created_at, u.email::text as email,
      u.last_sign_in_at, u.email_confirmed_at is not null as confirmed, pr.id = auth.uid() as is_me,
      coalesce((select jsonb_agg(e.name order by e.name) from public.event_staff s
        join public.events e on e.id = s.event_id and e.status in ('draft', 'open')
        where s.profile_id = pr.id), '[]') as events
    from public.profiles pr left join auth.users u on u.id = pr.id) r), '[]');
end;
$$;

-- Guard shared by deactivate and role change: never yourself, never the last active admin.
create function private.check_staff_change(p_profile_id uuid, p_removes_admin boolean)
returns public.profiles
language plpgsql security definer set search_path = ''
as $$
declare
  target public.profiles%rowtype;
begin
  if p_profile_id = auth.uid() then
    raise exception 'You cannot change your own account here' using errcode = '22023';
  end if;
  select * into target from public.profiles where id = p_profile_id for update;
  if not found then
    raise exception 'Staff member not found' using errcode = '22023';
  end if;
  if p_removes_admin and target.role = 'admin' and target.active and not exists (
    select 1 from public.profiles where role = 'admin' and active and id <> p_profile_id) then
    raise exception 'At least one active admin must remain' using errcode = '23514';
  end if;
  return target;
end;
$$;

create function public.admin_set_staff_active(p_profile_id uuid, p_active boolean, p_reason text default null)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  target public.profiles%rowtype;
  reason text := nullif(btrim(p_reason), '');
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;
  if p_active is null or (not p_active and reason is null) then
    raise exception 'A reason is required to deactivate' using errcode = '22023';
  end if;
  target := private.check_staff_change(p_profile_id, not p_active);
  if target.active = p_active then return false; end if;
  update public.profiles set active = p_active where id = p_profile_id;
  insert into public.audit_logs (actor, actor_role, action, entity, entity_id, before, after, reason)
  values (auth.uid(), 'admin', case when p_active then 'staff.reactivate' else 'staff.deactivate' end,
    'profile', p_profile_id::text, jsonb_build_object('active', target.active),
    jsonb_build_object('active', p_active), reason);
  return true;
end;
$$;

create function public.admin_set_staff_role(p_profile_id uuid, p_role public.app_role, p_reason text)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  target public.profiles%rowtype;
  reason text := nullif(btrim(p_reason), '');
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;
  if p_role is null or reason is null then
    raise exception 'A role and a reason are required' using errcode = '22023';
  end if;
  target := private.check_staff_change(p_profile_id, p_role <> 'admin');
  if target.role = p_role then return false; end if;
  update public.profiles set role = p_role where id = p_profile_id;
  insert into public.audit_logs (actor, actor_role, action, entity, entity_id, before, after, reason)
  values (auth.uid(), 'admin', 'staff.role_change', 'profile', p_profile_id::text,
    jsonb_build_object('role', target.role), jsonb_build_object('role', p_role), reason);
  return true;
end;
$$;

-- Invite a staff member without an event (admins, or volunteers assigned later). Same result
-- strings as admin_provision_event_volunteer so the admin-users function can share its flow.
create function public.admin_provision_staff(p_email text, p_full_name text, p_role public.app_role)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  account record;
  email_address text := lower(btrim(p_email));
  name_value text := btrim(p_full_name);
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;
  if email_address is null or char_length(email_address) > 254
    or email_address !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'
    or name_value is null or char_length(name_value) not between 1 and 120 or p_role is null then
    raise exception 'Valid name, email and role required' using errcode = '22023';
  end if;

  select u.id, u.email_confirmed_at, u.invited_at into account
    from auth.users u where lower(u.email) = email_address and u.deleted_at is null
    limit 1 for share;
  if not found then return 'missing'; end if;

  insert into public.profiles (id, full_name, role) values (account.id, name_value, p_role)
  on conflict (id) do nothing;
  if not found then return 'unavailable'; end if;

  insert into public.audit_logs (actor, actor_role, action, entity, entity_id, after)
  values (auth.uid(), 'admin', 'staff.provision', 'profile', account.id::text,
    jsonb_build_object('role', p_role, 'full_name', name_value));
  if account.email_confirmed_at is not null then return 'assigned'; end if;
  if account.invited_at > now() - interval '1 minute' then return 'recent'; end if;
  return 'pending';
end;
$$;

-- Audit log screen (plan §12.1 screen 12). Newest first, keyset pagination on id.
create function public.admin_audit_log(
  p_action text default null, p_actor uuid default null, p_entity text default null,
  p_before bigint default null, p_limit integer default 50
)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;
  perform private.check_page(0, p_limit);
  return jsonb_build_object(
    'rows', coalesce((select jsonb_agg(r order by r.id desc) from (
      select l.id, l.at, l.action, l.entity, l.entity_id, l.before, l.after, l.reason,
        l.actor, l.actor_role, pr.full_name as actor_name
      from public.audit_logs l left join public.profiles pr on pr.id = l.actor
      where (p_action is null or l.action = p_action)
        and (p_actor is null or l.actor = p_actor)
        and (p_entity is null or l.entity = p_entity)
        and (p_before is null or l.id < p_before)
      order by l.id desc limit p_limit) r), '[]'),
    'actions', coalesce((select jsonb_agg(distinct l.action) from public.audit_logs l), '[]'),
    'entities', coalesce((select jsonb_agg(distinct l.entity) from public.audit_logs l), '[]'),
    'actors', coalesce((select jsonb_agg(jsonb_build_object('id', pr.id, 'name', pr.full_name) order by pr.full_name)
      from public.profiles pr where exists (select 1 from public.audit_logs l where l.actor = pr.id)), '[]')
  );
end;
$$;

revoke all on function private.attendance_grid(uuid), private.check_page(integer, integer),
  private.check_staff_change(uuid, boolean) from public, anon, authenticated;
revoke all on function
  public.dashboard_summary(uuid), public.admin_attendance_grid(uuid, integer, integer),
  public.report_participants(uuid, integer, integer), public.report_attendance_long(uuid, integer, integer),
  public.report_email_log(uuid, integer, integer), public.admin_all_events(),
  public.admin_clone_event(uuid, text, text, date, boolean), public.admin_staff(),
  public.admin_set_staff_active(uuid, boolean, text), public.admin_set_staff_role(uuid, public.app_role, text),
  public.admin_provision_staff(text, text, public.app_role),
  public.admin_audit_log(text, uuid, text, bigint, integer)
from public, anon, authenticated;
grant execute on function
  public.dashboard_summary(uuid), public.admin_attendance_grid(uuid, integer, integer),
  public.report_participants(uuid, integer, integer), public.report_attendance_long(uuid, integer, integer),
  public.report_email_log(uuid, integer, integer), public.admin_all_events(),
  public.admin_clone_event(uuid, text, text, date, boolean), public.admin_staff(),
  public.admin_set_staff_active(uuid, boolean, text), public.admin_set_staff_role(uuid, public.app_role, text),
  public.admin_provision_staff(text, text, public.app_role),
  public.admin_audit_log(text, uuid, text, bigint, integer)
to authenticated;

commit;
