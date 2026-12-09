-- M7: system health panel (plan §16 Observability) and a record of backup runs.
-- The nightly GitHub Actions backup inserts into private.backup_runs over the same database
-- connection it dumps with, so no RPC or extra grant is needed for that.
begin;

create table private.backup_runs (
  id bigint generated always as identity primary key,
  finished_at timestamptz not null default now(),
  ok boolean not null,
  object_key text,                 -- path in the backup bucket, never a URL with credentials
  size_bytes bigint,
  source text not null default 'github-actions',
  note text
);
revoke all on private.backup_runs from public, anon, authenticated;

create function public.system_health()
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  cron jsonb;
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;

  -- pg_cron only exists on Supabase; plain Postgres (tests) reports null.
  if to_regclass('cron.job_run_details') is not null then
    execute $q$
      select jsonb_build_object('at', d.end_time, 'status', d.status)
      from cron.job_run_details d join cron.job j on j.jobid = d.jobid
      where j.jobname = 'email-worker' order by d.runid desc limit 1
    $q$ into cron;
  end if;

  return jsonb_build_object(
    'checked_at', now(),
    'email', (select jsonb_build_object(
        'queued', count(*) filter (where state = 'queued'),
        'due', count(*) filter (where state = 'queued' and next_attempt_at <= now()),
        'sending', count(*) filter (where state = 'sending'),
        'stuck', count(*) filter (where state = 'sending' and claimed_at < now() - interval '10 minutes'),
        'failed_24h', count(*) filter (where state in ('failed', 'bounced', 'complained')
          and coalesce(sent_at, claimed_at, created_at) > now() - interval '24 hours'),
        'oldest_due', min(next_attempt_at) filter (where state = 'queued' and next_attempt_at <= now()))
      from public.email_jobs),
    'sandbox', coalesce((select (value ->> 'sandbox')::boolean from public.app_config where key = 'email'), true),
    'cron', cron,
    'backup', (select jsonb_build_object('at', b.finished_at, 'ok', b.ok, 'size_bytes', b.size_bytes, 'object_key', b.object_key)
      from private.backup_runs b order by b.finished_at desc limit 1),
    'last_good_backup', (select max(finished_at) from private.backup_runs where ok),
    'scans', jsonb_build_object(
      'unfinished', (select count(*) from public.scan_events where result is null and created_at < now() - interval '1 minute'),
      'last_hour', (select count(*) from public.scan_events where created_at > now() - interval '1 hour')),
    'min_client_version', (select value ->> 'min_version' from public.app_config where key = 'client'),
    'open_events', (select count(*) from public.events where status = 'open'),
    'forced_open_days', (select count(*) from public.event_days d join public.events e on e.id = d.event_id
      where e.status = 'open' and d.force_open),
    'active_staff', (select jsonb_build_object(
        'admins', count(*) filter (where role = 'admin'), 'volunteers', count(*) filter (where role = 'volunteer'))
      from public.profiles where active),
    'database_bytes', pg_database_size(current_database())
  );
end;
$$;

revoke all on function public.system_health() from public, anon, authenticated;
grant execute on function public.system_health() to authenticated;

commit;
