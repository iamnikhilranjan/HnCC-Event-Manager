-- M3: list and search, profile, audited edits, status changes with count confirmation, manual add.
begin;

insert into auth.users (id) values
 ('97000000-0000-4000-8000-000000000001'), ('97000000-0000-4000-8000-000000000002');
insert into public.profiles (id, full_name, role) values
 ('97000000-0000-4000-8000-000000000001', 'Test Admin', 'admin'),
 ('97000000-0000-4000-8000-000000000002', 'Test Volunteer', 'volunteer');
insert into public.events (id, name, slug, code_prefix, total_days, min_days_for_certificate, identity_field, status, next_participant_seq,
  csv_mapping)
values ('97000000-0000-4000-8000-000000000003', 'Manage Fixture', 'manage-fixture', 'MAN', 1, 1, 'roll_no', 'draft', 4,
  '[{"header":"Size","field":"extra","key":"t_shirt_size","label":"T-shirt size","showOnScan":false,"includeInExports":true}]');
insert into public.sessions (id, event_id, name, normalized_name) values
 ('97000000-0000-4000-8000-000000000020', '97000000-0000-4000-8000-000000000003', 'Python', 'python'),
 ('97000000-0000-4000-8000-000000000021', '97000000-0000-4000-8000-000000000003', 'Java', 'java');
insert into public.participants (id, event_id, participant_code, name, email, roll_no, branch, contact_number) values
 ('97000000-0000-4000-8000-000000000010', '97000000-0000-4000-8000-000000000003', 'MAN-0001', 'Aarav 100% Sharma', 'aarav@example.invalid', 'R1', 'CSE', '9876543210'),
 ('97000000-0000-4000-8000-000000000011', '97000000-0000-4000-8000-000000000003', 'MAN-0002', 'Riya Das', 'riya@example.invalid', 'R2', 'ECE', null),
 ('97000000-0000-4000-8000-000000000012', '97000000-0000-4000-8000-000000000003', 'MAN-0003', 'Kabir Rao', 'kabir@example.invalid', 'R3', 'CSE', null);
insert into public.participant_sessions values
 ('97000000-0000-4000-8000-000000000010', '97000000-0000-4000-8000-000000000020'),
 ('97000000-0000-4000-8000-000000000011', '97000000-0000-4000-8000-000000000021');

select set_config('test.event', '97000000-0000-4000-8000-000000000003', true);
set local role authenticated;

-- Volunteers and admins without MFA are refused everywhere.
select set_config('request.jwt.claim.sub', '97000000-0000-4000-8000-000000000002', true);
select set_config('request.jwt.claims', '{"aal":"aal2"}', true);
do $$
declare
  event uuid := current_setting('test.event')::uuid;
begin
  begin perform public.admin_participants(event); raise exception 'list'; exception when insufficient_privilege then null; end;
  begin perform public.admin_participant_ids(event); raise exception 'ids'; exception when insufficient_privilege then null; end;
  begin perform public.admin_participant_profile('97000000-0000-4000-8000-000000000010'); raise exception 'profile';
    exception when insufficient_privilege then null; end;
  begin perform public.admin_update_participant('97000000-0000-4000-8000-000000000010', '{"name":"X"}'); raise exception 'update';
    exception when insufficient_privilege then null; end;
  begin perform public.admin_set_participant_status(event, array['97000000-0000-4000-8000-000000000010'::uuid], 'reject', 1, 'x');
    raise exception 'status'; exception when insufficient_privilege then null; end;
  begin perform public.admin_add_participant(event, '{"name":"X","email":"x@example.invalid","roll_no":"X1"}');
    raise exception 'add'; exception when insufficient_privilege then null; end;
end;
$$;
select set_config('request.jwt.claim.sub', '97000000-0000-4000-8000-000000000001', true);
select set_config('request.jwt.claims', '{"aal":"aal1"}', true);
do $$
begin
  perform public.admin_participants(current_setting('test.event')::uuid);
  raise exception 'Admin without MFA listed participants';
exception when insufficient_privilege then null;
end;
$$;

select set_config('request.jwt.claims', '{"aal":"aal2"}', true);
do $$
declare
  event uuid := current_setting('test.event')::uuid;
  list jsonb;
begin
  list := public.admin_participants(event);
  if (list ->> 'total')::int <> 3 or list #>> '{rows,0,participant_code}' <> 'MAN-0001'
    or list #>> '{rows,0,sessions,0}' <> 'Python' or list #>> '{status_counts,imported}' <> '3' then
    raise exception 'Unexpected list %', list;
  end if;
  -- search by name, code, roll, email and phone digits; LIKE wildcards are literal
  if (public.admin_participants(event, 'riya') ->> 'total') <> '1'
    or (public.admin_participants(event, 'man-0003') ->> 'total') <> '1'
    or (public.admin_participants(event, 'r2') ->> 'total') <> '1'
    or (public.admin_participants(event, '+91 98765 43210') ->> 'total') <> '1'
    or (public.admin_participants(event, '100%') ->> 'total') <> '1'
    or (public.admin_participants(event, '%') ->> 'total') <> '1'
    or (public.admin_participants(event, '_') ->> 'total') <> '0' then
    raise exception 'Search returned wrong results';
  end if;
  -- filters combine
  if (public.admin_participants(event, null, null, null, 'CSE') ->> 'total') <> '2'
    or (public.admin_participants(event, null, null, '97000000-0000-4000-8000-000000000020', 'CSE') ->> 'total') <> '1'
    or (public.admin_participants(event, 'kabir', null, '97000000-0000-4000-8000-000000000020') ->> 'total') <> '0'
    or (select count(*) from public.admin_participant_ids(event, null, null, null, 'CSE')) <> 2 then
    raise exception 'Filters do not combine';
  end if;
end;
$$;

-- Edits are normalised and audited with before and after values.
do $$
declare
  changed jsonb;
begin
  changed := public.admin_update_participant('97000000-0000-4000-8000-000000000011',
    '{"name":"  Riya   D''Souza ","email":"RIYA.D@Example.invalid","contact_number":"+91 98765 00000",
      "extra":{"t_shirt_size":"M"},"session_ids":["97000000-0000-4000-8000-000000000020","97000000-0000-4000-8000-000000000021"]}',
    'Typo reported by participant');
  if changed ->> 'name' <> 'Riya D''Souza' or changed ->> 'email' <> 'riya.d@example.invalid'
    or changed ->> 'contact_number' <> '9876500000' or changed -> 'sessions' <> '["Java", "Python"]'
    or changed ? 'branch' then
    raise exception 'Unexpected change set %', changed;
  end if;
  if public.admin_update_participant('97000000-0000-4000-8000-000000000011', '{"name":"Riya D''Souza"}') <> '{}'::jsonb then
    raise exception 'A no-op edit should change nothing';
  end if;
  begin perform public.admin_update_participant('97000000-0000-4000-8000-000000000011', '{"roll_no":"r 1"}');
    raise exception 'Duplicate roll accepted'; exception when unique_violation then null; end;
  begin perform public.admin_update_participant('97000000-0000-4000-8000-000000000011', '{"roll_no":""}');
    raise exception 'Empty roll accepted'; exception when invalid_parameter_value then null; end;
  begin perform public.admin_update_participant('97000000-0000-4000-8000-000000000011', '{"contact_number":"12345"}');
    raise exception 'Bad phone accepted'; exception when invalid_parameter_value then null; end;
  begin perform public.admin_update_participant('97000000-0000-4000-8000-000000000011', '{"status":"approved"}');
    raise exception 'Status edited directly'; exception when invalid_parameter_value then null; end;
  begin perform public.admin_update_participant('97000000-0000-4000-8000-000000000011',
      '{"session_ids":["97000000-0000-4000-8000-0000000000ff"]}');
    raise exception 'Foreign session accepted'; exception when invalid_parameter_value then null; end;
end;
$$;

-- Status changes: approve needs an open event, counts must match, reasons for reject/withdraw.
do $$
declare
  event uuid := current_setting('test.event')::uuid;
  everyone uuid[] := array(select id from public.participants where event_id = current_setting('test.event')::uuid);
begin
  begin perform public.admin_set_participant_status(event, everyone, 'approve', 3);
    raise exception 'Approved in a draft event'; exception when sqlstate 'PT409' then null; end;
  begin perform public.admin_set_participant_status(event, everyone, 'reject', 1);
    raise exception 'Reject without reason'; exception when invalid_parameter_value then null; end;
  if public.admin_set_participant_status(event, array['97000000-0000-4000-8000-000000000012'::uuid], 'withdraw', 1, 'Cannot attend') <> 1 then
    raise exception 'Withdraw failed';
  end if;
end;
$$;
reset role;
update public.events set status = 'open' where id = current_setting('test.event')::uuid;
set local role authenticated;
do $$
declare
  event uuid := current_setting('test.event')::uuid;
  everyone uuid[] := array(select id from public.participants where event_id = current_setting('test.event')::uuid);
begin
  -- Only the two imported participants are approvable; a stale count of 3 is refused.
  begin perform public.admin_set_participant_status(event, everyone, 'approve', 3);
    raise exception 'Stale count accepted'; exception when sqlstate 'PT409' then null; end;
  if public.admin_set_participant_status(event, everyone, 'approve', 2) <> 2 then raise exception 'Approve failed'; end if;
  if public.admin_set_participant_status(event, everyone, 'reinstate', 1) <> 1 then raise exception 'Reinstate failed'; end if;
  if (public.admin_participants(event, null, array['approved']) ->> 'total') <> '2'
    or (public.admin_participants(event, null, array['imported']) ->> 'total') <> '1' then
    raise exception 'Status filter after changes is wrong';
  end if;
end;
$$;

-- Manual add: never a silent duplicate.
do $$
declare
  event uuid := current_setting('test.event')::uuid;
  result jsonb;
  profile jsonb;
begin
  result := public.admin_add_participant(event, '{"name":"Walk In","email":"new@example.invalid","roll_no":"r1"}');
  if result ->> 'code' <> 'duplicate' or result #>> '{matches,0,participant_code}' <> 'MAN-0001' then
    raise exception 'Identity duplicate not offered: %', result;
  end if;
  result := public.admin_add_participant(event, '{"name":"Sibling","email":"AARAV@example.invalid","roll_no":"R9"}');
  if result ->> 'code' <> 'shared_email' then raise exception 'Shared email not flagged: %', result; end if;
  result := public.admin_add_participant(event, '{"name":"Sibling","email":"AARAV@example.invalid","roll_no":"R9"}',
    '["97000000-0000-4000-8000-000000000021"]', true);
  if result ->> 'code' <> 'added' or result ->> 'participant_code' <> 'MAN-0004' then
    raise exception 'Add failed: %', result;
  end if;
  begin perform public.admin_add_participant(event, '{"name":"No Roll","email":"noroll@example.invalid"}');
    raise exception 'Missing roll accepted'; exception when invalid_parameter_value then null; end;

  profile := public.admin_participant_profile((result ->> 'id')::uuid);
  if profile #>> '{participant,source}' <> 'manual' or profile #>> '{participant,status}' <> 'imported'
    or profile #>> '{sessions,0,name}' <> 'Java' or profile #>> '{history,0,action}' <> 'participant.add' then
    raise exception 'Unexpected profile %', profile;
  end if;
  profile := public.admin_participant_profile('97000000-0000-4000-8000-000000000011');
  if jsonb_array_length(profile -> 'history') <> 2 or profile #>> '{history,1,action}' <> 'participant.update'
    or profile #>> '{history,1,before,name}' <> 'Riya Das' or profile #>> '{history,1,reason}' <> 'Typo reported by participant'
    or profile #>> '{extra_fields,0,label}' <> 'T-shirt size' or profile #>> '{participant,approved_by_name}' <> 'Test Admin' then
    raise exception 'Unexpected history %', profile;
  end if;
end;
$$;

reset role;
do $$
begin
  if (select next_participant_seq from public.events where id = current_setting('test.event')::uuid) <> 5
    or (select count(*) from public.audit_logs where action = 'participant.approve') <> 2 then
    raise exception 'Counter or audit entries wrong';
  end if;
end;
$$;
rollback;
