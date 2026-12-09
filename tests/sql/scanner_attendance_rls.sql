-- M5: scan_check_in results (plan §17), idempotent replay, revoked tokens, day selection with a stale
-- force_open, wrong_event and unassigned volunteers (CR-01 §4.3), manual mark, void then re-scan, RLS.
begin;

insert into auth.users (id) values
 ('97000000-0000-4000-8000-000000000001'), ('97000000-0000-4000-8000-000000000002'),
 ('97000000-0000-4000-8000-000000000003');
insert into public.profiles (id, full_name, role) values
 ('97000000-0000-4000-8000-000000000001', 'Desk Admin', 'admin'),
 ('97000000-0000-4000-8000-000000000002', 'Gate Volunteer', 'volunteer'),
 ('97000000-0000-4000-8000-000000000003', 'Other Volunteer', 'volunteer');
insert into public.events (id, name, slug, code_prefix, total_days, min_days_for_certificate, status, csv_mapping) values
 ('97000000-0000-4000-8000-0000000000e1', 'Scan Camp', 'scan-camp', 'SC', 3, 1, 'open',
  '[{"header":"Team","field":"extra","key":"team","label":"Team","showOnScan":true,"includeInExports":true},
    {"header":"Diet","field":"extra","key":"diet","label":"Diet","showOnScan":false,"includeInExports":true}]'),
 ('97000000-0000-4000-8000-0000000000e2', 'Other Fest', 'other-fest', 'OF', 1, 1, 'open', null);
insert into public.event_staff (event_id, profile_id) values
 ('97000000-0000-4000-8000-0000000000e1', '97000000-0000-4000-8000-000000000002'),
 ('97000000-0000-4000-8000-0000000000e2', '97000000-0000-4000-8000-000000000003');
-- Day 1 finished yesterday but was left force_open; day 2 is live now; day 3 is tomorrow.
insert into public.event_days (event_id, day_no, opens_at, closes_at, force_open) values
 ('97000000-0000-4000-8000-0000000000e1', 1, now() - interval '30 hours', now() - interval '22 hours', true),
 ('97000000-0000-4000-8000-0000000000e1', 2, now() - interval '1 hour', now() + interval '1 hour', false),
 ('97000000-0000-4000-8000-0000000000e1', 3, now() + interval '23 hours', now() + interval '25 hours', false),
 ('97000000-0000-4000-8000-0000000000e2', 1, now() + interval '2 hours', now() + interval '3 hours', false);
insert into public.participants (id, event_id, participant_code, name, email, roll_no, branch, status, extra) values
 ('97000000-0000-4000-8000-00000000000a', '97000000-0000-4000-8000-0000000000e1', 'SC-0001', 'Asha', 'a@example.invalid', 'R1', 'CSE', 'approved', '{"team":"Blue","diet":"Veg"}'),
 ('97000000-0000-4000-8000-00000000000b', '97000000-0000-4000-8000-0000000000e1', 'SC-0002', 'Bala', 'b@example.invalid', 'R2', 'ECE', 'imported', '{}'),
 ('97000000-0000-4000-8000-00000000000c', '97000000-0000-4000-8000-0000000000e2', 'OF-0001', 'Chen', 'c@example.invalid', 'R3', 'ME', 'approved', '{}'),
 ('97000000-0000-4000-8000-00000000000d', '97000000-0000-4000-8000-0000000000e1', 'SC-0003', 'Dev', 'd@example.invalid', 'R4', 'CSE', 'approved', '{}');

-- Tokens: Asha gets v1 then v2 (v1 revoked); the others one each.
create temporary table tokens (who text primary key, token text);
grant select on tokens to authenticated;
insert into tokens select 'asha_old', token from private.issue_token('97000000-0000-4000-8000-00000000000a');
insert into tokens select 'asha', token from private.issue_token('97000000-0000-4000-8000-00000000000a');
insert into tokens select 'bala', token from private.issue_token('97000000-0000-4000-8000-00000000000b');
insert into tokens select 'chen', token from private.issue_token('97000000-0000-4000-8000-00000000000c');
insert into tokens select 'dev', token from private.issue_token('97000000-0000-4000-8000-00000000000d');

set local role authenticated;

-- An unassigned volunteer and an admin without MFA are refused; volunteers cannot read the tables.
select set_config('request.jwt.claim.sub', '97000000-0000-4000-8000-000000000003', true);
select set_config('request.jwt.claims', '{"aal":"aal1"}', true);
do $$
begin
  begin
    perform public.scan_check_in((select token from tokens where who = 'asha'), gen_random_uuid(), '97000000-0000-4000-8000-0000000000e1');
    raise exception 'Unassigned volunteer scanned';
  exception when insufficient_privilege then null; end;
  begin perform public.current_day_info('97000000-0000-4000-8000-0000000000e1'); raise exception 'day info';
    exception when insufficient_privilege then null; end;
  if (public.my_events() -> 'events') @> '[{"slug":"scan-camp"}]' then raise exception 'Unassigned event listed'; end if;
  if not (public.my_events() -> 'events') @> '[{"slug":"other-fest"}]' then raise exception 'Assigned event missing'; end if;
end;
$$;
select set_config('request.jwt.claim.sub', '97000000-0000-4000-8000-000000000001', true);
do $$
begin
  perform public.scan_check_in((select token from tokens where who = 'asha'), gen_random_uuid(), '97000000-0000-4000-8000-0000000000e1');
  raise exception 'Admin without MFA scanned';
exception when insufficient_privilege then null;
end;
$$;

-- The assigned volunteer scans.
select set_config('request.jwt.claim.sub', '97000000-0000-4000-8000-000000000002', true);
do $$
declare
  event uuid := '97000000-0000-4000-8000-0000000000e1';
  first jsonb;
  replay jsonb;
  result jsonb;
  scan_id uuid := gen_random_uuid();
begin
  -- Checked in, filed against the LIVE day 2 although day 1 is still force_open (§24 V2), 20 times over.
  first := public.scan_check_in(lower((select token from tokens where who = 'asha')), scan_id, event);
  if first ->> 'result' <> 'checked_in' or (first ->> 'day_no')::int <> 2 then raise exception 'check-in: %', first; end if;
  if first #>> '{participant,code}' <> 'SC-0001' or first #>> '{attendance,by}' <> 'Gate Volunteer'
    or (first ->> 'today_total')::int <> 1 then raise exception 'check-in payload: %', first; end if;
  if first #> '{participant,extra}' <> '[{"label":"Team","value":"Blue"}]' then raise exception 'scan extras: %', first; end if;
  if first::text like '%@example%' or first::text like '%Veg%' then raise exception 'Private data in scan response'; end if;

  -- Same client_scan_id replays the identical answer and writes nothing new.
  replay := public.scan_check_in((select token from tokens where who = 'asha'), scan_id, event);
  if replay <> first then raise exception 'replay differs: % vs %', replay, first; end if;
  -- A new scan of the same pass: already checked in, with who and when.
  result := public.scan_check_in((select token from tokens where who = 'asha'), gen_random_uuid(), event, 'typed');
  if result ->> 'result' <> 'already_checked_in' or result #>> '{attendance,by}' <> 'Gate Volunteer' then
    raise exception 'duplicate: %', result; end if;
  for i in 1..20 loop
    result := public.scan_check_in((select token from tokens where who = 'dev'), gen_random_uuid(), event);
    if (result ->> 'day_no')::int <> 2 then raise exception 'Misfiled on run %: %', i, result; end if;
  end loop;

  -- Every failure verdict.
  result := public.scan_check_in((select token from tokens where who = 'asha_old'), gen_random_uuid(), event);
  if result ->> 'result' <> 'revoked_token' then raise exception 'revoked: %', result; end if;
  result := public.scan_check_in('NOT-A-PASS', gen_random_uuid(), event);
  if result ->> 'result' <> 'invalid_token' then raise exception 'invalid: %', result; end if;
  result := public.scan_check_in('0000000000000000000000000Z', gen_random_uuid(), event);
  if result ->> 'result' <> 'invalid_token' then raise exception 'unknown: %', result; end if;
  result := public.scan_check_in((select token from tokens where who = 'bala'), gen_random_uuid(), event);
  if result ->> 'result' <> 'not_approved' or result ? 'participant' then raise exception 'not approved: %', result; end if;
  result := public.scan_check_in((select token from tokens where who = 'chen'), gen_random_uuid(), event);
  if result ->> 'result' <> 'wrong_event' or result ->> 'message' <> 'This pass is for Other Fest.'
    or result::text like '%Chen%' then raise exception 'wrong event: %', result; end if;
  begin
    perform public.scan_check_in((select token from tokens where who = 'asha'), scan_id, event, 'manual');
    raise exception 'Manual method accepted from scanner';
  exception when insufficient_privilege then null; end;

  if (select count(*) from public.attendance) <> 0 then raise exception 'Volunteer can read attendance'; end if;
  if (select count(*) from public.scan_events) <> 0 then raise exception 'Volunteer can read scan events'; end if;
  if jsonb_array_length(public.my_recent_scans(event, 5)) <> 5 then raise exception 'recent scans limit'; end if;
  if (public.current_day_info(event) ->> 'day_no')::int <> 2
    or public.current_day_info(event) -> 'force_open_days' <> '[1]' then raise exception 'day info: %', public.current_day_info(event); end if;
end;
$$;

-- Another volunteer cannot replay someone else's scan id.
select set_config('request.jwt.claim.sub', '97000000-0000-4000-8000-000000000003', true);
do $$
declare
  result jsonb;
begin
  result := public.scan_check_in((select token from tokens where who = 'chen'), gen_random_uuid(), '97000000-0000-4000-8000-0000000000e2');
  if result ->> 'result' <> 'outside_window' or result ->> 'next_opens_at' is null then raise exception 'outside window: %', result; end if;
end;
$$;

-- Admin desk with MFA: manual mark needs a note; void then re-scan creates a new row.
select set_config('request.jwt.claim.sub', '97000000-0000-4000-8000-000000000001', true);
select set_config('request.jwt.claims', '{"aal":"aal2"}', true);
do $$
declare
  event uuid := '97000000-0000-4000-8000-0000000000e1';
  asha uuid := '97000000-0000-4000-8000-00000000000a';
  attendance_id uuid;
  result jsonb;
begin
  begin perform public.admin_manual_mark(asha, 1, '  '); raise exception 'Mark without note';
    exception when invalid_parameter_value then null; end;
  begin perform public.admin_manual_mark(asha, 3, 'Phone died'); raise exception 'Marked a future day';
    exception when invalid_parameter_value then null; end;
  begin perform public.admin_manual_mark('97000000-0000-4000-8000-00000000000b', 1, 'Walk-in'); raise exception 'Marked unapproved';
    exception when sqlstate 'PT409' then null; end;
  result := public.admin_manual_mark(asha, 1, 'Phone died on day 1');
  if result ->> 'result' <> 'checked_in' then raise exception 'manual: %', result; end if;
  if public.admin_manual_mark(asha, 2, 'Again') ->> 'result' <> 'already_checked_in' then raise exception 'manual duplicate'; end if;
  if not exists (select 1 from public.audit_logs where action = 'attendance.manual_mark' and reason = 'Phone died on day 1') then
    raise exception 'Manual mark not audited'; end if;

  select id into attendance_id from public.attendance where participant_id = asha and day_no = 2 and voided_at is null;
  begin perform public.admin_void_attendance(attendance_id, ''); raise exception 'Void without reason';
    exception when invalid_parameter_value then null; end;
  perform public.admin_void_attendance(attendance_id, 'Scanned the wrong person');
  if jsonb_array_length(public.admin_participant_attendance(asha)) <> 3 then raise exception 'profile attendance days'; end if;

  -- Stale force_open banner source; clearing it via the override RPC.
  if (public.admin_day_overrides(event) ->> 'live_day')::int <> 2
    or not (public.admin_day_overrides(event) -> 'days' -> 0 ->> 'force_open')::boolean then raise exception 'day overrides'; end if;
  perform public.admin_set_day_override(event, 1, 'none');
  if public.current_day_info(event) -> 'force_open_days' <> '[]' then raise exception 'override not cleared'; end if;
  perform public.admin_set_day_override(event, 2, 'force_closed');
end;
$$;

select set_config('request.jwt.claim.sub', '97000000-0000-4000-8000-000000000002', true);
select set_config('request.jwt.claims', '{"aal":"aal1"}', true);
do $$
declare
  event uuid := '97000000-0000-4000-8000-0000000000e1';
  result jsonb;
begin
  result := public.scan_check_in((select token from tokens where who = 'asha'), gen_random_uuid(), event);
  if result ->> 'result' <> 'outside_window' then raise exception 'force_closed ignored: %', result; end if;
end;
$$;
select set_config('request.jwt.claim.sub', '97000000-0000-4000-8000-000000000001', true);
select set_config('request.jwt.claims', '{"aal":"aal2"}', true);
select public.admin_set_day_override('97000000-0000-4000-8000-0000000000e1', 2, 'none');
select set_config('request.jwt.claim.sub', '97000000-0000-4000-8000-000000000002', true);
select set_config('request.jwt.claims', '{"aal":"aal1"}', true);
do $$
declare
  result jsonb;
begin
  -- After the void, a re-scan records a NEW row for day 2.
  result := public.scan_check_in((select token from tokens where who = 'asha'), gen_random_uuid(), '97000000-0000-4000-8000-0000000000e1');
  if result ->> 'result' <> 'checked_in' then raise exception 'rescan after void: %', result; end if;
end;
$$;

reset role;
do $$
begin
  if (select count(*) from public.attendance where participant_id = '97000000-0000-4000-8000-00000000000a' and day_no = 2) <> 2
    or (select count(*) from public.attendance where participant_id = '97000000-0000-4000-8000-00000000000a' and day_no = 2 and voided_at is null) <> 1 then
    raise exception 'void/rescan rows wrong';
  end if;
  if exists (select 1 from public.scan_events where result is null) then raise exception 'Unfinished scan_events row'; end if;
  if (select count(*) from public.attendance where participant_id = '97000000-0000-4000-8000-00000000000d') <> 1 then
    raise exception 'Repeated scans wrote extra rows'; end if;
  -- Closed events refuse scans.
  update public.events set status = 'closed' where id = '97000000-0000-4000-8000-0000000000e1';
end;
$$;
set local role authenticated;
do $$
declare
  result jsonb;
begin
  result := public.scan_check_in((select token from tokens where who = 'dev'), gen_random_uuid(), '97000000-0000-4000-8000-0000000000e1');
  if result ->> 'result' <> 'event_closed' then raise exception 'closed event: %', result; end if;
end;
$$;

rollback;
