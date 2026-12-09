-- M4: QR tokens, the email queue, sending QR passes (CR-01 §6), worker steps and the public pass lookup.
begin;

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

alter table public.participants add column email_complained boolean not null default false;

-- Plan §8.1: 128 random bits, Crockford base32, only the sha256 is stored.
create table public.qr_tokens (
  id uuid primary key default gen_random_uuid(),
  participant_id uuid not null references public.participants on delete cascade,
  token_hash bytea not null unique,
  version integer not null check (version > 0),
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  revoked_reason text,
  unique (participant_id, version)
);
create unique index one_active_token on public.qr_tokens (participant_id) where revoked_at is null;

create type public.email_state as enum ('queued', 'sending', 'sent', 'delivered', 'bounced', 'complained', 'failed', 'cancelled');
create table public.email_jobs (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events on delete cascade,
  participant_id uuid not null references public.participants on delete cascade,
  kind public.email_kind not null,
  ref_id uuid,
  to_email extensions.citext not null,
  state public.email_state not null default 'queued',
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  claimed_at timestamptz,
  last_error text,
  ses_message_id text unique,
  sent_at timestamptz,
  delivered_at timestamptz,
  bounce_type text,
  idempotency_key text not null,
  requested_by uuid references public.profiles on delete set null,
  is_resend boolean not null default false,
  -- wall-clock time so jobs queued in one transaction still have an order ("latest job")
  created_at timestamptz not null default clock_timestamp()
);
create unique index email_once on public.email_jobs (idempotency_key)
  where state not in ('failed', 'cancelled', 'bounced', 'complained');
create index email_queue on public.email_jobs (next_attempt_at) where state = 'queued';
create index email_jobs_participant on public.email_jobs (participant_id, created_at desc);

create table public.app_config (key text primary key, value jsonb not null, updated_at timestamptz not null default now());
-- SES stays in the sandbox until production access is granted (plan §10.1). Flip this when it is.
insert into public.app_config (key, value) values ('email', '{"sandbox": true}') on conflict do nothing;

create table public.rate_limits (
  key text not null,
  window_start timestamptz not null,
  hits integer not null default 1,
  primary key (key, window_start)
);

alter table public.qr_tokens enable row level security;
alter table public.email_jobs enable row level security;
alter table public.app_config enable row level security;
alter table public.rate_limits enable row level security;
revoke all on public.qr_tokens, public.email_jobs, public.app_config, public.rate_limits from public, anon, authenticated;
grant select on public.email_jobs to authenticated;
create policy "Verified admins can read email jobs"
  on public.email_jobs for select to authenticated using ((select private.is_admin()));

-- Crockford base32 of 128 random bits: 26 characters, no I, L, O or U.
create function private.new_token()
returns text
language plpgsql volatile set search_path = ''
as $$
declare
  alphabet constant text := '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  bits bit varying := B'00' || ('x' || encode(extensions.gen_random_bytes(16), 'hex'))::bit(128);
  token text := '';
begin
  for position in 0..25 loop
    token := token || substr(alphabet, substring(bits from position * 5 + 1 for 5)::integer + 1, 1);
  end loop;
  return token;
end;
$$;

-- Normalise what a person typed or a QR carried: upper case, separators removed, Crockford aliases.
create function public.normalise_pass_token(p_token text)
returns text
language sql immutable set search_path = ''
as $$
  select translate(upper(regexp_replace(coalesce(p_token, ''), '[^0-9A-Za-z]', '', 'g')), 'ILO', '110');
$$;

-- Plan §8.2: issue the next token version, revoking the previous one in the same transaction.
create function private.issue_token(p_participant_id uuid, out token_id uuid, out token text)
language plpgsql volatile set search_path = ''
as $$
declare
  next_version integer;
begin
  perform 1 from public.participants where id = p_participant_id for update;
  update public.qr_tokens set revoked_at = now(), revoked_reason = 'replaced'
    where participant_id = p_participant_id and revoked_at is null;
  select coalesce(max(version), 0) + 1 into next_version from public.qr_tokens where participant_id = p_participant_id;
  token := private.new_token();
  insert into public.qr_tokens (participant_id, token_hash, version)
    values (p_participant_id, extensions.digest(token, 'sha256'), next_version)
    returning id into token_id;
end;
$$;

-- Who a QR send would reach. mode: ids | no_qr | failed | session | everyone.
-- Ineligible participants inside the scope are returned with a reason so the UI can list them.
create function private.qr_send_scope(p_event_id uuid, p_mode text, p_ids uuid[], p_session_id uuid)
returns table (participant_id uuid, participant_code text, name text, email text, has_qr boolean, reason text)
language sql stable set search_path = ''
as $$
  with latest as (
    select distinct on (j.participant_id) j.participant_id, j.state
    from public.email_jobs j where j.event_id = p_event_id and j.kind = 'qr_pass'
    order by j.participant_id, j.created_at desc
  ), scoped as (
    select p.*, l.state as last_state,
      exists (select 1 from public.qr_tokens t where t.participant_id = p.id and t.revoked_at is null)
        or coalesce(l.state in ('queued', 'sending', 'sent', 'delivered'), false) as has_qr
    from public.participants p left join latest l on l.participant_id = p.id
    where p.event_id = p_event_id
      and case p_mode
        when 'ids' then p.id = any(p_ids)
        when 'session' then p.status in ('imported', 'approved') and exists (select 1 from public.participant_sessions ps
          where ps.participant_id = p.id and ps.session_id = p_session_id)
        when 'everyone' then p.status in ('imported', 'approved')
        when 'failed' then p.status in ('imported', 'approved') and l.state in ('failed', 'bounced')
        when 'no_qr' then p.status in ('imported', 'approved')
        else false end
  )
  select s.id, s.participant_code, s.name, s.email::text,
    s.has_qr and coalesce(s.last_state::text, '') not in ('failed', 'bounced', 'cancelled'),
    case
      when s.status in ('rejected', 'withdrawn') then s.status::text
      when s.email_complained then 'complained'
      when s.email_bad then 'email_bad'
      when s.last_state in ('queued', 'sending') then 'in_progress'
    end
  from scoped s
  where p_mode <> 'no_qr' or not (s.has_qr and coalesce(s.last_state::text, '') not in ('failed', 'bounced', 'cancelled'))
  order by s.participant_code;
$$;

create function public.admin_qr_send_preview(p_event_id uuid, p_mode text, p_ids uuid[] default null, p_session_id uuid default null)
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
      'resends', count(*) filter (where reason is null and has_qr),
      'skipped', coalesce(jsonb_agg(jsonb_build_object('id', participant_id, 'participant_code', participant_code,
        'name', name, 'email', email, 'reason', reason) order by participant_code) filter (where reason is not null), '[]'))
    from private.qr_send_scope(p_event_id, p_mode, p_ids, p_session_id)
  );
end;
$$;

-- Live counts for the bulk tab.
create function public.admin_qr_send_counts(p_event_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'no_qr', (select count(*) from private.qr_send_scope(p_event_id, 'no_qr', null, null) where reason is null),
    'failed', (select count(*) from private.qr_send_scope(p_event_id, 'failed', null, null) where reason is null),
    'everyone', (select count(*) from private.qr_send_scope(p_event_id, 'everyone', null, null) where reason is null),
    'sessions', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name,
        'count', (select count(*) from private.qr_send_scope(p_event_id, 'session', null, s.id) where reason is null)) order by s.name)
      from public.sessions s where s.event_id = p_event_id), '[]'),
    'queue', (select coalesce(jsonb_object_agg(state, total), '{}') from (
      select j.state, count(*) as total from public.email_jobs j
      where j.event_id = p_event_id and j.kind = 'qr_pass' group by 1) as states),
    'sandbox', coalesce((select (value ->> 'sandbox')::boolean from public.app_config where key = 'email'), true),
    'event_status', (select status from public.events where id = p_event_id)
  );
end;
$$;

-- CR-01 §6.2/6.3: approve (E6) and queue QR emails. Real sends only while the event is open.
-- The server recomputes the recipients and refuses if the count differs from what the admin confirmed.
create function public.admin_send_qr(
  p_event_id uuid, p_mode text, p_confirm_count integer, p_ids uuid[] default null, p_session_id uuid default null
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  event public.events%rowtype;
  queued integer;
  approved integer;
  resends integer;
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;
  if p_mode not in ('ids', 'no_qr', 'failed', 'session', 'everyone')
    or (p_mode = 'ids' and cardinality(p_ids) not between 1 and 5000)
    or (p_mode = 'session' and p_session_id is null) or p_confirm_count < 1 then
    raise exception 'Invalid send request' using errcode = '22023';
  end if;
  select * into event from public.events where id = p_event_id for update;
  if not found or event.status <> 'open' then
    raise exception 'QR passes can only be sent while the event is open' using errcode = 'PT409';
  end if;

  drop table if exists pg_temp.qr_recipients;
  create temporary table qr_recipients on commit drop as
    select s.participant_id, s.email, s.has_qr from private.qr_send_scope(p_event_id, p_mode, p_ids, p_session_id) s
    where s.reason is null;
  select count(*), count(*) filter (where has_qr) into queued, resends from qr_recipients;
  if queued <> p_confirm_count then
    raise exception 'The recipients changed. Review the count again.' using errcode = 'PT409';
  end if;

  update public.participants p set status = 'approved', approved_at = now(), approved_by = auth.uid(), updated_at = now()
    from qr_recipients r where p.id = r.participant_id and p.status = 'imported';
  get diagnostics approved = row_count;
  insert into public.audit_logs (actor, actor_role, action, entity, entity_id, before, after)
    select auth.uid(), 'admin', 'participant.approve', 'participant', r.participant_id::text,
      '{"status":"imported"}', '{"status":"approved","via":"send_qr"}'
    from qr_recipients r join public.participants p on p.id = r.participant_id
    where p.approved_at = now();

  insert into public.email_jobs (event_id, participant_id, kind, to_email, idempotency_key, requested_by, is_resend)
    select p_event_id, r.participant_id, 'qr_pass', r.email,
      'qr_pass:' || r.participant_id || ':' || (1 + (select count(*) from public.email_jobs j
        where j.participant_id = r.participant_id and j.kind = 'qr_pass')),
      auth.uid(), r.has_qr
    from qr_recipients r;
  insert into public.audit_logs (actor, actor_role, action, entity, entity_id, after)
    values (auth.uid(), 'admin', 'email.send_qr', 'event', p_event_id::text, jsonb_build_object(
      'mode', p_mode, 'session_id', p_session_id, 'queued', queued, 'resends', resends, 'approved', approved,
      'participant_ids', (select jsonb_agg(participant_id) from qr_recipients)));
  return jsonb_build_object('queued', queued, 'resends', resends, 'approved', approved);
end;
$$;

-- Worker step 1 (service role): claim due jobs, issue a fresh token for each QR email (plan §8.2),
-- and return everything needed to render it. Jobs stuck in "sending" for 10 minutes are reclaimed.
create function public.email_claim_jobs(p_limit integer default 10)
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
        'template', (select jsonb_build_object('subject', t.subject, 'body', t.body)
          from public.email_templates t where t.event_id = e.id and t.kind = job.kind))
      from public.participants p join public.events e on e.id = p.event_id where p.id = job.participant_id));
  end loop;
  return result;
end;
$$;

-- Worker step 2 (service role). outcome: sent | retry | rejected (permanent, the address is bad).
-- Retries back off 1 min, 5 min, 30 min, 2 h; the fifth failed attempt is final (plan §10.3).
create function public.email_finish_job(p_job_id uuid, p_outcome text, p_message_id text default null, p_error text default null)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  job public.email_jobs%rowtype;
begin
  select * into job from public.email_jobs where id = p_job_id for update;
  if not found or job.state <> 'sending' then return; end if;
  if p_outcome = 'sent' then
    update public.email_jobs set state = 'sent', sent_at = now(), ses_message_id = p_message_id, last_error = null
      where id = p_job_id;
  elsif p_outcome = 'rejected' then
    update public.email_jobs set state = 'failed', last_error = left(p_error, 500) where id = p_job_id;
    update public.participants set email_bad = true where id = job.participant_id;
  elsif p_outcome = 'retry' and job.attempts < 5 then
    update public.email_jobs set state = 'queued', last_error = left(p_error, 500),
      next_attempt_at = now() + (array[interval '1 minute', interval '5 minutes', interval '30 minutes', interval '2 hours'])[job.attempts]
      where id = p_job_id;
  else
    update public.email_jobs set state = 'failed', last_error = left(p_error, 500) where id = p_job_id;
  end if;
  -- A token issued for an email that never left is useless; revoke it so it cannot be guessed into use.
  if p_outcome <> 'sent' and job.ref_id is not null and job.kind = 'qr_pass' then
    update public.qr_tokens set revoked_at = now(), revoked_reason = 'not_sent' where id = job.ref_id and revoked_at is null;
  end if;
end;
$$;

-- SES feedback (service role, called by the ses-events webhook after signature checks).
create function public.email_record_feedback(p_message_id text, p_type text, p_bounce_type text default null)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  job public.email_jobs%rowtype;
begin
  select * into job from public.email_jobs where ses_message_id = p_message_id for update;
  if not found then return; end if;
  if p_type = 'Delivery' and job.state = 'sent' then
    update public.email_jobs set state = 'delivered', delivered_at = now() where id = job.id;
  elsif p_type = 'Bounce' and p_bounce_type = 'Permanent' then
    update public.email_jobs set state = 'bounced', bounce_type = p_bounce_type where id = job.id;
    update public.participants set email_bad = true where id = job.participant_id;
  elsif p_type = 'Bounce' then
    update public.email_jobs set bounce_type = p_bounce_type where id = job.id;
  elsif p_type = 'Complaint' then
    update public.email_jobs set state = 'complained' where id = job.id;
    update public.participants set email_complained = true where id = job.participant_id;
  end if;
end;
$$;

-- Public pass page (via the pass function, service role). Shows nothing private: no email or phone.
create function public.pass_lookup(p_token text, p_client text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  normalised text := public.normalise_pass_token(p_token);
  token_row public.qr_tokens%rowtype;
  minute_start timestamptz := date_trunc('minute', now());
  hit_count integer;
begin
  insert into public.rate_limits as limits (key, window_start) values ('pass:' || left(coalesce(p_client, '?'), 80), minute_start)
    on conflict (key, window_start) do update set hits = limits.hits + 1
    returning limits.hits into hit_count;
  if hit_count > 30 then return jsonb_build_object('status', 'rate_limited'); end if;
  if char_length(normalised) <> 26 then return jsonb_build_object('status', 'invalid'); end if;
  select * into token_row from public.qr_tokens where token_hash = extensions.digest(normalised, 'sha256');
  if not found then return jsonb_build_object('status', 'invalid'); end if;
  if token_row.revoked_at is not null then return jsonb_build_object('status', 'replaced'); end if;
  return (
    select jsonb_build_object('status', case when p.status = 'approved' then 'valid' else 'inactive' end,
      'name', p.name, 'participant_code', p.participant_code, 'event', e.name, 'venue', e.venue,
      'start_date', e.start_date, 'end_date', e.end_date,
      'sessions', coalesce((select jsonb_agg(s.name order by s.name) from public.participant_sessions ps
        join public.sessions s on s.id = ps.session_id where ps.participant_id = p.id), '[]'))
    from public.participants p join public.events e on e.id = p.event_id where p.id = token_row.participant_id
  );
end;
$$;

create function public.admin_participant_email(p_participant_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'qr', (select jsonb_build_object('version', version, 'issued_at', created_at) from public.qr_tokens
      where participant_id = p_participant_id and revoked_at is null),
    'email_bad', (select email_bad from public.participants where id = p_participant_id),
    'email_complained', (select email_complained from public.participants where id = p_participant_id),
    'jobs', coalesce((select jsonb_agg(jsonb_build_object('kind', kind, 'to', to_email, 'state', state, 'attempts', attempts,
        'created_at', created_at, 'sent_at', sent_at, 'delivered_at', delivered_at, 'last_error', last_error,
        'is_resend', is_resend) order by created_at desc)
      from public.email_jobs where participant_id = p_participant_id), '[]'));
end;
$$;

-- CR-01 §6.5: per-event email text. Unknown tokens are a hard error.
create function public.admin_save_email_template(p_event_id uuid, p_kind public.email_kind, p_subject text, p_body text)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  previous public.email_templates%rowtype;
  extra_keys text[];
  unknown text;
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;
  if nullif(btrim(p_subject), '') is null or char_length(p_subject) > 200 or nullif(btrim(p_body), '') is null
    or char_length(p_body) > 10000 or p_subject ~ '[\r\n]' then
    raise exception 'Invalid email text' using errcode = '22023';
  end if;
  select array_agg(item ->> 'key') into extra_keys from public.events e,
    jsonb_array_elements(coalesce(e.csv_mapping, '[]')) as item where e.id = p_event_id and item ->> 'field' = 'extra';
  select token into unknown from (
    select (regexp_matches(p_subject || ' ' || p_body, '\{\{\s*([^}]*?)\s*\}\}', 'g'))[1] as token) as tokens
  where token not in ('name', 'event_name', 'participant_code', 'sessions', 'date_range', 'venue', 'daily_time', 'pass_link')
    and not (token like 'extra.%' and substring(token from 7) = any(coalesce(extra_keys, '{}')))
  limit 1;
  if unknown is not null then
    raise exception '%', unknown using errcode = '22023', hint = 'unknown_token';
  end if;
  select * into previous from public.email_templates where event_id = p_event_id and kind = p_kind for update;
  if (select status from public.events where id = p_event_id) is distinct from 'draft'
    and (select status from public.events where id = p_event_id) is distinct from 'open' then
    raise exception 'The event is not editable' using errcode = 'PT409';
  end if;
  insert into public.email_templates (event_id, kind, subject, body, updated_by)
    values (p_event_id, p_kind, p_subject, p_body, auth.uid())
    on conflict (event_id, kind) do update set subject = excluded.subject, body = excluded.body,
      updated_by = excluded.updated_by, updated_at = now();
  insert into public.audit_logs (actor, actor_role, action, entity, entity_id, before, after)
    values (auth.uid(), 'admin', 'email.template_save', 'event', p_event_id::text,
      case when previous.event_id is null then null else jsonb_build_object('subject', previous.subject, 'body', previous.body) end,
      jsonb_build_object('kind', p_kind, 'subject', p_subject, 'body', p_body));
  return true;
end;
$$;

revoke all on function private.new_token(), private.issue_token(uuid), private.qr_send_scope(uuid, text, uuid[], uuid)
  from public, anon, authenticated;
revoke all on function public.normalise_pass_token(text) from public;
grant execute on function public.normalise_pass_token(text) to authenticated, service_role;
revoke all on function
  public.admin_qr_send_preview(uuid, text, uuid[], uuid), public.admin_qr_send_counts(uuid),
  public.admin_send_qr(uuid, text, integer, uuid[], uuid), public.admin_participant_email(uuid),
  public.admin_save_email_template(uuid, public.email_kind, text, text),
  public.email_claim_jobs(integer), public.email_finish_job(uuid, text, text, text),
  public.email_record_feedback(text, text, text), public.pass_lookup(text, text)
from public, anon, authenticated;
grant execute on function
  public.admin_qr_send_preview(uuid, text, uuid[], uuid), public.admin_qr_send_counts(uuid),
  public.admin_send_qr(uuid, text, integer, uuid[], uuid), public.admin_participant_email(uuid),
  public.admin_save_email_template(uuid, public.email_kind, text, text)
to authenticated;
grant execute on function
  public.email_claim_jobs(integer), public.email_finish_job(uuid, text, text, text),
  public.email_record_feedback(text, text, text), public.pass_lookup(text, text)
to service_role;

commit;
