-- M5: attendance, scan RPC (plan §6.2, §8.3, verified order in §24; CR-01 §4.3 adds event_id and
-- wrong_event), scanner helpers, manual mark, void, and per-day force open/close.
begin;

create type public.attendance_method as enum ('qr', 'typed', 'manual');
create type public.scan_result as enum (
  'checked_in', 'already_checked_in', 'invalid_token', 'revoked_token', 'not_approved',
  'event_closed', 'outside_window', 'wrong_event'
);

create table public.attendance (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events on delete cascade,
  participant_id uuid not null references public.participants on delete cascade,
  day_no integer not null,
  checked_in_at timestamptz not null default now(),       -- server clock only
  method public.attendance_method not null,
  scanned_by uuid not null references public.profiles,
  note text,
  voided_at timestamptz,
  voided_by uuid references public.profiles,
  void_reason text,
  check (method <> 'manual' or nullif(btrim(note), '') is not null),
  check ((voided_at is null) = (voided_by is null) and (voided_at is null) = (void_reason is null))
);
-- THE rule that prevents duplicates, even under concurrent scans (plan §6.2).
create unique index one_attendance_per_day on public.attendance (participant_id, day_no) where voided_at is null;
create index attendance_event_day on public.attendance (event_id, day_no) where voided_at is null;

create table public.scan_events (
  id uuid primary key default gen_random_uuid(),
  client_scan_id uuid not null unique,                     -- idempotency key, claimed first
  event_id uuid references public.events on delete cascade,
  scanner_id uuid references public.profiles,
  participant_id uuid references public.participants on delete set null,
  result public.scan_result,                               -- null only between claim and completion
  day_no integer,
  method public.attendance_method,
  token_hash_prefix text,                                  -- first 8 hex chars only
  response jsonb,
  created_at timestamptz not null default now()
);
create index scan_events_scanner on public.scan_events (scanner_id, created_at desc);

alter table public.attendance enable row level security;
alter table public.scan_events enable row level security;
revoke all on public.attendance, public.scan_events from public, anon, authenticated;
grant select on public.attendance, public.scan_events to authenticated;
create policy "Verified admins can read attendance" on public.attendance for select to authenticated
  using ((select private.is_admin()));
create policy "Verified admins can read scan events" on public.scan_events for select to authenticated
  using ((select private.is_admin()));

insert into public.app_config (key, value) values ('client', '{"min_version": "0.0.0"}') on conflict do nothing;

-- Admin (global) or an active volunteer assigned to this event (CR-01 E2).
create function private.can_scan(p_event_id uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select private.is_admin() or exists (
    select 1 from public.profiles p join public.event_staff s on s.profile_id = p.id
    where p.id = (select auth.uid()) and p.active and s.event_id = p_event_id
  );
$$;

-- Plan §8.3 step 5, verified ordering: a live window always beats a stale force_open.
create function private.current_day(p_event_id uuid)
returns integer
language sql stable set search_path = ''
as $$
  select day_no from public.event_days
  where event_id = p_event_id and not force_closed
    and ((now() >= opens_at and now() < closes_at) or force_open)
  order by (now() >= opens_at and now() < closes_at) desc, day_no desc
  limit 1;
$$;

create function private.scan_participant(p_participant_id uuid)
returns jsonb
language sql stable set search_path = ''
as $$
  select jsonb_build_object(
    'id', p.id, 'code', p.participant_code, 'name', p.name, 'roll_no', p.roll_no, 'branch', p.branch,
    'sessions', coalesce((select jsonb_agg(s.name order by s.name) from public.participant_sessions ps
      join public.sessions s on s.id = ps.session_id where ps.participant_id = p.id), '[]'),
    -- Extra fields the admin marked "show on scan screen" (CR-01).
    'extra', coalesce((select jsonb_agg(jsonb_build_object('label', item ->> 'label', 'value', p.extra ->> (item ->> 'key')))
      from public.events e, jsonb_array_elements(coalesce(e.csv_mapping, '[]')) item
      where e.id = p.event_id and item ->> 'field' = 'extra' and (item ->> 'showOnScan')::boolean
        and nullif(p.extra ->> (item ->> 'key'), '') is not null), '[]'))
  from public.participants p where p.id = p_participant_id;
$$;

create function private.today_total(p_event_id uuid, p_day integer)
returns integer
language sql stable set search_path = ''
as $$
  select count(*)::integer from public.attendance where event_id = p_event_id and day_no = p_day and voided_at is null;
$$;

-- Plan §8.3. THE ORDER IS LOAD-BEARING (§24): authorise, claim the idempotency key, token
-- (found AND not revoked), event match, approval and event state, day, insert, record.
create function public.scan_check_in(
  p_token text, p_client_scan_id uuid, p_event_id uuid, p_method public.attendance_method default 'qr'
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  claimed uuid;
  previous public.scan_events%rowtype;
  normalised text := public.normalise_pass_token(p_token);
  token_row public.qr_tokens%rowtype;
  person public.participants%rowtype;
  event public.events%rowtype;
  day integer;
  next_open timestamptz;
  inserted public.attendance%rowtype;
  existing public.attendance%rowtype;
  outcome public.scan_result;
  answer jsonb;
begin
  -- 1. Authorise.
  if p_client_scan_id is null or p_event_id is null or p_method = 'manual' or not private.can_scan(p_event_id) then
    raise exception 'Not allowed to scan for this event' using errcode = '42501';
  end if;

  -- 2. Claim the idempotency key FIRST. A concurrent request with the same key blocks here until
  -- the owner commits, then replays the owner's answer.
  insert into public.scan_events (client_scan_id, event_id, scanner_id, method)
    values (p_client_scan_id, p_event_id, auth.uid(), p_method)
    on conflict (client_scan_id) do nothing
    returning id into claimed;
  if claimed is null then
    select * into previous from public.scan_events where client_scan_id = p_client_scan_id;
    if previous.scanner_id is distinct from auth.uid() or previous.event_id is distinct from p_event_id then
      raise exception 'Scan id belongs to another scan' using errcode = '42501';
    end if;
    return previous.response;
  end if;

  -- 3. Token: found AND not revoked. Dropping the revoked half fails silently (§24 V4).
  if char_length(normalised) = 26 then
    select * into token_row from public.qr_tokens where token_hash = extensions.digest(normalised, 'sha256');
  end if;
  if token_row.id is null then
    outcome := 'invalid_token';
    answer := jsonb_build_object('result', outcome, 'message', 'Not an HnCC pass, or the code is mistyped.');
  elsif token_row.revoked_at is not null then
    outcome := 'revoked_token';
    answer := jsonb_build_object('result', outcome, 'message', 'This QR was replaced by a newer email. Ask for the latest one.');
  else
    select * into person from public.participants where id = token_row.participant_id;
    -- CR-01 §4.3: a pass for another event. Name the event, never the person.
    if person.event_id <> p_event_id then
      outcome := 'wrong_event';
      answer := jsonb_build_object('result', outcome, 'message', 'This pass is for '
        || (select name from public.events where id = person.event_id) || '.');
    else
      select * into event from public.events where id = p_event_id;
      -- 4. Approved participant, open event.
      if person.status <> 'approved' then
        outcome := 'not_approved';
        answer := jsonb_build_object('result', outcome, 'message', 'Not approved. Send them to the admin desk.');
      elsif event.status <> 'open' or event.attendance_finalised_at is not null then
        outcome := 'event_closed';
        answer := jsonb_build_object('result', outcome, 'message', 'This event is not open for check-in.');
      else
        -- 5. Today's day, deterministically.
        day := private.current_day(p_event_id);
        if day is null then
          select min(opens_at) into next_open from public.event_days
            where event_id = p_event_id and opens_at > now() and not force_closed;
          outcome := 'outside_window';
          answer := jsonb_build_object('result', outcome, 'message', 'Check-in is closed right now.',
            'next_opens_at', next_open);
        else
          -- 6. The unique index decides: one row per participant per day.
          insert into public.attendance (event_id, participant_id, day_no, method, scanned_by)
            values (p_event_id, person.id, day, p_method, auth.uid())
            on conflict (participant_id, day_no) where voided_at is null do nothing
            returning * into inserted;
          if inserted.id is not null then
            outcome := 'checked_in';
            answer := jsonb_build_object('result', outcome, 'day_no', day,
              'participant', private.scan_participant(person.id),
              'attendance', jsonb_build_object('checked_in_at', inserted.checked_in_at,
                'by', (select full_name from public.profiles where id = inserted.scanned_by)),
              'today_total', private.today_total(p_event_id, day));
          else
            select * into existing from public.attendance
              where participant_id = person.id and day_no = day and voided_at is null;
            outcome := 'already_checked_in';
            answer := jsonb_build_object('result', outcome, 'day_no', day,
              'participant', jsonb_build_object('code', person.participant_code, 'name', person.name),
              'attendance', jsonb_build_object('checked_in_at', existing.checked_in_at,
                'by', (select full_name from public.profiles where id = existing.scanned_by)),
              'today_total', private.today_total(p_event_id, day));
          end if;
        end if;
      end if;
    end if;
  end if;

  -- 7. Complete the claimed row; a retry with the same key replays exactly this.
  update public.scan_events set result = outcome, day_no = day, participant_id = token_row.participant_id,
    token_hash_prefix = case when token_row.id is null then null else left(encode(token_row.token_hash, 'hex'), 8) end,
    response = answer
  where id = claimed;
  return answer;
end;
$$;

-- Events the caller can scan for (CR-01: volunteer picker), with the minimum client version.
create function public.my_events()
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'Sign in required' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'min_client_version', (select value ->> 'min_version' from public.app_config where key = 'client'),
    'events', coalesce((select jsonb_agg(jsonb_build_object('id', e.id, 'name', e.name, 'slug', e.slug,
        'status', e.status, 'live_day', private.current_day(e.id)) order by e.start_date nulls last, e.name)
      from public.events e where e.status = 'open' and private.can_scan(e.id)), '[]'));
end;
$$;

create function public.current_day_info(p_event_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  day integer;
begin
  if not private.can_scan(p_event_id) then
    raise exception 'Not allowed to scan for this event' using errcode = '42501';
  end if;
  day := private.current_day(p_event_id);
  return (select jsonb_build_object(
    'event', jsonb_build_object('id', e.id, 'name', e.name, 'status', e.status, 'timezone', e.timezone),
    'day_no', day,
    'window', (select jsonb_build_object('opens_at', d.opens_at, 'closes_at', d.closes_at, 'force_open', d.force_open)
      from public.event_days d where d.event_id = e.id and d.day_no = day),
    'next_opens_at', (select min(opens_at) from public.event_days where event_id = e.id and opens_at > now() and not force_closed),
    'today_total', case when day is null then null else private.today_total(e.id, day) end,
    'force_open_days', coalesce((select jsonb_agg(day_no order by day_no) from public.event_days
      where event_id = e.id and force_open), '[]'))
    from public.events e where e.id = p_event_id);
end;
$$;

create function public.my_recent_scans(p_event_id uuid, p_limit integer default 20)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not private.can_scan(p_event_id) then
    raise exception 'Not allowed to scan for this event' using errcode = '42501';
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object('at', s.created_at, 'result', s.result, 'day_no', s.day_no,
      'code', s.response #>> '{participant,code}', 'name', s.response #>> '{participant,name}') order by s.created_at desc)
    from (select * from public.scan_events where scanner_id = auth.uid() and event_id = p_event_id and result is not null
      order by created_at desc limit least(greatest(p_limit, 1), 50)) s), '[]');
end;
$$;

-- Admin desk: manual mark for someone whose pass will not scan. A note is required (plan §8.4/M5).
create function public.admin_manual_mark(p_participant_id uuid, p_day_no integer, p_note text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  person public.participants%rowtype;
  event public.events%rowtype;
  inserted public.attendance%rowtype;
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;
  if nullif(btrim(p_note), '') is null or char_length(p_note) > 500 then
    raise exception 'A note is required' using errcode = '22023';
  end if;
  select * into person from public.participants where id = p_participant_id for update;
  select * into event from public.events where id = person.event_id;
  if not found or event.status not in ('open', 'closed') or event.attendance_finalised_at is not null then
    raise exception 'Attendance for this event cannot be changed' using errcode = 'PT409';
  end if;
  if person.status <> 'approved' then
    raise exception 'Only approved participants can be marked present' using errcode = 'PT409';
  end if;
  if not exists (select 1 from public.event_days where event_id = event.id and day_no = p_day_no and opens_at <= now()) then
    raise exception 'That day has not started' using errcode = '22023';
  end if;
  insert into public.attendance (event_id, participant_id, day_no, method, scanned_by, note)
    values (event.id, person.id, p_day_no, 'manual', auth.uid(), btrim(p_note))
    on conflict (participant_id, day_no) where voided_at is null do nothing
    returning * into inserted;
  if inserted.id is null then
    return jsonb_build_object('result', 'already_checked_in');
  end if;
  insert into public.audit_logs (actor, actor_role, action, entity, entity_id, after, reason)
    values (auth.uid(), 'admin', 'attendance.manual_mark', 'attendance', inserted.id::text,
      jsonb_build_object('participant_id', person.id, 'day_no', p_day_no), btrim(p_note));
  return jsonb_build_object('result', 'checked_in', 'id', inserted.id);
end;
$$;

create function public.admin_void_attendance(p_attendance_id uuid, p_reason text)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  target public.attendance%rowtype;
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;
  if nullif(btrim(p_reason), '') is null or char_length(p_reason) > 500 then
    raise exception 'A reason is required' using errcode = '22023';
  end if;
  select * into target from public.attendance where id = p_attendance_id for update;
  if not found or target.voided_at is not null then
    raise exception 'Attendance not found' using errcode = 'PT409';
  end if;
  if (select attendance_finalised_at from public.events where id = target.event_id) is not null
    or (select status from public.events where id = target.event_id) not in ('open', 'closed') then
    raise exception 'Attendance for this event cannot be changed' using errcode = 'PT409';
  end if;
  update public.attendance set voided_at = now(), voided_by = auth.uid(), void_reason = btrim(p_reason)
    where id = p_attendance_id;
  insert into public.audit_logs (actor, actor_role, action, entity, entity_id, before, after, reason)
    values (auth.uid(), 'admin', 'attendance.void', 'attendance', target.id::text,
      jsonb_build_object('participant_id', target.participant_id, 'day_no', target.day_no, 'method', target.method,
        'checked_in_at', target.checked_in_at), jsonb_build_object('voided', true), btrim(p_reason));
  return true;
end;
$$;

-- Per-participant attendance for the profile: one entry per event day.
create function public.admin_participant_attendance(p_participant_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
      'day_no', d.day_no, 'opens_at', d.opens_at, 'closes_at', d.closes_at, 'started', d.opens_at <= now(),
      'records', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'checked_in_at', a.checked_in_at,
          'method', a.method, 'by', sp.full_name, 'note', a.note, 'voided_at', a.voided_at,
          'void_reason', a.void_reason, 'voided_by', vp.full_name) order by a.checked_in_at)
        from public.attendance a join public.profiles sp on sp.id = a.scanned_by
        left join public.profiles vp on vp.id = a.voided_by
        where a.participant_id = p.id and a.day_no = d.day_no), '[]')) order by d.day_no)
    from public.participants p join public.event_days d on d.event_id = p.event_id
    where p.id = p_participant_id), '[]');
end;
$$;

-- Plan §8.3 step 5: force open/close one day. The UI shows a standing banner while any force_open is set.
create function public.admin_set_day_override(p_event_id uuid, p_day_no integer, p_override text)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  previous public.event_days%rowtype;
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;
  if p_override not in ('none', 'force_open', 'force_closed') then
    raise exception 'Invalid override' using errcode = '22023';
  end if;
  if (select status from public.events where id = p_event_id) is distinct from 'open' then
    raise exception 'Only an open event can be forced open or closed' using errcode = 'PT409';
  end if;
  select * into previous from public.event_days where event_id = p_event_id and day_no = p_day_no for update;
  if not found then
    raise exception 'No such day' using errcode = '22023';
  end if;
  update public.event_days set force_open = p_override = 'force_open', force_closed = p_override = 'force_closed'
    where event_id = p_event_id and day_no = p_day_no;
  insert into public.audit_logs (actor, actor_role, action, entity, entity_id, before, after)
    values (auth.uid(), 'admin', 'event.day_override', 'event_day', p_event_id || ':' || p_day_no,
      jsonb_build_object('force_open', previous.force_open, 'force_closed', previous.force_closed),
      jsonb_build_object('override', p_override));
  return true;
end;
$$;

-- Days with their windows and overrides, for the admin force open/close controls.
create function public.admin_day_overrides(p_event_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;
  return jsonb_build_object('live_day', private.current_day(p_event_id),
    'timezone', (select timezone from public.events where id = p_event_id),
    'days', coalesce((select jsonb_agg(jsonb_build_object('day_no', d.day_no, 'opens_at', d.opens_at, 'closes_at', d.closes_at,
      'force_open', d.force_open, 'force_closed', d.force_closed,
      'in_window', now() >= d.opens_at and now() < d.closes_at) order by d.day_no)
    from public.event_days d where d.event_id = p_event_id), '[]'));
end;
$$;

revoke all on function private.can_scan(uuid), private.current_day(uuid), private.scan_participant(uuid),
  private.today_total(uuid, integer) from public, anon, authenticated;
revoke all on function
  public.scan_check_in(text, uuid, uuid, public.attendance_method), public.my_events(),
  public.current_day_info(uuid), public.my_recent_scans(uuid, integer),
  public.admin_manual_mark(uuid, integer, text), public.admin_void_attendance(uuid, text),
  public.admin_participant_attendance(uuid), public.admin_set_day_override(uuid, integer, text),
  public.admin_day_overrides(uuid)
from public, anon, authenticated;
grant execute on function
  public.scan_check_in(text, uuid, uuid, public.attendance_method), public.my_events(),
  public.current_day_info(uuid), public.my_recent_scans(uuid, integer),
  public.admin_manual_mark(uuid, integer, text), public.admin_void_attendance(uuid, text),
  public.admin_participant_attendance(uuid), public.admin_set_day_override(uuid, integer, text),
  public.admin_day_overrides(uuid)
to authenticated;

commit;
