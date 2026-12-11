-- Phase 2 certificates (plan §14). The club's template is stored privately; the admin places the
-- details on it; attendance is finalised; certificates are rendered in the admin's browser with
-- pdf-lib (no Edge CPU limit), uploaded to the private bucket, then issued by email through the
-- existing queue. Anyone can check a reference number at /verify.

-- Private bucket for templates and generated PDFs. Admin-only access through Storage RLS.
do $storage$
begin
  if exists (select 1 from pg_namespace where nspname = 'storage') then
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values ('certificates', 'certificates', false, 2097152, array['application/pdf', 'image/png', 'image/jpeg'])
    on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;
    execute $policy$
      create policy "Verified admins manage certificate files" on storage.objects for all to authenticated
      using (bucket_id = 'certificates' and (select private.is_admin()))
      with check (bucket_id = 'certificates' and (select private.is_admin()))
    $policy$;
  end if;
end;
$storage$;

-- events.attendance_finalised_at exists since M1 (scanning and reopening already honour it).
alter table public.events
  add column attendance_finalised_by uuid references public.profiles on delete set null;

create table public.certificate_templates (
  event_id uuid primary key references public.events on delete cascade,
  file_path text not null,
  mime text not null check (mime in ('application/pdf', 'image/png', 'image/jpeg')),
  size_bytes integer not null check (size_bytes between 1 and 1048576),
  file_name text,
  layout jsonb not null,
  updated_by uuid references public.profiles on delete set null,
  updated_at timestamptz not null default now()
);

create table public.certificates (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events on delete cascade,
  participant_id uuid not null references public.participants on delete cascade,
  ref_no text not null unique,
  status text not null default 'queued'
    check (status in ('queued', 'generating', 'generated', 'failed', 'issued', 'revoked', 'superseded')),
  name_on_certificate text not null,
  session text,
  days_attended integer not null,
  issue_date date not null,
  file_path text,
  size_bytes integer,
  last_error text,
  claimed_at timestamptz,
  generated_at timestamptz,
  issued_at timestamptz,
  revoked_at timestamptz,
  revoke_reason text,
  created_by uuid references public.profiles on delete set null,
  created_at timestamptz not null default clock_timestamp()
);
-- One live certificate per participant; revoked and superseded ones stay for verification.
create unique index certificates_one_live on public.certificates (participant_id)
  where status not in ('revoked', 'superseded');
create index certificates_event on public.certificates (event_id, status);

alter table public.certificate_templates enable row level security;
alter table public.certificates enable row level security;

-- Finalised attendance is locked (plan §14.1): no new check-ins, edits or voids until reopened.
create function private.attendance_lock()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if exists (select 1 from public.events e where e.id = new.event_id and e.attendance_finalised_at is not null) then
    raise exception 'Attendance for this event is finalised' using errcode = 'PT409';
  end if;
  return new;
end;
$$;
create trigger attendance_lock before insert or update on public.attendance
  for each row execute function private.attendance_lock();

-- Placeholder tokens (plan §14.3.3, D6). Modifiers after a pipe: upper, lower, title, or a date format.
create function private.certificate_tokens()
returns text[]
language sql immutable set search_path = ''
as $$
  select array['name', 'participant_code', 'roll_no', 'branch', 'session', 'sessions', 'days_attended',
    'attendance_percent', 'event_name', 'start_date', 'end_date', 'date_range', 'total_days', 'venue',
    'club_name', 'institute', 'ref_no', 'issue_date', 'qr'];
$$;

-- Every element must have a box inside the page and only known tokens.
create function private.check_certificate_layout(p_layout jsonb)
returns void
language plpgsql immutable set search_path = ''
as $$
declare
  element jsonb;
  token text;
begin
  if jsonb_typeof(p_layout -> 'elements') <> 'array' or jsonb_array_length(p_layout -> 'elements') > 40 then
    raise exception 'Invalid layout' using errcode = '22023';
  end if;
  for element in select * from jsonb_array_elements(p_layout -> 'elements') loop
    if jsonb_typeof(element -> 'box') <> 'array' or jsonb_array_length(element -> 'box') <> 4
      or (element ->> 'token') is null or char_length(element ->> 'token') > 500
      or exists (select 1 from jsonb_array_elements_text(element -> 'box') v where v::numeric < 0 or v::numeric > 1) then
      raise exception 'Invalid layout element' using errcode = '22023';
    end if;
    for token in select btrim(split_part(m[1], '|', 1)) from regexp_matches(element ->> 'token', '\{\{([^}]*)\}\}', 'g') m loop
      if not token = any(private.certificate_tokens()) then
        raise exception 'Unknown placeholder {{%}}', token using errcode = '22023', detail = token;
      end if;
    end loop;
  end loop;
end;
$$;

-- What a certificate says about a person, from the certificate row (a snapshot) and the event.
create function private.certificate_data(p_certificate_id uuid)
returns jsonb
language sql stable set search_path = ''
as $$
  select jsonb_build_object(
    'id', c.id, 'ref_no', c.ref_no, 'name', c.name_on_certificate, 'participant_code', p.participant_code,
    'roll_no', coalesce(p.roll_no, ''), 'branch', coalesce(p.branch, ''), 'session', coalesce(c.session, ''),
    'sessions', coalesce((select string_agg(s.name, ', ' order by s.name) from public.participant_sessions ps
      join public.sessions s on s.id = ps.session_id where ps.participant_id = p.id), ''),
    'days_attended', c.days_attended, 'total_days', e.total_days,
    'event_name', e.name, 'start_date', e.start_date, 'end_date', e.end_date, 'venue', coalesce(e.venue, ''),
    'issue_date', c.issue_date)
  from public.certificates c join public.participants p on p.id = c.participant_id
    join public.events e on e.id = c.event_id
  where c.id = p_certificate_id;
$$;

-- Approved participants with their days attended (not voided).
create function private.certificate_people(p_event_id uuid)
returns table (participant_id uuid, attended integer, eligible boolean)
language sql stable set search_path = ''
as $$
  select p.id, (select count(distinct a.day_no) from public.attendance a
      where a.participant_id = p.id and a.voided_at is null)::integer,
    (select count(distinct a.day_no) from public.attendance a
      where a.participant_id = p.id and a.voided_at is null) >= e.min_days_for_certificate
  from public.participants p join public.events e on e.id = p.event_id
  where p.event_id = p_event_id and p.status = 'approved';
$$;

create function private.new_certificate_ref(p_code text)
returns text
language sql volatile set search_path = ''
as $$
  select 'HNCC-' || upper(regexp_replace(coalesce(p_code, 'EV'), '[^A-Za-z0-9]', '', 'g')) || '-'
    || string_agg(substr('0123456789ABCDEFGHJKMNPQRSTVWXYZ', (get_byte(b, i) % 32) + 1, 1)
      || case when i = 3 then '-' else '' end, '' order by i)
  from (select extensions.gen_random_bytes(8) as b) r, generate_series(0, 7) i;
$$;

-- Everything the Certificates screen shows.
create or replace function public.admin_certificate_overview(p_event_id uuid)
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
    ), people as (select * from private.certificate_people(p_event_id))
    select jsonb_build_object(
      'enabled', e.certificates_enabled, 'certificate_days', e.min_days_for_certificate,
      'total_days', e.total_days, 'days_so_far', d.so_far, 'approved', (select count(*) from people),
      'event_status', e.status, 'finalised_at', e.attendance_finalised_at,
      'eligible', (select count(*) from people where eligible),
      'can_still', (select count(*) from people where not eligible
        and attended + (d.total - d.so_far) >= e.min_days_for_certificate),
      'cannot', (select count(*) from people where attended + (d.total - d.so_far) < e.min_days_for_certificate),
      'ready', (select count(*) from people pe where pe.eligible and not exists (select 1 from public.certificates c
        where c.participant_id = pe.participant_id and c.status not in ('revoked', 'superseded'))),
      'statuses', (select coalesce(jsonb_object_agg(status, total), '{}') from (
        select c.status, count(*) as total from public.certificates c where c.event_id = e.id group by 1) s),
      'generated_bytes', (select coalesce(sum(size_bytes), 0) from public.certificates c
        where c.event_id = e.id and c.status in ('generated', 'issued')),
      'emails', (select coalesce(jsonb_object_agg(state, total), '{}') from (
        select j.state, count(*) as total from public.email_jobs j
        where j.event_id = e.id and j.kind = 'certificate' group by 1) s),
      'template', (select jsonb_build_object('file_path', t.file_path, 'mime', t.mime, 'size_bytes', t.size_bytes,
          'file_name', t.file_name, 'layout', t.layout, 'updated_at', t.updated_at)
        from public.certificate_templates t where t.event_id = e.id))
    from public.events e cross join days d where e.id = p_event_id
  );
end;
$$;

-- Per-participant list for review, with the live certificate and its latest email.
create function public.admin_certificate_list(p_event_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'participant_id', p.id, 'participant_code', p.participant_code, 'name', coalesce(p.certificate_name, p.name),
      'attended', pe.attended, 'eligible', pe.eligible,
      'certificate', (select jsonb_build_object('id', c.id, 'ref_no', c.ref_no, 'status', c.status,
          'file_path', c.file_path, 'size_bytes', c.size_bytes, 'last_error', c.last_error, 'issued_at', c.issued_at,
          'email', (select j.state from public.email_jobs j where j.kind = 'certificate' and j.ref_id = c.id
            order by j.created_at desc limit 1))
        from public.certificates c where c.participant_id = p.id and c.status not in ('revoked', 'superseded')))
      order by pe.eligible desc, p.participant_code)
    from private.certificate_people(p_event_id) pe join public.participants p on p.id = pe.participant_id
  ), '[]');
end;
$$;

create function public.admin_save_certificate_template(
  p_event_id uuid, p_file_path text, p_mime text, p_size integer, p_file_name text
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  previous public.certificate_templates%rowtype;
  default_layout jsonb := jsonb_build_object('mode', 'A', 'elements', jsonb_build_array(
    jsonb_build_object('id', 'name', 'token', '{{name}}', 'box', jsonb_build_array(0.15, 0.40, 0.70, 0.11),
      'font', 'great-vibes', 'max_size', 54, 'min_size', 24, 'align', 'center', 'color', '#111111'),
    jsonb_build_object('id', 'citation', 'token', 'for attending the {{session}} track at {{event_name}}, {{date_range}}',
      'box', jsonb_build_array(0.12, 0.53, 0.76, 0.10), 'font', 'overpass', 'max_size', 16, 'min_size', 10,
      'align', 'center', 'wrap', true, 'color', '#222222'),
    jsonb_build_object('id', 'issue_date', 'token', '{{issue_date|DD MMM YYYY}}', 'box', jsonb_build_array(0.10, 0.80, 0.25, 0.04),
      'font', 'overpass', 'max_size', 12, 'min_size', 8, 'align', 'left', 'color', '#222222'),
    jsonb_build_object('id', 'ref_no', 'token', '{{ref_no}}', 'box', jsonb_build_array(0.50, 0.93, 0.40, 0.03),
      'font', 'courier', 'max_size', 9, 'min_size', 7, 'align', 'right', 'color', '#555555'),
    jsonb_build_object('id', 'qr', 'token', '{{qr}}', 'box', jsonb_build_array(0.82, 0.72, 0.10, 0.15))));
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;
  if p_file_path is null or p_file_path !~ ('^templates/' || p_event_id || '/[A-Za-z0-9-]+\.(pdf|png|jpg)$')
    or p_mime not in ('application/pdf', 'image/png', 'image/jpeg') or p_size not between 1 and 1048576 then
    raise exception 'Template must be one PDF, PNG or JPG up to 1 MB' using errcode = '22023';
  end if;
  select * into previous from public.certificate_templates where event_id = p_event_id;
  insert into public.certificate_templates (event_id, file_path, mime, size_bytes, file_name, layout, updated_by)
  values (p_event_id, p_file_path, p_mime, p_size, left(p_file_name, 200), coalesce(previous.layout, default_layout), auth.uid())
  on conflict (event_id) do update set file_path = excluded.file_path, mime = excluded.mime,
    size_bytes = excluded.size_bytes, file_name = excluded.file_name, updated_by = auth.uid(), updated_at = now();
  insert into public.audit_logs (actor, actor_role, action, entity, entity_id, before, after)
  values (auth.uid(), 'admin', 'certificate.template', 'event', p_event_id::text,
    case when previous.event_id is not null then jsonb_build_object('file_path', previous.file_path) end,
    jsonb_build_object('file_path', p_file_path, 'size_bytes', p_size, 'file_name', p_file_name));
  return jsonb_build_object('previous_path', previous.file_path);
end;
$$;

create function public.admin_save_certificate_layout(p_event_id uuid, p_layout jsonb)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;
  perform private.check_certificate_layout(p_layout);
  update public.certificate_templates set layout = p_layout, updated_by = auth.uid(), updated_at = now()
    where event_id = p_event_id;
  if not found then raise exception 'Upload a template first' using errcode = 'P0002'; end if;
  insert into public.audit_logs (actor, actor_role, action, entity, entity_id, after)
  values (auth.uid(), 'admin', 'certificate.layout', 'event', p_event_id::text, p_layout);
end;
$$;

-- Real data for the preview: the three longest names among the eligible (or approved) people.
create function public.admin_certificate_samples(p_event_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'ref_no', 'HNCC-PREVIEW-0000-0000', 'name', coalesce(p.certificate_name, p.name),
      'participant_code', p.participant_code, 'roll_no', coalesce(p.roll_no, ''), 'branch', coalesce(p.branch, ''),
      'session', coalesce((select s.name from public.participant_sessions ps join public.sessions s on s.id = ps.session_id
        where ps.participant_id = p.id order by s.name limit 1), ''),
      'sessions', coalesce((select string_agg(s.name, ', ' order by s.name) from public.participant_sessions ps
        join public.sessions s on s.id = ps.session_id where ps.participant_id = p.id), ''),
      'days_attended', x.attended, 'total_days', e.total_days, 'event_name', e.name, 'start_date', e.start_date,
      'end_date', e.end_date, 'venue', coalesce(e.venue, ''), 'issue_date', (now() at time zone e.timezone)::date))
    from (select pe.*, row_number() over (order by pe.eligible desc,
        char_length(coalesce(pp.certificate_name, pp.name)) desc) as rank
      from private.certificate_people(p_event_id) pe join public.participants pp on pp.id = pe.participant_id) x
    join public.participants p on p.id = x.participant_id join public.events e on e.id = p.event_id
    where x.rank <= 3
  ), '[]');
end;
$$;

create function public.admin_finalise_attendance(p_event_id uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;
  update public.events set attendance_finalised_at = now(), attendance_finalised_by = auth.uid()
    where id = p_event_id and status = 'closed' and attendance_finalised_at is null;
  if not found then
    raise exception 'Close the event before finalising attendance' using errcode = 'PT409';
  end if;
  insert into public.audit_logs (actor, actor_role, action, entity, entity_id)
  values (auth.uid(), 'admin', 'attendance.finalise', 'event', p_event_id::text);
end;
$$;

create function public.admin_reopen_attendance(p_event_id uuid, p_reason text)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;
  if nullif(btrim(p_reason), '') is null then
    raise exception 'A reason is required' using errcode = '22023';
  end if;
  update public.events set attendance_finalised_at = null, attendance_finalised_by = null
    where id = p_event_id and attendance_finalised_at is not null;
  if not found then raise exception 'Attendance is not finalised' using errcode = 'PT409'; end if;
  insert into public.audit_logs (actor, actor_role, action, entity, entity_id, reason)
  values (auth.uid(), 'admin', 'attendance.reopen', 'event', p_event_id::text, btrim(p_reason));
end;
$$;

-- Create a queued certificate for every eligible participant without a live one.
create function public.admin_cert_start_generation(p_event_id uuid, p_confirm_count integer)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  event public.events%rowtype;
  created integer;
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;
  select * into event from public.events where id = p_event_id for update;
  if not found or event.attendance_finalised_at is null or not event.certificates_enabled then
    raise exception 'Finalise attendance first' using errcode = 'PT409';
  end if;
  if not exists (select 1 from public.certificate_templates where event_id = p_event_id) then
    raise exception 'Upload a template first' using errcode = 'PT409';
  end if;
  insert into public.certificates (event_id, participant_id, ref_no, name_on_certificate, session, days_attended,
    issue_date, created_by)
  select p_event_id, p.id, private.new_certificate_ref(event.code_prefix), coalesce(p.certificate_name, p.name),
    (select s.name from public.participant_sessions ps join public.sessions s on s.id = ps.session_id
      where ps.participant_id = p.id order by s.name limit 1),
    pe.attended, (now() at time zone event.timezone)::date, auth.uid()
  from private.certificate_people(p_event_id) pe join public.participants p on p.id = pe.participant_id
  where pe.eligible and not exists (select 1 from public.certificates c
    where c.participant_id = p.id and c.status not in ('revoked', 'superseded'));
  get diagnostics created = row_count;
  if created <> p_confirm_count then
    raise exception 'The number of eligible people changed. Review again.' using errcode = 'PT409';
  end if;
  insert into public.audit_logs (actor, actor_role, action, entity, entity_id, after)
  values (auth.uid(), 'admin', 'certificate.generate', 'event', p_event_id::text, jsonb_build_object('queued', created));
  return created;
end;
$$;

-- The admin's browser claims a few queued certificates at a time to render them.
create function public.admin_cert_claim(p_event_id uuid, p_limit integer default 3)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  claimed uuid[];
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;
  with picked as (
    select id from public.certificates
    where event_id = p_event_id and (status = 'queued' or (status = 'generating' and claimed_at < now() - interval '5 minutes'))
    order by created_at limit least(greatest(p_limit, 1), 10) for update skip locked
  )
  , updated as (
    update public.certificates c set status = 'generating', claimed_at = now()
      from picked where c.id = picked.id returning c.id
  )
  select array_agg(id) into claimed from updated;
  return coalesce((select jsonb_agg(private.certificate_data(id)) from unnest(claimed) id), '[]');
end;
$$;

create function public.admin_cert_finish(p_certificate_id uuid, p_file_path text, p_size integer, p_error text)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;
  if p_error is null then
    update public.certificates set status = 'generated', file_path = p_file_path, size_bytes = p_size,
      generated_at = now(), last_error = null
    where id = p_certificate_id and status = 'generating'
      and p_file_path ~ ('^issued/' || event_id || '/' || id || '\.pdf$');
  else
    update public.certificates set status = 'failed', last_error = left(p_error, 500)
    where id = p_certificate_id and status = 'generating';
  end if;
end;
$$;

-- Put failed certificates back in the queue (after fixing the name or layout).
create function public.admin_cert_retry(p_event_id uuid)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  total integer;
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;
  update public.certificates c set status = 'queued', last_error = null,
    name_on_certificate = coalesce(p.certificate_name, p.name)
  from public.participants p where p.id = c.participant_id and c.event_id = p_event_id and c.status = 'failed';
  get diagnostics total = row_count;
  return total;
end;
$$;

-- Issue generated certificates and queue their emails.
create function public.admin_cert_issue(p_event_id uuid, p_confirm_count integer)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  issued integer;
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;
  drop table if exists pg_temp.issuing;
  create temporary table issuing on commit drop as
    select c.id, c.participant_id, p.email from public.certificates c join public.participants p on p.id = c.participant_id
    where c.event_id = p_event_id and c.status = 'generated' and p.status = 'approved'
    for update of c;
  select count(*) into issued from issuing;
  if issued <> p_confirm_count or issued = 0 then
    raise exception 'The certificates changed. Review again.' using errcode = 'PT409';
  end if;
  update public.certificates c set status = 'issued', issued_at = now() from issuing i where c.id = i.id;
  insert into public.email_jobs (event_id, participant_id, kind, ref_id, to_email, idempotency_key, requested_by)
    select p_event_id, i.participant_id, 'certificate', i.id, i.email, 'certificate:' || i.id || ':1', auth.uid()
    from issuing i;
  insert into public.audit_logs (actor, actor_role, action, entity, entity_id, after)
  values (auth.uid(), 'admin', 'certificate.issue', 'event', p_event_id::text, jsonb_build_object('issued', issued));
  return issued;
end;
$$;

-- Per certificate: resend the email, redo it (new reference, old one superseded), or revoke it.
create function public.admin_cert_action(p_certificate_id uuid, p_action text, p_reason text default null)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  cert public.certificates%rowtype;
  email text;
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;
  select * into cert from public.certificates where id = p_certificate_id for update;
  if not found or cert.status in ('revoked', 'superseded') then
    raise exception 'Certificate not found' using errcode = 'P0002';
  end if;
  if p_action = 'resend' then
    if cert.status <> 'issued' then raise exception 'Only issued certificates can be resent' using errcode = 'PT409'; end if;
    select p.email into email from public.participants p where p.id = cert.participant_id;
    insert into public.email_jobs (event_id, participant_id, kind, ref_id, to_email, idempotency_key, requested_by, is_resend)
    values (cert.event_id, cert.participant_id, 'certificate', cert.id, email,
      'certificate:' || cert.id || ':' || (1 + (select count(*) from public.email_jobs j where j.ref_id = cert.id)), auth.uid(), true);
  elsif p_action = 'redo' then
    update public.certificates set status = 'superseded' where id = cert.id;
    insert into public.certificates (event_id, participant_id, ref_no, name_on_certificate, session, days_attended,
      issue_date, created_by)
    select cert.event_id, p.id, private.new_certificate_ref(e.code_prefix), coalesce(p.certificate_name, p.name),
      cert.session, cert.days_attended, (now() at time zone e.timezone)::date, auth.uid()
    from public.participants p join public.events e on e.id = p.event_id where p.id = cert.participant_id;
  elsif p_action = 'revoke' then
    if nullif(btrim(p_reason), '') is null then raise exception 'A reason is required' using errcode = '22023'; end if;
    update public.certificates set status = 'revoked', revoked_at = now(), revoke_reason = btrim(p_reason) where id = cert.id;
  else
    raise exception 'Unknown action' using errcode = '22023';
  end if;
  insert into public.audit_logs (actor, actor_role, action, entity, entity_id, before, after, reason)
  values (auth.uid(), 'admin', 'certificate.' || p_action, 'certificate', cert.id::text,
    jsonb_build_object('status', cert.status, 'ref_no', cert.ref_no), null, nullif(btrim(p_reason), ''));
end;
$$;

-- Public verification (service role, via the verify-certificate function, rate limited per client).
-- Returns only status, holder name, event and issue date (plan §14.7).
create function public.certificate_verify(p_ref text, p_client text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  minute_start timestamptz := date_trunc('minute', now());
  hit_count integer;
  ref text := upper(regexp_replace(coalesce(p_ref, ''), '\s', '', 'g'));
  cert record;
begin
  insert into public.rate_limits as limits (key, window_start) values ('verify:' || left(coalesce(p_client, '?'), 80), minute_start)
    on conflict (key, window_start) do update set hits = limits.hits + 1
    returning limits.hits into hit_count;
  if hit_count > 20 then return jsonb_build_object('status', 'rate_limited'); end if;
  if char_length(ref) > 40 then return jsonb_build_object('status', 'not_found'); end if;
  select c.status, c.name_on_certificate, c.issue_date, e.name as event_name into cert
    from public.certificates c join public.events e on e.id = c.event_id where c.ref_no = ref;
  if not found or cert.status not in ('issued', 'revoked', 'superseded') then
    return jsonb_build_object('status', 'not_found');
  end if;
  return jsonb_build_object('status', case cert.status when 'issued' then 'valid' else cert.status end,
    'name', cert.name_on_certificate, 'event', cert.event_name, 'issue_date', cert.issue_date);
end;
$$;

-- Worker claim: as before, plus the certificate file and reference for kind 'certificate'.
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
  update public.email_jobs j set state = 'cancelled', last_error = 'Certificate was revoked or replaced'
  from public.certificates c
  where j.kind = 'certificate' and c.id = j.ref_id and j.state = 'queued' and c.status <> 'issued';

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
        'attendance', case when job.kind = 'other' then private.attendance_summary(p.id) end,
        'certificate', case when job.kind = 'certificate' then (select jsonb_build_object('ref_no', c.ref_no,
            'file_path', c.file_path, 'name', c.name_on_certificate) from public.certificates c where c.id = job.ref_id) end)
      from public.participants p join public.events e on e.id = p.event_id where p.id = job.participant_id));
  end loop;
  return result;
end;
$$;

revoke all on function private.attendance_lock(), private.certificate_tokens(), private.check_certificate_layout(jsonb),
  private.certificate_data(uuid), private.certificate_people(uuid), private.new_certificate_ref(text)
  from public, anon, authenticated;
revoke all on function public.admin_certificate_list(uuid),
  public.admin_save_certificate_template(uuid, text, text, integer, text), public.admin_save_certificate_layout(uuid, jsonb),
  public.admin_certificate_samples(uuid), public.admin_finalise_attendance(uuid), public.admin_reopen_attendance(uuid, text),
  public.admin_cert_start_generation(uuid, integer), public.admin_cert_claim(uuid, integer),
  public.admin_cert_finish(uuid, text, integer, text), public.admin_cert_retry(uuid), public.admin_cert_issue(uuid, integer),
  public.admin_cert_action(uuid, text, text), public.certificate_verify(text, text)
  from public, anon, authenticated;
grant execute on function public.admin_certificate_list(uuid),
  public.admin_save_certificate_template(uuid, text, text, integer, text), public.admin_save_certificate_layout(uuid, jsonb),
  public.admin_certificate_samples(uuid), public.admin_finalise_attendance(uuid), public.admin_reopen_attendance(uuid, text),
  public.admin_cert_start_generation(uuid, integer), public.admin_cert_claim(uuid, integer),
  public.admin_cert_finish(uuid, text, integer, text), public.admin_cert_retry(uuid), public.admin_cert_issue(uuid, integer),
  public.admin_cert_action(uuid, text, text)
  to authenticated;
grant execute on function public.certificate_verify(text, text) to service_role;
