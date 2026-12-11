-- Announcements: admin only, filters by session and attendance, count confirmation, worker claim.
begin;

insert into auth.users (id) values
 ('97000000-0000-4000-8000-000000000001'), ('97000000-0000-4000-8000-000000000002');
insert into public.profiles (id, full_name, role) values
 ('97000000-0000-4000-8000-000000000001', 'Test Admin', 'admin'),
 ('97000000-0000-4000-8000-000000000002', 'Test Volunteer', 'volunteer');
insert into public.events (id, name, slug, code_prefix, total_days, min_days_for_certificate, status)
values ('97000000-0000-4000-8000-000000000003', 'News Fixture', 'news-fixture', 'NEWS', 3, 2, 'open');
insert into public.event_days (event_id, day_no, opens_at, closes_at) values
 ('97000000-0000-4000-8000-000000000003', 1, now() - interval '2 days', now() - interval '2 days' + interval '2 hours'),
 ('97000000-0000-4000-8000-000000000003', 2, now() - interval '1 day', now() - interval '1 day' + interval '2 hours'),
 ('97000000-0000-4000-8000-000000000003', 3, now() + interval '1 day', now() + interval '1 day' + interval '2 hours');
insert into public.sessions (id, event_id, name, normalized_name) values
 ('97000000-0000-4000-8000-000000000020', '97000000-0000-4000-8000-000000000003', 'Python', 'python');
insert into public.participants (id, event_id, participant_code, name, email, roll_no, status, email_bad) values
 ('97000000-0000-4000-8000-00000000000a', '97000000-0000-4000-8000-000000000003', 'NEWS-0001', 'Imported A', 'a@example.invalid', 'A', 'imported', false),
 ('97000000-0000-4000-8000-00000000000b', '97000000-0000-4000-8000-000000000003', 'NEWS-0002', 'Python B', 'b@example.invalid', 'B', 'approved', false),
 ('97000000-0000-4000-8000-00000000000c', '97000000-0000-4000-8000-000000000003', 'NEWS-0003', 'Rejected C', 'c@example.invalid', 'C', 'rejected', false),
 ('97000000-0000-4000-8000-00000000000d', '97000000-0000-4000-8000-000000000003', 'NEWS-0004', 'Bounced D', 'd@example.invalid', 'D', 'approved', true),
 ('97000000-0000-4000-8000-00000000000e', '97000000-0000-4000-8000-000000000003', 'NEWS-0005', 'Absent E', 'e@example.invalid', 'E', 'approved', false);
insert into public.participant_sessions values ('97000000-0000-4000-8000-00000000000b', '97000000-0000-4000-8000-000000000020');
-- B: present on days 1 and 2. E: day 1 only, and that record is voided, so E attended nothing.
insert into public.attendance (event_id, participant_id, day_no, method, scanned_by, voided_at, voided_by, void_reason) values
 ('97000000-0000-4000-8000-000000000003', '97000000-0000-4000-8000-00000000000b', 1, 'qr', '97000000-0000-4000-8000-000000000002', null, null, null),
 ('97000000-0000-4000-8000-000000000003', '97000000-0000-4000-8000-00000000000b', 2, 'qr', '97000000-0000-4000-8000-000000000002', null, null, null),
 ('97000000-0000-4000-8000-000000000003', '97000000-0000-4000-8000-00000000000e', 1, 'qr', '97000000-0000-4000-8000-000000000002',
   now(), '97000000-0000-4000-8000-000000000001', 'wrong person');
select set_config('test.event', '97000000-0000-4000-8000-000000000003', true);

set local role authenticated;
select set_config('request.jwt.claim.sub', '97000000-0000-4000-8000-000000000002', true);
select set_config('request.jwt.claims', '{"aal":"aal2"}', true);
do $$
declare
  event uuid := current_setting('test.event')::uuid;
begin
  begin perform public.admin_announcements(event); raise exception 'list'; exception when insufficient_privilege then null; end;
  begin perform public.admin_announcement_preview(event, '{}'); raise exception 'preview'; exception when insufficient_privilege then null; end;
  begin perform public.admin_send_announcement(event, 'S', 'B', '{}', 1); raise exception 'send'; exception when insufficient_privilege then null; end;
  begin perform public.admin_certificate_overview(event); raise exception 'certs'; exception when insufficient_privilege then null; end;
  begin perform 1 from public.announcements; raise exception 'table readable'; exception when insufficient_privilege then null; end;
end;
$$;

select set_config('request.jwt.claim.sub', '97000000-0000-4000-8000-000000000001', true);
do $$
declare
  event uuid := current_setting('test.event')::uuid;
  preview jsonb;
  context jsonb;
  overview jsonb;
  sent jsonb;
begin
  preview := public.admin_announcement_preview(event, '{"attendance":"any"}');
  if (preview ->> 'count')::int <> 2 or preview -> 'skipped' -> 0 ->> 'reason' <> 'email_bad' then
    raise exception 'Everyone = approved and emailable (B, E), bounced D listed as skipped: %', preview;
  end if;
  if (public.admin_announcement_preview(event, '{"sessions":["97000000-0000-4000-8000-000000000020"]}') ->> 'count')::int <> 1 then
    raise exception 'Session filter';
  end if;
  if public.admin_announcement_preview(event, '{"attendance":"present_on","day":1}') ->> 'sample' <> '97000000-0000-4000-8000-00000000000b' then
    raise exception 'Present on day 1 must be B only';
  end if;
  if public.admin_announcement_preview(event, '{"attendance":"absent_on","day":1}') ->> 'sample' <> '97000000-0000-4000-8000-00000000000e' then
    raise exception 'A voided record does not count as present';
  end if;
  if (public.admin_announcement_preview(event, '{"attendance":"at_least","days":2}') ->> 'count')::int <> 1
    or (public.admin_announcement_preview(event, '{"attendance":"fewer_than","days":2}') ->> 'count')::int <> 1 then
    raise exception 'Day-count filters';
  end if;
  begin perform public.admin_announcement_preview(event, '{"attendance":"present_on"}'); raise exception 'no day';
  exception when invalid_parameter_value then null; end;

  context := public.admin_announcements(event);
  if (context ->> 'days_so_far')::int <> 2 or (context ->> 'total_days')::int <> 3 or jsonb_array_length(context -> 'sessions') <> 1 then
    raise exception 'Context: %', context;
  end if;
  overview := public.admin_certificate_overview(event);
  if (overview ->> 'eligible')::int <> 1 or (overview ->> 'can_still')::int <> 0 or (overview ->> 'cannot')::int <> 2 then
    raise exception 'Certificate overview: %', overview;
  end if;

  begin perform public.admin_send_announcement(event, 'Hello', 'Hi {{name}}', '{"attendance":"any"}', 3);
    raise exception 'wrong count accepted';
  exception when sqlstate 'PT409' then null; end;
  sent := public.admin_send_announcement(event, 'Hello {{name}}', 'You attended {{days_attended}}', '{"attendance":"any"}', 2);
  if (sent ->> 'queued')::int <> 2
    or (select count(*) from public.email_jobs where kind = 'other' and ref_id = (sent ->> 'id')::uuid) <> 2
    or not exists (select 1 from public.audit_logs where action = 'email.announcement') then
    raise exception 'Announcement must queue one job per recipient and be audited';
  end if;
  if (public.admin_announcements(event) -> 'items' -> 0 ->> 'recipients')::int <> 2 then
    raise exception 'Sent list';
  end if;
end;
$$;

reset role;
set local role service_role;
do $$
declare
  jobs jsonb := public.email_claim_jobs(10);
  job jsonb;
begin
  if jsonb_array_length(jobs) <> 2 then raise exception 'claim count %', jsonb_array_length(jobs); end if;
  for job in select * from jsonb_array_elements(jobs) loop
    if job ->> 'kind' <> 'other' or job -> 'template' ->> 'subject' <> 'Hello {{name}}' or job ->> 'token' is not null then
      raise exception 'Announcement job must carry its text and no QR token: %', job;
    end if;
    if job -> 'participant' ->> 'name' = 'Python B' and ((job -> 'attendance' ->> 'days_attended')::int <> 2
      or jsonb_array_length(job -> 'attendance' -> 'days') <> 2) then
      raise exception 'Attendance summary: %', job -> 'attendance';
    end if;
  end loop;
  if exists (select 1 from public.qr_tokens) then raise exception 'Announcements must not issue QR tokens'; end if;
end;
$$;

rollback;
