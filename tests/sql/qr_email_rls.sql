-- M4: QR send scope and count confirmation, worker claim/finish, token rotation, SES feedback, pass lookup.
begin;

insert into auth.users (id) values
 ('98000000-0000-4000-8000-000000000001'), ('98000000-0000-4000-8000-000000000002');
insert into public.profiles (id, full_name, role) values
 ('98000000-0000-4000-8000-000000000001', 'Test Admin', 'admin'),
 ('98000000-0000-4000-8000-000000000002', 'Test Volunteer', 'volunteer');
insert into public.events (id, name, slug, code_prefix, total_days, min_days_for_certificate, status, csv_mapping)
values ('98000000-0000-4000-8000-000000000003', 'Mail Fixture', 'mail-fixture', 'MAIL', 1, 1, 'draft',
  '[{"header":"Size","field":"extra","key":"t_shirt_size","label":"T-shirt size","showOnScan":false,"includeInExports":true}]');
insert into public.email_templates (event_id, kind, subject, body)
values ('98000000-0000-4000-8000-000000000003', 'qr_pass', 'Pass for {{event_name}}', 'Hi {{name}}');
insert into public.sessions (id, event_id, name, normalized_name) values
 ('98000000-0000-4000-8000-000000000020', '98000000-0000-4000-8000-000000000003', 'Python', 'python');
insert into public.participants (id, event_id, participant_code, name, email, roll_no, status, email_bad) values
 ('98000000-0000-4000-8000-00000000000a', '98000000-0000-4000-8000-000000000003', 'MAIL-0001', 'Imported A', 'a@example.invalid', 'A', 'imported', false),
 ('98000000-0000-4000-8000-00000000000b', '98000000-0000-4000-8000-000000000003', 'MAIL-0002', 'Approved B', 'b@example.invalid', 'B', 'approved', false),
 ('98000000-0000-4000-8000-00000000000c', '98000000-0000-4000-8000-000000000003', 'MAIL-0003', 'Rejected C', 'c@example.invalid', 'C', 'rejected', false),
 ('98000000-0000-4000-8000-00000000000d', '98000000-0000-4000-8000-000000000003', 'MAIL-0004', 'Bounced D', 'd@example.invalid', 'D', 'approved', true);
insert into public.participant_sessions values ('98000000-0000-4000-8000-00000000000b', '98000000-0000-4000-8000-000000000020');
select set_config('test.event', '98000000-0000-4000-8000-000000000003', true);

-- Volunteers, admins without MFA, and signed-in users calling worker steps are all refused.
set local role authenticated;
select set_config('request.jwt.claim.sub', '98000000-0000-4000-8000-000000000002', true);
select set_config('request.jwt.claims', '{"aal":"aal2"}', true);
do $$
declare
  event uuid := current_setting('test.event')::uuid;
begin
  begin perform public.admin_qr_send_counts(event); raise exception 'counts'; exception when insufficient_privilege then null; end;
  begin perform public.admin_send_qr(event, 'everyone', 1); raise exception 'send'; exception when insufficient_privilege then null; end;
  begin perform public.admin_participant_email('98000000-0000-4000-8000-00000000000a'); raise exception 'email';
    exception when insufficient_privilege then null; end;
  begin perform public.email_claim_jobs(10); raise exception 'claim'; exception when insufficient_privilege then null; end;
  begin perform public.pass_lookup('x', 'y'); raise exception 'pass'; exception when insufficient_privilege then null; end;
  if exists (select 1 from public.email_jobs) then raise exception 'Volunteer read email jobs'; end if;
  begin perform 1 from public.qr_tokens; raise exception 'tokens readable'; exception when insufficient_privilege then null; end;
end;
$$;
select set_config('request.jwt.claim.sub', '98000000-0000-4000-8000-000000000001', true);
select set_config('request.jwt.claims', '{"aal":"aal1"}', true);
do $$
begin
  perform public.admin_send_qr(current_setting('test.event')::uuid, 'everyone', 2);
  raise exception 'Admin without MFA sent';
exception when insufficient_privilege then null;
end;
$$;

select set_config('request.jwt.claims', '{"aal":"aal2"}', true);
do $$
declare
  event uuid := current_setting('test.event')::uuid;
  preview jsonb;
begin
  begin perform public.admin_send_qr(event, 'no_qr', 2); raise exception 'Sent from a draft event';
    exception when sqlstate 'PT409' then null; end;
  preview := public.admin_qr_send_preview(event, 'no_qr');
  if (preview ->> 'count') <> '2' or preview #>> '{skipped,0,reason}' <> 'email_bad' or (preview ->> 'resends') <> '0' then
    raise exception 'Unexpected preview %', preview;
  end if;
  preview := public.admin_qr_send_preview(event, 'ids', array['98000000-0000-4000-8000-00000000000c'::uuid]);
  if (preview ->> 'count') <> '0' or preview #>> '{skipped,0,reason}' <> 'rejected' then
    raise exception 'Rejected participant not skipped: %', preview;
  end if;
  if (public.admin_qr_send_counts(event) ->> 'sandbox') <> 'true' then raise exception 'Sandbox flag missing'; end if;
end;
$$;

reset role;
update public.events set status = 'open' where id = current_setting('test.event')::uuid;
set local role authenticated;
do $$
declare
  event uuid := current_setting('test.event')::uuid;
  outcome jsonb;
begin
  begin perform public.admin_send_qr(event, 'no_qr', 3); raise exception 'Stale count accepted';
    exception when sqlstate 'PT409' then null; end;
  outcome := public.admin_send_qr(event, 'no_qr', 2);
  if outcome <> '{"queued": 2, "resends": 0, "approved": 1}'::jsonb then raise exception 'Unexpected send %', outcome; end if;
  -- Jobs in progress are not queued twice.
  if (public.admin_qr_send_preview(event, 'no_qr') ->> 'count') <> '0'
    or public.admin_qr_send_preview(event, 'ids', array['98000000-0000-4000-8000-00000000000a'::uuid]) #>> '{skipped,0,reason}' <> 'in_progress' then
    raise exception 'In-progress jobs offered again';
  end if;
  if (public.admin_qr_send_counts(event) #>> '{queue,queued}') <> '2' then raise exception 'Queue count wrong'; end if;
end;
$$;

-- Worker: claim issues one token per QR email, returns the render data, and the pass page resolves it.
reset role;
do $$
begin
  if (select status from public.participants where participant_code = 'MAIL-0001') <> 'approved'
    or (select count(*) from public.audit_logs where action = 'participant.approve') <> 1
    or (select after ->> 'queued' from public.audit_logs where action = 'email.send_qr') <> '2' then
    raise exception 'Approval or audit missing';
  end if;
end;
$$;
set local role service_role;
create temporary table claimed on commit drop as select value as job from jsonb_array_elements(public.email_claim_jobs(10));
do $$
declare
  a jsonb := (select job from claimed where job #>> '{participant,participant_code}' = 'MAIL-0001');
  b jsonb := (select job from claimed where job #>> '{participant,participant_code}' = 'MAIL-0002');
  pass jsonb;
begin
  if (select count(*) from claimed) <> 2 or a ->> 'token' !~ '^[0-9A-HJKMNP-TV-Z]{26}$'
    or a #>> '{template,subject}' <> 'Pass for {{event_name}}' or b #>> '{participant,sessions,0}' <> 'Python'
    or a ->> 'to' <> 'a@example.invalid' or a #>> '{event,name}' <> 'Mail Fixture' then
    raise exception 'Unexpected claim %', a;
  end if;
  if (select count(*) from public.email_jobs where state = 'sending') <> 2
    or (select count(*) from public.qr_tokens where revoked_at is null) <> 2 or jsonb_array_length(public.email_claim_jobs(10)) <> 0 then
    raise exception 'Claim did not lock jobs or issue tokens';
  end if;
  pass := public.pass_lookup(a ->> 'token', 'client-1');
  if pass ->> 'status' <> 'valid' or pass ->> 'name' <> 'Imported A' or pass ? 'email' then
    raise exception 'Unexpected pass %', pass;
  end if;
  -- typed with dashes, lower case, and Crockford look-alikes still resolves
  if public.pass_lookup(lower(regexp_replace(a ->> 'token', '(....)', '\1-', 'g')), 'client-1') ->> 'status' <> 'valid'
    or public.pass_lookup('0000000000000000000000000', 'client-1') ->> 'status' <> 'invalid' then
    raise exception 'Token normalisation failed';
  end if;
  perform public.email_finish_job((a ->> 'job_id')::uuid, 'sent', 'ses-a-1');
  perform public.email_finish_job((b ->> 'job_id')::uuid, 'retry', null, 'Throttled');
  if (select state from public.email_jobs where id = (b ->> 'job_id')::uuid) <> 'queued'
    or (select next_attempt_at from public.email_jobs where id = (b ->> 'job_id')::uuid) <= now()
    or public.pass_lookup(b ->> 'token', 'client-1') ->> 'status' <> 'replaced' then
    raise exception 'Retry did not back off or revoke the unsent token';
  end if;
  perform set_config('test.token_a', a ->> 'token', true);
end;
$$;

-- Resend: a new token replaces the old one, which stops working.
set local role authenticated;
do $$
begin
  if public.admin_send_qr(current_setting('test.event')::uuid, 'ids', 1, array['98000000-0000-4000-8000-00000000000a'::uuid])
      <> '{"queued": 1, "resends": 1, "approved": 0}'::jsonb then
    raise exception 'Resend not marked';
  end if;
end;
$$;
set local role service_role;
do $$
declare
  claimed jsonb := public.email_claim_jobs(10);
begin
  if jsonb_array_length(claimed) <> 1 or claimed #>> '{0,participant,participant_code}' <> 'MAIL-0001' then
    raise exception 'Backed-off job claimed early: %', claimed;
  end if;
  if public.pass_lookup(current_setting('test.token_a'), 'client-2') ->> 'status' <> 'replaced'
    or public.pass_lookup(claimed #>> '{0,token}', 'client-2') ->> 'status' <> 'valid' then
    raise exception 'Old QR still valid after resend';
  end if;
  perform public.email_finish_job((claimed #>> '{0,job_id}')::uuid, 'sent', 'ses-a-2');
  perform public.email_record_feedback('ses-a-1', 'Delivery');
  perform public.email_record_feedback('ses-a-2', 'Bounce', 'Permanent');
  perform public.email_record_feedback('unknown', 'Delivery');
  -- the rate limit applies per client
  for i in 1..40 loop perform public.pass_lookup('x', 'flood'); end loop;
  if public.pass_lookup('x', 'flood') ->> 'status' <> 'rate_limited' then raise exception 'No rate limit'; end if;
end;
$$;

reset role;
do $$
begin
  if (select state from public.email_jobs where ses_message_id = 'ses-a-1') <> 'delivered'
    or (select state from public.email_jobs where ses_message_id = 'ses-a-2') <> 'bounced'
    or not (select email_bad from public.participants where participant_code = 'MAIL-0001') then
    raise exception 'SES feedback not recorded';
  end if;
  -- Final failure after five attempts; a rejected participant's queued job is cancelled on claim.
  update public.email_jobs set attempts = 4, next_attempt_at = now() where participant_id = '98000000-0000-4000-8000-00000000000b';
end;
$$;
set local role service_role;
do $$
declare
  claimed jsonb := public.email_claim_jobs(10);
begin
  perform public.email_finish_job((claimed #>> '{0,job_id}')::uuid, 'retry', null, 'Still throttled');
  if (select state from public.email_jobs where participant_id = '98000000-0000-4000-8000-00000000000b') <> 'failed' then
    raise exception 'Fifth attempt should fail the job';
  end if;
end;
$$;
set local role authenticated;
do $$
declare
  event uuid := current_setting('test.event')::uuid;
begin
  if (public.admin_qr_send_preview(event, 'failed') ->> 'count') <> '1'
    or (public.admin_qr_send_counts(event) ->> 'failed') <> '1' then
    raise exception 'Failed filter wrong';
  end if;
  perform public.admin_send_qr(event, 'failed', 1);
  if public.admin_participant_email('98000000-0000-4000-8000-00000000000b') #>> '{jobs,0,state}' <> 'queued' then
    raise exception 'Profile email history wrong';
  end if;
end;
$$;
reset role;
update public.participants set status = 'withdrawn' where participant_code = 'MAIL-0002';
set local role service_role;
do $$
begin
  if jsonb_array_length(public.email_claim_jobs(10)) <> 0 then raise exception 'Withdrawn participant claimed'; end if;
  if (select state from public.email_jobs where participant_id = '98000000-0000-4000-8000-00000000000b'
        order by created_at desc, attempts limit 1) <> 'cancelled' then
    raise exception 'Withdrawn participant job not cancelled';
  end if;
end;
$$;

-- Email text: unknown tokens are refused, known and extra tokens accepted.
set local role authenticated;
do $$
declare
  event uuid := current_setting('test.event')::uuid;
begin
  begin perform public.admin_save_email_template(event, 'qr_pass', 'Hi', 'Hello {{nmae}}');
    raise exception 'Unknown token saved'; exception when invalid_parameter_value then null; end;
  begin perform public.admin_save_email_template(event, 'qr_pass', 'Hi', 'Size {{extra.shoe}}');
    raise exception 'Unknown extra saved'; exception when invalid_parameter_value then null; end;
  if not public.admin_save_email_template(event, 'qr_pass', 'Your pass for {{ event_name }}',
      'Hi {{name}}, size {{extra.t_shirt_size}}, open {{pass_link}}') then
    raise exception 'Valid template refused';
  end if;
end;
$$;
rollback;
