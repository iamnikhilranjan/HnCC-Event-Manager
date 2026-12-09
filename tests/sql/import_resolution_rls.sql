-- Import decisions (update, merge, possible duplicate), session aliases, rollback and history.
begin;

insert into auth.users (id) values
 ('96000000-0000-4000-8000-000000000001'), ('96000000-0000-4000-8000-000000000002');
insert into public.profiles (id, full_name, role) values
 ('96000000-0000-4000-8000-000000000001', 'Test Admin', 'admin'),
 ('96000000-0000-4000-8000-000000000002', 'Test Volunteer', 'volunteer');
insert into public.events (id, name, slug, code_prefix, total_days, min_days_for_certificate, csv_mapping, identity_field)
values ('96000000-0000-4000-8000-000000000003', 'Resolution Fixture', 'resolution-fixture', 'RES', 1, 1,
  '[{"header":"Name","field":"name"},{"header":"Email","field":"email"},{"header":"Roll","field":"roll_no"},{"header":"Topics","field":"sessions","splitSessions":true}]',
  'roll_no');
insert into public.participants (id, event_id, participant_code, name, email, roll_no, branch, created_at) values
 ('96000000-0000-4000-8000-000000000010', '96000000-0000-4000-8000-000000000003', 'RES-0001', 'Old Name', 'old@example.invalid', 'R1', 'CSE', now() - interval '1 hour');
insert into public.sessions (id, event_id, name, normalized_name) values
 ('96000000-0000-4000-8000-000000000020', '96000000-0000-4000-8000-000000000003', 'C++', 'c++');
insert into public.participant_sessions values ('96000000-0000-4000-8000-000000000010', '96000000-0000-4000-8000-000000000020');
update public.events set next_participant_seq = 2 where id = '96000000-0000-4000-8000-000000000003';

select set_config('test.event', '96000000-0000-4000-8000-000000000003', true);
select set_config('test.admin', '96000000-0000-4000-8000-000000000001', true);
select set_config('test.volunteer', '96000000-0000-4000-8000-000000000002', true);

set local role service_role;
select set_config('test.batch', public.stage_import(
  current_setting('test.event')::uuid, current_setting('test.admin')::uuid,
  (select csv_mapping from public.events where id = current_setting('test.event')::uuid), 'roll_no', 'Asia/Kolkata',
  '[
    {"row":1,"state":"changed","match":"96000000-0000-4000-8000-000000000010","values":{"name":"New Name","email":"new@example.invalid","roll_no":"R1","extra":{}},"sessions":["Python"]},
    {"row":2,"state":"duplicate","values":{"name":"Twin A","email":"twin@example.invalid","roll_no":"T1","extra":{}},"sessions":["CPP"]},
    {"row":3,"state":"duplicate","values":{"name":"Twin A again","email":"twin@example.invalid","roll_no":"T1","extra":{}},"sessions":["Python","Go"]},
    {"row":4,"state":"possible_duplicate","values":{"name":"Shares Email","email":"new@example.invalid","roll_no":"S1","extra":{}},"sessions":[]},
    {"row":5,"state":"new","values":{"name":"Plain","email":"plain@example.invalid","roll_no":"P1","extra":{"tshirt":"M"}},"sessions":["c plus plus"]},
    {"row":6,"state":"unchanged","values":{"name":"Skip","email":"skip@example.invalid","roll_no":"U1","extra":{}},"sessions":[]}
  ]', 'resolution.csv', '{"rows":6}'
)::text, true);

set local role authenticated;
-- Volunteers and admins without a second factor are refused on every import RPC.
select set_config('request.jwt.claim.sub', current_setting('test.volunteer'), true);
select set_config('request.jwt.claims', '{"aal":"aal2"}', true);
do $$
begin
  begin perform public.import_commit(current_setting('test.batch')::uuid, '[{"row":5,"action":"import"}]');
    raise exception 'Volunteer committed'; exception when insufficient_privilege then null; end;
  begin perform public.import_rollback(current_setting('test.batch')::uuid);
    raise exception 'Volunteer rolled back'; exception when insufficient_privilege then null; end;
  begin perform public.admin_import_history(current_setting('test.event')::uuid);
    raise exception 'Volunteer read history'; exception when insufficient_privilege then null; end;
  if exists (select 1 from public.sessions) or exists (select 1 from public.session_aliases)
    or exists (select 1 from public.participant_sessions) then
    raise exception 'Volunteer read session data';
  end if;
end;
$$;
select set_config('request.jwt.claim.sub', current_setting('test.admin'), true);
select set_config('request.jwt.claims', '{"aal":"aal1"}', true);
do $$
begin
  perform public.import_commit(current_setting('test.batch')::uuid, '[{"row":5,"action":"import"}]');
  raise exception 'Admin without MFA committed';
exception when insufficient_privilege then null;
end;
$$;

select set_config('request.jwt.claims', '{"aal":"aal2"}', true);
do $$
declare
  batch uuid := current_setting('test.batch')::uuid;
  decisions jsonb := '[{"row":1,"action":"update"},{"row":2,"action":"import","merge":[3]},
    {"row":4,"action":"import"},{"row":5,"action":"import"}]';
  outcome jsonb;
begin
  if (select count(*) from public.sessions) <> 1 then raise exception 'Admin cannot read sessions'; end if;
  -- Rejected decisions: unchanged rows are not staged, changed rows cannot be imported as new,
  -- merged rows must belong to the same group and may not also be imported.
  begin perform public.import_commit(batch, '[{"row":6,"action":"import"}]');
    raise exception 'Unstaged row accepted'; exception when invalid_parameter_value then null; end;
  begin perform public.import_commit(batch, '[{"row":1,"action":"import"}]');
    raise exception 'Changed row imported as new'; exception when invalid_parameter_value then null; end;
  begin perform public.import_commit(batch, '[{"row":2,"action":"import","merge":[5]}]');
    raise exception 'Merged an unrelated row'; exception when invalid_parameter_value then null; end;
  begin perform public.import_commit(batch, '[{"row":2,"action":"import","merge":[3]},{"row":3,"action":"import"}]');
    raise exception 'Merged row imported twice'; exception when invalid_parameter_value then null; end;
  begin perform public.import_commit(batch, '[{"row":5,"action":"import"}]', '{"cplusplus":"96000000-0000-4000-8000-0000000000ff"}');
    raise exception 'Alias to unknown session'; exception when invalid_parameter_value then null; end;

  outcome := public.import_commit(batch, decisions, '{"cplusplus":"96000000-0000-4000-8000-000000000020","cpp":"96000000-0000-4000-8000-000000000020"}');
  if outcome <> '{"added":3,"updated":1}'::jsonb
    or public.import_commit(batch, decisions, '{}') <> outcome then
    raise exception 'Commit or retry returned %', outcome;
  end if;
  begin perform public.import_commit(batch, '[{"row":5,"action":"import"}]');
    raise exception 'Committed batch reused'; exception when sqlstate 'PT409' then null; end;

  if not (select can_undo from public.admin_import_history(current_setting('test.event')::uuid) where id = batch) then
    raise exception 'Latest import should be undoable';
  end if;
end;
$$;

reset role;
do $$
declare
  event uuid := current_setting('test.event')::uuid;
  updated public.participants%rowtype;
begin
  select * into updated from public.participants where id = '96000000-0000-4000-8000-000000000010';
  -- Only mapped columns change: branch is not in the mapping, so it stays.
  if updated.name <> 'New Name' or updated.email::text <> 'new@example.invalid' or updated.branch <> 'CSE'
    or updated.updated_at is null
    or (select array_agg(s.name order by s.name) from public.participant_sessions ps join public.sessions s on s.id = ps.session_id
        where ps.participant_id = updated.id) <> array['Python'] then
    raise exception 'Update applied incorrectly';
  end if;
  if (select array_agg(participant_code order by participant_code) from public.participants where event_id = event)
      <> array['RES-0001', 'RES-0002', 'RES-0003', 'RES-0004']
    -- merged twin: first row's details, sessions from both rows; CPP mapped to C++ by alias
    or (select array_agg(s.name order by s.name) from public.participants p
        join public.participant_sessions ps on ps.participant_id = p.id join public.sessions s on s.id = ps.session_id
        where p.name = 'Twin A') <> array['C++', 'Go', 'Python']
    or (select count(*) from public.participants where email = 'new@example.invalid') <> 2
    or (select s.name from public.participants p join public.participant_sessions ps on ps.participant_id = p.id
        join public.sessions s on s.id = ps.session_id where p.name = 'Plain') <> 'C++'
    or (select extra ->> 'tshirt' from public.participants where name = 'Plain') <> 'M'
    or (select array_agg(alias_key order by alias_key) from public.session_aliases where event_id = event) <> array['cplusplus', 'cpp']
    or (select count(*) from public.sessions where event_id = event) <> 3
    or (select after ->> 'skipped' from public.audit_logs where action = 'import.commit' and entity_id = current_setting('test.batch')) <> '2'
    or (select count(*) from public.import_rows where batch_id = current_setting('test.batch')::uuid) <> 0 then
    raise exception 'Commit produced the wrong participants, sessions or audit entry';
  end if;
end;
$$;

-- A second review that goes stale: a participant registered after staging blocks the commit.
set local role service_role;
select set_config('test.batch2', public.stage_import(
  current_setting('test.event')::uuid, current_setting('test.admin')::uuid,
  (select csv_mapping from public.events where id = current_setting('test.event')::uuid), 'roll_no', 'Asia/Kolkata',
  '[{"row":1,"state":"new","values":{"name":"Late","email":"late@example.invalid","roll_no":"L1","extra":{}},"sessions":[]},
    {"row":2,"state":"new","values":{"name":"Later","email":"later@example.invalid","roll_no":"L2","extra":{}},"sessions":["Rust"]}]',
  'second.csv', '{"rows":2}'
)::text, true);
reset role;
update public.import_batches set created_at = now() - interval '1 minute' where id = current_setting('test.batch2')::uuid;
insert into public.participants (event_id, participant_code, name, email, roll_no)
  values (current_setting('test.event')::uuid, 'RES-0099', 'Walk-in', 'late@example.invalid', 'W1');

set local role authenticated;
do $$
declare
  batch uuid := current_setting('test.batch2')::uuid;
begin
  begin perform public.import_commit(batch, '[{"row":1,"action":"import"}]');
    raise exception 'Stale review committed'; exception when sqlstate 'PT409' then null; end;
  if (public.import_commit(batch, '[{"row":2,"action":"import"}]') ->> 'added') <> '1' then
    raise exception 'Unaffected row should commit';
  end if;
  -- The first import is no longer the latest, so it cannot be undone.
  begin perform public.import_rollback(current_setting('test.batch')::uuid);
    raise exception 'Older import undone'; exception when sqlstate 'PT409' then null; end;
  if (public.import_rollback(batch, 'Wrong file') ->> 'removed') <> '1'
    or (public.import_rollback(batch) ->> 'removed') <> '1' then
    raise exception 'Rollback or retry failed';
  end if;
end;
$$;

reset role;
do $$
declare
  event uuid := current_setting('test.event')::uuid;
begin
  if exists (select 1 from public.sessions where event_id = event and name = 'Rust')
    or exists (select 1 from public.participants where name = 'Later')
    -- RES-0099 (a walk-in) is still the highest code in use
    or (select next_participant_seq from public.events where id = event) <> 100
    or (select reason from public.audit_logs where action = 'import.rollback') <> 'Wrong file' then
    raise exception 'Second rollback left data behind';
  end if;
  delete from public.participants where participant_code = 'RES-0099';
end;
$$;

-- Now the first import is the latest again; approving one of its participants blocks the undo.
update public.participants set status = 'approved', approved_at = now() where name = 'Plain';
set local role authenticated;
do $$
begin
  if (select can_undo from public.admin_import_history(current_setting('test.event')::uuid)
      where id = current_setting('test.batch')::uuid) then
    raise exception 'History offers undo for an approved import';
  end if;
  begin perform public.import_rollback(current_setting('test.batch')::uuid);
    raise exception 'Approved import undone'; exception when sqlstate 'PT409' then null; end;
end;
$$;
reset role;
update public.participants set status = 'imported', approved_at = null where name = 'Plain';

set local role authenticated;
do $$
begin
  if public.import_rollback(current_setting('test.batch')::uuid) <> '{"removed":3,"restored":1}'::jsonb then
    raise exception 'First rollback returned the wrong counts';
  end if;
end;
$$;

reset role;
do $$
declare
  event uuid := current_setting('test.event')::uuid;
  restored public.participants%rowtype;
begin
  select * into restored from public.participants where id = '96000000-0000-4000-8000-000000000010';
  if restored.name <> 'Old Name' or restored.email::text <> 'old@example.invalid' or restored.updated_at is not null
    or (select array_agg(session_id) from public.participant_sessions where participant_id = restored.id)
      <> array['96000000-0000-4000-8000-000000000020'::uuid]
    or (select count(*) from public.participants where event_id = event) <> 1
    or (select count(*) from public.sessions where event_id = event) <> 1
    or exists (select 1 from public.session_aliases where event_id = event)
    or exists (select 1 from public.import_updates)
    or (select next_participant_seq from public.events where id = event) <> 2 then
    raise exception 'Rollback did not restore the previous state';
  end if;
end;
$$;

rollback;
