begin;

insert into auth.users (id) values
 ('95000000-0000-4000-8000-000000000001'), ('95000000-0000-4000-8000-000000000002');
insert into public.profiles (id, full_name, role) values
 ('95000000-0000-4000-8000-000000000001', 'Test Admin', 'admin'),
 ('95000000-0000-4000-8000-000000000002', 'Test Volunteer', 'volunteer');
insert into public.events (id, name, slug, code_prefix, total_days, min_days_for_certificate, csv_mapping, identity_field)
values ('95000000-0000-4000-8000-000000000003', 'Import Fixture', 'import-fixture', 'FIX', 1, 1, '[]', 'roll_no');

select set_config('test.event', '95000000-0000-4000-8000-000000000003', true);
select set_config('test.admin', '95000000-0000-4000-8000-000000000001', true);
select set_config('test.volunteer', '95000000-0000-4000-8000-000000000002', true);

set local role service_role;
select set_config('test.batch', public.stage_import(
  current_setting('test.event')::uuid, current_setting('test.admin')::uuid, '[]', 'roll_no', 'Asia/Kolkata',
  '[
    {"row":1,"state":"duplicate","values":{"name":"Aditi","email":"shared@example.invalid","roll_no":"A1","extra":{}},"sessions":["C Plus Plus"]},
    {"row":2,"state":"duplicate","values":{"name":"Anil","email":"shared@example.invalid","roll_no":"A2","extra":{}},"sessions":["c plus plus","Python"]},
    {"row":3,"state":"duplicate","values":{"name":"Duplicate","email":"other@example.invalid","roll_no":"A2","extra":{}},"sessions":[]},
    {"row":4,"state":"error","values":{},"sessions":[]}
  ]', 'fixture.csv', '{"rows":4}'
)::text, true);

set local role authenticated;
select set_config('request.jwt.claim.sub', current_setting('test.volunteer'), true);
select set_config('request.jwt.claims', '{"aal":"aal2"}', true);
do $$
begin
  perform public.import_commit(current_setting('test.batch')::uuid, '[{"row":1,"action":"import"}]');
  raise exception 'Volunteer committed a batch';
exception when insufficient_privilege then null;
end;
$$;

select set_config('request.jwt.claim.sub', current_setting('test.admin'), true);
do $$
begin
  perform public.stage_import(current_setting('test.event')::uuid, current_setting('test.admin')::uuid, '[]', 'roll_no', 'Asia/Kolkata', '[]', null, null);
  raise exception 'Admin could directly stage unvalidated data';
exception when insufficient_privilege then null;
end;
$$;

do $$
declare
  batch uuid := current_setting('test.batch')::uuid;
begin
  begin
    perform public.import_commit(batch, '[{"row":1,"action":"import"},{"row":4,"action":"import"}]');
    raise exception 'Invalid row committed';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.import_commit(batch, '[{"row":1,"action":"import"},{"row":2,"action":"import"},{"row":3,"action":"import"}]');
    raise exception 'Duplicate roll committed';
  exception when unique_violation then null;
  end;
  if public.import_commit(batch, '[{"row":1,"action":"import"},{"row":2,"action":"import"}]') ->> 'added' <> '2'
    or public.import_commit(batch, '[{"row":1,"action":"import"},{"row":2,"action":"import"}]') ->> 'added' <> '2' then
    raise exception 'Import or retry failed';
  end if;
end;
$$;

reset role;
do $$
declare
  event uuid := current_setting('test.event')::uuid;
begin
  if (select array_agg(participant_code order by participant_code) from public.participants where event_id = event)
    is distinct from array['FIX-0001', 'FIX-0002']
    or (select count(*) from public.sessions where event_id = event) <> 2
    or (select count(*) from public.participant_sessions where participant_id in
      (select id from public.participants where event_id = event)) <> 3
    or (select next_participant_seq from public.events where id = event) <> 3
    or (select count(*) from public.audit_logs where entity_id = current_setting('test.batch')) <> 1
  then
    raise exception 'Incorrect codes, sessions, counter or audit log';
  end if;
end;
$$;
rollback;
