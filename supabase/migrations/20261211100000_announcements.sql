-- Announcements: an email the admin writes to approved participants, filtered by session and by
-- attendance, with optional attendance tokens. Uses the same queue and worker as QR passes
-- (email_jobs.kind = 'other', ref_id = the announcement).

create table public.announcements (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events on delete cascade,
  subject text not null check (char_length(subject) between 1 and 200),
  body text not null check (char_length(body) between 1 and 10000),
  audience jsonb not null,
  recipients integer not null,
  created_by uuid references public.profiles on delete set null,
  created_at timestamptz not null default now()
);
create index announcements_event on public.announcements (event_id, created_at desc);
alter table public.announcements enable row level security;

-- Per participant: days attended (not voided) and days opened so far.
create function private.attendance_summary(p_participant_id uuid)
returns jsonb
language sql stable set search_path = ''
as $$
  select jsonb_build_object(
    'days_attended', (select count(distinct a.day_no) from public.attendance a
      where a.participant_id = p.id and a.voided_at is null),
    'days_so_far', (select count(*) from public.event_days d where d.event_id = p.event_id and d.opens_at <= now()),
    'total_days', e.total_days,
    'certificate_days', e.min_days_for_certificate,
    'days', coalesce((select jsonb_agg(jsonb_build_object('day_no', d.day_no,
        'present', exists (select 1 from public.attendance a where a.participant_id = p.id
          and a.day_no = d.day_no and a.voided_at is null)) order by d.day_no)
      from public.event_days d where d.event_id = p.event_id and d.opens_at <= now()), '[]'))
  from public.participants p join public.events e on e.id = p.event_id
  where p.id = p_participant_id;
$$;

-- Who an announcement would reach. audience:
--   { "sessions": [uuid, …] (empty or missing = everyone),
--     "attendance": "any" | "present_on" | "absent_on" | "at_least" | "fewer_than",
--     "day": n (present_on, absent_on), "days": n (at_least, fewer_than) }
-- Only approved participants. Those who cannot be emailed are returned with a reason.
create function private.announcement_scope(p_event_id uuid, p_audience jsonb)
returns table (participant_id uuid, participant_code text, name text, email text, reason text)
language plpgsql stable set search_path = ''
as $$
declare
  sessions uuid[] := coalesce((select array_agg(value::uuid) from jsonb_array_elements_text(p_audience -> 'sessions')), '{}');
  rule text := coalesce(p_audience ->> 'attendance', 'any');
  target_day integer := (p_audience ->> 'day')::integer;
  days integer := (p_audience ->> 'days')::integer;
begin
  if rule not in ('any', 'present_on', 'absent_on', 'at_least', 'fewer_than')
    or (rule in ('present_on', 'absent_on') and target_day is null)
    or (rule in ('at_least', 'fewer_than') and (days is null or days < 0)) then
    raise exception 'Invalid audience' using errcode = '22023';
  end if;
  return query
    with attended as (
      select a.participant_id, count(distinct a.day_no) as total,
        bool_or(a.day_no = target_day) as on_day
      from public.attendance a where a.event_id = p_event_id and a.voided_at is null
      group by a.participant_id
    )
    select p.id, p.participant_code, p.name, p.email::text,
      case when p.email_complained then 'complained' when p.email_bad then 'email_bad' end
    from public.participants p left join attended t on t.participant_id = p.id
    where p.event_id = p_event_id and p.status = 'approved'
      and (cardinality(sessions) = 0 or exists (select 1 from public.participant_sessions ps
        where ps.participant_id = p.id and ps.session_id = any(sessions)))
      and case rule
        when 'present_on' then coalesce(t.on_day, false)
        when 'absent_on' then not coalesce(t.on_day, false)
        when 'at_least' then coalesce(t.total, 0) >= days
        when 'fewer_than' then coalesce(t.total, 0) < days
        else true end
    order by p.participant_code;
end;
$$;

create function public.admin_announcement_preview(p_event_id uuid, p_audience jsonb)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;
  return (
    select jsonb_build_object(
      'count', count(*) filter (where reason is null),
      'sample', (array_agg(participant_id order by participant_code) filter (where reason is null))[1],
      'skipped', coalesce(jsonb_agg(jsonb_build_object('id', participant_id, 'participant_code', participant_code,
        'name', name, 'reason', reason) order by participant_code) filter (where reason is not null), '[]'))
    from private.announcement_scope(p_event_id, p_audience)
  );
end;
$$;

-- Data for the preview pane: one real participant rendered with the same tokens the worker uses.
create function public.admin_announcement_sample(p_participant_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;
  return (
    select jsonb_build_object('name', coalesce(p.name, ''), 'participant_code', p.participant_code,
      'sessions', coalesce((select jsonb_agg(s.name order by s.name) from public.participant_sessions ps
        join public.sessions s on s.id = ps.session_id where ps.participant_id = p.id), '[]'),
      'attendance', private.attendance_summary(p.id),
      'event', jsonb_build_object('name', e.name, 'venue', e.venue, 'start_date', e.start_date, 'end_date', e.end_date))
    from public.participants p join public.events e on e.id = p.event_id where p.id = p_participant_id
  );
end;
$$;

-- Queue the announcement. Allowed while the event is open or closed (for example after the event).
-- The server recomputes the recipients and refuses if the count differs from what the admin confirmed.
create function public.admin_send_announcement(
  p_event_id uuid, p_subject text, p_body text, p_audience jsonb, p_confirm_count integer
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  event public.events%rowtype;
  subject text := btrim(p_subject);
  body text := btrim(p_body);
  created uuid;
  queued integer;
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;
  if subject is null or char_length(subject) not between 1 and 200 or subject ~ '[\r\n]'
    or body is null or char_length(body) not between 1 and 10000 or p_confirm_count < 1 then
    raise exception 'Subject and message are required' using errcode = '22023';
  end if;
  select * into event from public.events where id = p_event_id for update;
  if not found or event.status not in ('open', 'closed') then
    raise exception 'Announcements can be sent while the event is open or closed' using errcode = 'PT409';
  end if;

  drop table if exists pg_temp.announcement_recipients;
  create temporary table announcement_recipients on commit drop as
    select s.participant_id, s.email from private.announcement_scope(p_event_id, p_audience) s where s.reason is null;
  select count(*) into queued from announcement_recipients;
  if queued <> p_confirm_count then
    raise exception 'The recipients changed. Review the count again.' using errcode = 'PT409';
  end if;

  insert into public.announcements (event_id, subject, body, audience, recipients, created_by)
    values (p_event_id, subject, body, p_audience, queued, auth.uid()) returning id into created;
  insert into public.email_jobs (event_id, participant_id, kind, ref_id, to_email, idempotency_key, requested_by)
    select p_event_id, r.participant_id, 'other', created, r.email, 'announcement:' || created || ':' || r.participant_id, auth.uid()
    from announcement_recipients r;
  insert into public.audit_logs (actor, actor_role, action, entity, entity_id, after)
    values (auth.uid(), 'admin', 'email.announcement', 'event', p_event_id::text, jsonb_build_object(
      'announcement_id', created, 'subject', subject, 'audience', p_audience, 'queued', queued));
  return jsonb_build_object('id', created, 'queued', queued);
end;
$$;

-- What the compose screen needs: event days, sessions, and sent announcements with delivery progress.
create function public.admin_announcements(p_event_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;
  return (select jsonb_build_object(
    'status', e.status, 'total_days', e.total_days, 'certificate_days', e.min_days_for_certificate,
    'days_so_far', (select count(*) from public.event_days d where d.event_id = e.id and d.opens_at <= now()),
    'sessions', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name) order by s.name)
      from public.sessions s where s.event_id = e.id), '[]'),
    'items', coalesce((
    select jsonb_agg(jsonb_build_object('id', a.id, 'subject', a.subject, 'created_at', a.created_at,
      'by', pr.full_name, 'recipients', a.recipients, 'audience', a.audience,
      'states', (select coalesce(jsonb_object_agg(state, total), '{}') from (
        select j.state, count(*) as total from public.email_jobs j
        where j.kind = 'other' and j.ref_id = a.id group by 1) as states)) order by a.created_at desc)
    from public.announcements a left join public.profiles pr on pr.id = a.created_by
    where a.event_id = p_event_id
  ), '[]'))
  from public.events e where e.id = p_event_id);
end;
$$;

-- Worker claim: as before, plus the announcement text and attendance for kind 'other'.
create or replace function public.email_claim_jobs(p_limit integer default 10)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  job record;
  issued_id uuid;
  issued_token text;
  result jsonb := '[]';
begin
  update public.email_jobs j set state = 'cancelled', last_error = 'Participant can no longer receive email'
  from public.participants p
  where p.id = j.participant_id and j.state = 'queued'
    and (p.status not in ('approved') or p.email_bad or p.email_complained);

  for job in
    select j.* from public.email_jobs j
    where (j.state = 'queued' and j.next_attempt_at <= now())
       or (j.state = 'sending' and j.claimed_at < now() - interval '10 minutes')
    order by j.next_attempt_at
    limit least(greatest(p_limit, 1), 50)
    for update skip locked
  loop
    issued_id := null;
    issued_token := null;
    if job.kind = 'qr_pass' then
      select token_id, token into issued_id, issued_token from private.issue_token(job.participant_id);
    end if;
    update public.email_jobs set state = 'sending', claimed_at = now(), attempts = attempts + 1,
      ref_id = coalesce(issued_id, ref_id)
    where id = job.id;
    result := result || jsonb_build_array((
      select jsonb_build_object(
        'job_id', job.id, 'kind', job.kind, 'to', job.to_email, 'attempt', job.attempts + 1,
        'token', issued_token,
        'participant', jsonb_build_object('name', p.name, 'participant_code', p.participant_code, 'extra', p.extra,
          'sessions', coalesce((select jsonb_agg(s.name order by s.name) from public.participant_sessions ps
            join public.sessions s on s.id = ps.session_id where ps.participant_id = p.id), '[]')),
        'event', jsonb_build_object('name', e.name, 'venue', e.venue, 'start_date', e.start_date, 'end_date', e.end_date,
          'timezone', e.timezone, 'reply_to', e.settings ->> 'reply_to', 'sender_name', e.settings ->> 'sender_name',
          'daily_time', (select case when count(distinct (to_char(d.opens_at at time zone e.timezone, 'HH24:MI'),
              to_char(d.closes_at at time zone e.timezone, 'HH24:MI'))) = 1
            then min(to_char(d.opens_at at time zone e.timezone, 'HH24:MI') || '–' || to_char(d.closes_at at time zone e.timezone, 'HH24:MI'))
            end from public.event_days d where d.event_id = e.id)),
        'template', case when job.kind = 'other'
          then (select jsonb_build_object('subject', a.subject, 'body', a.body) from public.announcements a where a.id = job.ref_id)
          else (select jsonb_build_object('subject', t.subject, 'body', t.body)
            from public.email_templates t where t.event_id = e.id and t.kind = job.kind) end,
        'attendance', case when job.kind = 'other' then private.attendance_summary(p.id) end)
      from public.participants p join public.events e on e.id = p.event_id where p.id = job.participant_id));
  end loop;
  return result;
end;
$$;

revoke all on function private.attendance_summary(uuid), private.announcement_scope(uuid, jsonb)
  from public, anon, authenticated;
revoke all on function public.admin_announcement_preview(uuid, jsonb), public.admin_announcement_sample(uuid),
  public.admin_send_announcement(uuid, text, text, jsonb, integer), public.admin_announcements(uuid)
  from public, anon, authenticated;
grant execute on function public.admin_announcement_preview(uuid, jsonb), public.admin_announcement_sample(uuid),
  public.admin_send_announcement(uuid, text, text, jsonb, integer), public.admin_announcements(uuid)
  to authenticated;

-- Certificates tab (Phase 2 entry point): provisional eligibility until attendance is finalised (plan §14.1).
create function public.admin_certificate_overview(p_event_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;
  return (
    with days as (
      select count(*) filter (where d.opens_at <= now()) as so_far, count(*) as total
      from public.event_days d where d.event_id = p_event_id
    ), people as (
      select p.id, (select count(distinct a.day_no) from public.attendance a
        where a.participant_id = p.id and a.voided_at is null) as attended
      from public.participants p where p.event_id = p_event_id and p.status = 'approved'
    )
    select jsonb_build_object(
      'enabled', e.certificates_enabled, 'certificate_days', e.min_days_for_certificate,
      'total_days', e.total_days, 'days_so_far', d.so_far, 'approved', (select count(*) from people),
      'eligible', (select count(*) from people where attended >= e.min_days_for_certificate),
      'can_still', (select count(*) from people where attended < e.min_days_for_certificate
        and attended + (d.total - d.so_far) >= e.min_days_for_certificate),
      'cannot', (select count(*) from people where attended + (d.total - d.so_far) < e.min_days_for_certificate))
    from public.events e cross join days d where e.id = p_event_id
  );
end;
$$;
revoke all on function public.admin_certificate_overview(uuid) from public, anon, authenticated;
grant execute on function public.admin_certificate_overview(uuid) to authenticated;
