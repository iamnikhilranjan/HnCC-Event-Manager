-- M7: system_health is admin-only, reports queue depth, stuck jobs and the latest backup.
begin;

insert into auth.users (id) values ('99000000-0000-4000-8000-000000000001'), ('99000000-0000-4000-8000-000000000002');
insert into public.profiles (id, full_name, role) values
 ('99000000-0000-4000-8000-000000000001', 'Health Admin', 'admin'),
 ('99000000-0000-4000-8000-000000000002', 'Health Volunteer', 'volunteer');
insert into public.events (id, name, slug, code_prefix, total_days, min_days_for_certificate, status) values
 ('99000000-0000-4000-8000-0000000000e1', 'Health Camp', 'health-camp', 'HC', 1, 1, 'open');
insert into public.participants (id, event_id, participant_code, name, email, status) values
 ('99000000-0000-4000-8000-000000000101', '99000000-0000-4000-8000-0000000000e1', 'HC-0001', 'A', 'a@example.invalid', 'approved');
insert into public.email_jobs (event_id, participant_id, kind, to_email, state, idempotency_key, next_attempt_at, claimed_at) values
 ('99000000-0000-4000-8000-0000000000e1', '99000000-0000-4000-8000-000000000101', 'qr_pass', 'a@example.invalid', 'queued', 'h1', now() - interval '5 minutes', null),
 ('99000000-0000-4000-8000-0000000000e1', '99000000-0000-4000-8000-000000000101', 'qr_pass', 'a@example.invalid', 'sending', 'h2', now(), now() - interval '20 minutes'),
 ('99000000-0000-4000-8000-0000000000e1', '99000000-0000-4000-8000-000000000101', 'qr_pass', 'a@example.invalid', 'failed', 'h3', now(), now());
insert into private.backup_runs (finished_at, ok, object_key, size_bytes) values
 (now() - interval '2 days', true, 'staging/old.dump.age', 100),
 (now() - interval '1 hour', false, null, null);

set local role authenticated;
select set_config('request.jwt.claim.sub', '99000000-0000-4000-8000-000000000002', true);
select set_config('request.jwt.claims', '{"aal":"aal2"}', true);
do $$
begin
  perform public.system_health();
  raise exception 'Volunteer read system health';
exception when insufficient_privilege then null;
end;
$$;
do $$
begin
  perform 1 from private.backup_runs;
  raise exception 'Volunteer read backup runs';
exception when insufficient_privilege then null;
end;
$$;

select set_config('request.jwt.claim.sub', '99000000-0000-4000-8000-000000000001', true);
do $$
declare
  h jsonb := public.system_health();
begin
  if h #>> '{email,due}' <> '1' or h #>> '{email,stuck}' <> '1' or (h #>> '{email,failed_24h}')::int < 1 then
    raise exception 'email health: %', h -> 'email'; end if;
  if (h #>> '{backup,ok}')::boolean or h ->> 'last_good_backup' is null
    or (h ->> 'last_good_backup')::timestamptz > now() - interval '1 day' then raise exception 'backup health: %', h; end if;
  if (h ->> 'sandbox')::boolean is not true or h ? 'cron' and h -> 'cron' <> 'null'::jsonb then raise exception 'flags: %', h; end if;
  if (h #>> '{active_staff,admins}')::int < 1 then raise exception 'staff: %', h; end if;
end;
$$;

-- Without MFA the admin is refused too.
select set_config('request.jwt.claims', '{"aal":"aal1"}', true);
do $$
begin
  perform public.system_health();
  raise exception 'Admin without MFA read system health';
exception when insufficient_privilege then null;
end;
$$;

rollback;
