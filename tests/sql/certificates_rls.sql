-- Certificates: admin only, finalise locks attendance, layout checks, generate → finish → issue → email,
-- resend / redo / revoke, and public verification (service role only, minimal fields).
begin;

insert into auth.users (id) values
 ('98000000-0000-4000-8000-000000000001'), ('98000000-0000-4000-8000-000000000002');
insert into public.profiles (id, full_name, role) values
 ('98000000-0000-4000-8000-000000000001', 'Test Admin', 'admin'),
 ('98000000-0000-4000-8000-000000000002', 'Test Volunteer', 'volunteer');
insert into public.events (id, name, slug, code_prefix, total_days, min_days_for_certificate, status)
values ('98000000-0000-4000-8000-000000000003', 'Cert Fixture', 'cert-fixture', 'CERT', 2, 1, 'open');
insert into public.event_days (event_id, day_no, opens_at, closes_at) values
 ('98000000-0000-4000-8000-000000000003', 1, now() - interval '2 days', now() - interval '2 days' + interval '2 hours'),
 ('98000000-0000-4000-8000-000000000003', 2, now() - interval '1 day', now() - interval '1 day' + interval '2 hours');
insert into public.participants (id, event_id, participant_code, name, email, roll_no, status, email_bad) values
 ('98000000-0000-4000-8000-00000000000a', '98000000-0000-4000-8000-000000000003', 'CERT-0001', 'Present A', 'a@example.invalid', 'A', 'approved', false),
 ('98000000-0000-4000-8000-00000000000b', '98000000-0000-4000-8000-000000000003', 'CERT-0002', 'Present B', 'b@example.invalid', 'B', 'approved', false),
 ('98000000-0000-4000-8000-00000000000c', '98000000-0000-4000-8000-000000000003', 'CERT-0003', 'Absent C', 'c@example.invalid', 'C', 'approved', false);
insert into public.attendance (event_id, participant_id, day_no, method, scanned_by) values
 ('98000000-0000-4000-8000-000000000003', '98000000-0000-4000-8000-00000000000a', 1, 'qr', '98000000-0000-4000-8000-000000000002'),
 ('98000000-0000-4000-8000-000000000003', '98000000-0000-4000-8000-00000000000b', 2, 'qr', '98000000-0000-4000-8000-000000000002');
select set_config('test.event', '98000000-0000-4000-8000-000000000003', true);

set local role authenticated;
select set_config('request.jwt.claims', '{"aal":"aal2"}', true);

-- A volunteer can call none of it, read none of it, and cannot verify directly.
select set_config('request.jwt.claim.sub', '98000000-0000-4000-8000-000000000002', true);
do $$
declare
  event uuid := current_setting('test.event')::uuid;
begin
  begin perform public.admin_certificate_list(event); raise exception 'list'; exception when insufficient_privilege then null; end;
  begin perform public.admin_finalise_attendance(event); raise exception 'finalise'; exception when insufficient_privilege then null; end;
  begin perform public.admin_cert_start_generation(event, 2); raise exception 'generate'; exception when insufficient_privilege then null; end;
  begin perform public.admin_cert_claim(event, 2); raise exception 'claim'; exception when insufficient_privilege then null; end;
  begin perform public.admin_cert_issue(event, 2); raise exception 'issue'; exception when insufficient_privilege then null; end;
  begin perform 1 from public.certificates; raise exception 'certificates readable'; exception when insufficient_privilege then null; end;
  begin perform 1 from public.certificate_templates; raise exception 'templates readable'; exception when insufficient_privilege then null; end;
  begin perform public.certificate_verify('HNCC-X', 'x'); raise exception 'verify'; exception when insufficient_privilege then null; end;
end;
$$;

select set_config('request.jwt.claim.sub', '98000000-0000-4000-8000-000000000001', true);
do $$
declare
  event uuid := current_setting('test.event')::uuid;
  claimed jsonb;
  item jsonb;
begin
  -- Finalising needs a closed event; once finalised, attendance is locked until reopened with a reason.
  begin perform public.admin_finalise_attendance(event); raise exception 'finalised while open';
  exception when sqlstate 'PT409' then null; end;
end;
$$;

reset role;
update public.events set status = 'closed' where id = current_setting('test.event')::uuid;
set local role authenticated;
do $$
declare
  event uuid := current_setting('test.event')::uuid;
begin
  begin perform public.admin_cert_start_generation(event, 2); raise exception 'generated before finalising';
  exception when sqlstate 'PT409' then null; end;
  perform public.admin_finalise_attendance(event);
  begin perform public.admin_reopen_attendance(event, ' '); raise exception 'reopen without reason';
  exception when invalid_parameter_value then null; end;

  -- Template path must be inside this event's folder; layout tokens must be known.
  begin perform public.admin_cert_start_generation(event, 2); raise exception 'generated without template';
  exception when sqlstate 'PT409' then null; end;
  begin perform public.admin_save_certificate_template(event, 'templates/other/x.pdf', 'application/pdf', 100, 'x.pdf');
    raise exception 'foreign path accepted';
  exception when invalid_parameter_value then null; end;
  perform public.admin_save_certificate_template(event, 'templates/' || event || '/t1.png', 'image/png', 1000, 'design.png');
  begin
    perform public.admin_save_certificate_layout(event, '{"mode":"A","elements":[{"id":"n","token":"{{nmae}}","box":[0.1,0.1,0.5,0.1]}]}');
    raise exception 'unknown token accepted';
  exception when invalid_parameter_value then null; end;
  if jsonb_array_length(public.admin_certificate_samples(event)) <> 3 then raise exception 'Three sample people'; end if;

  -- Generate: count must match the eligible people (A and B; C attended nothing).
  begin perform public.admin_cert_start_generation(event, 3); raise exception 'wrong count accepted';
  exception when sqlstate 'PT409' then null; end;
  if public.admin_cert_start_generation(event, 2) <> 2 then raise exception 'generate count'; end if;
end;
$$;

reset role;
do $$
declare
  event uuid := current_setting('test.event')::uuid;
begin
  if (select jsonb_array_length(layout -> 'elements') from public.certificate_templates where event_id = event) <> 5 then
    raise exception 'Default layout must be seeded';
  end if;
  if (select count(*) from public.certificates where event_id = event
      and ref_no ~ '^HNCC-CERT-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$') <> 2 then
    raise exception 'Reference format';
  end if;
end;
$$;

set local role authenticated;
do $$
declare
  event uuid := current_setting('test.event')::uuid;
  claimed jsonb := public.admin_cert_claim(current_setting('test.event')::uuid, 10);
  item jsonb;
begin
  if jsonb_array_length(claimed) <> 2 then raise exception 'claim %', claimed; end if;
  for item in select * from jsonb_array_elements(claimed) loop
    -- A path outside issued/<event>/<id>.pdf is ignored, so the certificate stays generating.
    perform public.admin_cert_finish((item ->> 'id')::uuid, 'issued/elsewhere.pdf', 10, null);
    perform public.admin_cert_finish((item ->> 'id')::uuid, 'issued/' || event || '/' || (item ->> 'id') || '.pdf', 1000, null);
  end loop;
  begin perform public.admin_cert_issue(event, 1); raise exception 'issue count'; exception when sqlstate 'PT409' then null; end;
  if public.admin_cert_issue(event, 2) <> 2 then raise exception 'issue'; end if;
end;
$$;

-- Finalised attendance is locked for everyone, whatever the path.
reset role;
do $$
declare
  event uuid := current_setting('test.event')::uuid;
begin
  if (select count(*) from public.certificates where event_id = event and status = 'issued'
      and file_path = 'issued/' || event || '/' || id || '.pdf') <> 2 then
    raise exception 'Finish must store the expected path';
  end if;
  if (select count(*) from public.email_jobs where kind = 'certificate' and event_id = event) <> 2
    or not exists (select 1 from public.audit_logs where action = 'certificate.issue') then
    raise exception 'Issue must queue one email per certificate and be audited';
  end if;
  begin
    insert into public.attendance (event_id, participant_id, day_no, method, scanned_by)
    values (event, '98000000-0000-4000-8000-00000000000c', 1, 'manual', '98000000-0000-4000-8000-000000000002');
    raise exception 'attendance not locked';
  exception when sqlstate 'PT409' then null; end;
  perform set_config('test.a', (select id::text from public.certificates where participant_id = '98000000-0000-4000-8000-00000000000a'), true);
  perform set_config('test.b', (select id::text from public.certificates where participant_id = '98000000-0000-4000-8000-00000000000b'), true);
  perform set_config('test.a_ref', (select ref_no from public.certificates where participant_id = '98000000-0000-4000-8000-00000000000a'), true);
  perform set_config('test.b_ref', (select ref_no from public.certificates where participant_id = '98000000-0000-4000-8000-00000000000b'), true);
end;
$$;

-- Worker: certificate jobs carry the file and reference.
set local role service_role;
do $$
declare
  jobs jsonb := public.email_claim_jobs(10);
  job jsonb;
begin
  if jsonb_array_length(jobs) <> 2 then raise exception 'claim count %', jsonb_array_length(jobs); end if;
  for job in select * from jsonb_array_elements(jobs) loop
    if job ->> 'kind' <> 'certificate' or job -> 'certificate' ->> 'file_path' !~ '^issued/' or job -> 'certificate' ->> 'ref_no' !~ '^HNCC-' then
      raise exception 'Certificate job: %', job;
    end if;
  end loop;
end;
$$;
reset role;
update public.email_jobs set state = 'sent' where kind = 'certificate';

-- Resend, redo, revoke; verification shows the right status and nothing more.
set local role authenticated;
do $$
begin
  perform public.admin_cert_action(current_setting('test.a')::uuid, 'resend');
  begin perform public.admin_cert_action(current_setting('test.b')::uuid, 'revoke', ''); raise exception 'revoke without reason';
  exception when invalid_parameter_value then null; end;
  perform public.admin_cert_action(current_setting('test.b')::uuid, 'revoke', 'Duplicate registration');
  perform public.admin_cert_action(current_setting('test.a')::uuid, 'redo');
end;
$$;

reset role;
do $$
declare
  a uuid := current_setting('test.a')::uuid;
begin
  if (select count(*) from public.email_jobs where ref_id = a) <> 2 then raise exception 'Resend must add a job'; end if;
  if (select status from public.certificates where id = a) <> 'superseded'
    or (select count(*) from public.certificates where participant_id = '98000000-0000-4000-8000-00000000000a' and status = 'queued') <> 1 then
    raise exception 'Redo must supersede and queue a new certificate';
  end if;
  perform set_config('test.new_ref', (select ref_no from public.certificates
    where participant_id = '98000000-0000-4000-8000-00000000000a' and status = 'queued'), true);
end;
$$;

set local role service_role;
do $$
declare
  result jsonb;
  new_ref text := current_setting('test.new_ref');
begin
  result := public.certificate_verify(lower(current_setting('test.a_ref')), 'test-client');
  if result ->> 'status' <> 'superseded' then raise exception 'Superseded: %', result; end if;
  result := public.certificate_verify(current_setting('test.b_ref'), 'test-client');
  if result ->> 'status' <> 'revoked' or result ->> 'name' <> 'Present B' then raise exception 'Revoked: %', result; end if;
  if (select array_agg(key order by key) from jsonb_object_keys(result) key) <> array['event', 'issue_date', 'name', 'status'] then
    raise exception 'Verify must return only status, name, event and issue date: %', result;
  end if;
  if public.certificate_verify(new_ref, 'test-client') ->> 'status' <> 'not_found' then
    raise exception 'A certificate that is not issued yet must not verify';
  end if;
  if public.certificate_verify('HNCC-CERT-0000-0000', 'test-client') ->> 'status' <> 'not_found' then raise exception 'Unknown ref'; end if;
  for i in 1..20 loop perform public.certificate_verify('x', 'busy-client'); end loop;
  if public.certificate_verify('x', 'busy-client') ->> 'status' <> 'rate_limited' then raise exception 'Rate limit'; end if;
end;
$$;

rollback;
