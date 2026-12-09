-- Plan §10.2: pg_cron calls the email worker every minute as a safety net, so queued email goes out
-- even when no admin has the Send QR tab open. The worker URL and the shared secret live in Vault
-- (names: email_worker_url, cron_secret); until both exist the job does nothing.
begin;

-- Calls the worker only when something is due, so an idle queue costs one indexed query a minute.
create function private.kick_email_worker()
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  worker_url text;
  secret text;
begin
  if not exists (
    select 1 from public.email_jobs
    where (state = 'queued' and next_attempt_at <= now())
       or (state = 'sending' and claimed_at < now() - interval '10 minutes')
  ) then
    return;
  end if;
  select decrypted_secret into worker_url from vault.decrypted_secrets where name = 'email_worker_url';
  select decrypted_secret into secret from vault.decrypted_secrets where name = 'cron_secret';
  if worker_url is null or secret is null then
    return;
  end if;
  perform net.http_post(
    url := worker_url,
    headers := jsonb_build_object('Content-Type', 'application/json', 'X-Cron-Secret', secret),
    body := '{}'::jsonb,
    timeout_milliseconds := 55000
  );
end;
$$;
revoke all on function private.kick_email_worker() from public, anon, authenticated;

create index if not exists email_jobs_due on public.email_jobs (next_attempt_at) where state in ('queued', 'sending');

-- pg_cron and pg_net exist on Supabase; plain Postgres test databases skip the schedule.
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron')
    and exists (select 1 from pg_available_extensions where name = 'pg_net') then
    create extension if not exists pg_net;
    create extension if not exists pg_cron;
    perform cron.schedule('email-worker', '* * * * *', 'select private.kick_email_worker()');
  end if;
end;
$$;

commit;
