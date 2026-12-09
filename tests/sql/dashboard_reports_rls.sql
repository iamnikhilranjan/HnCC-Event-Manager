-- M6: dashboard numbers equal independent SQL counts (plan §20 M6 acceptance), present + absent =
-- approved on every opened day, percentages per §6.4, reports, all-events, clone (CR-01 §4.5),
-- users screen guards, audit log, and every new RPC denied to volunteers and admins without MFA.
begin;

insert into auth.users (id, email, email_confirmed_at) values
 ('98000000-0000-4000-8000-000000000001', 'desk@example.invalid', now()),
 ('98000000-0000-4000-8000-000000000002', 'gate@example.invalid', now()),
 ('98000000-0000-4000-8000-000000000003', 'new@example.invalid', null);
insert into public.profiles (id, full_name, role) values
 ('98000000-0000-4000-8000-000000000001', 'Desk Admin', 'admin'),
 ('98000000-0000-4000-8000-000000000002', 'Gate Volunteer', 'volunteer');
insert into public.events (id, name, slug, code_prefix, total_days, min_days_for_certificate, status,
  start_date, end_date, venue, csv_mapping, timezone) values
 ('98000000-0000-4000-8000-0000000000e1', 'Dash Camp', 'dash-camp', 'DC', 3, 2, 'open',
  current_date - 1, current_date + 1, 'Hall 1', '[{"header":"Team","field":"extra","key":"team","label":"Team"},{"header":"Diet","field":"extra","key":"diet","label":"Diet","includeInExports":false}]', 'Asia/Kolkata'),
 ('98000000-0000-4000-8000-0000000000e2', 'Old Fest', 'old-fest', 'OF', 1, 1, 'archived',
  current_date - 400, current_date - 400, null, null, 'Asia/Kolkata');
insert into public.event_staff (event_id, profile_id) values
 ('98000000-0000-4000-8000-0000000000e1', '98000000-0000-4000-8000-000000000002');
-- Day 1 is over, day 2 is live, day 3 has not opened.
insert into public.event_days (event_id, day_no, opens_at, closes_at) values
 ('98000000-0000-4000-8000-0000000000e1', 1, now() - interval '26 hours', now() - interval '23 hours'),
 ('98000000-0000-4000-8000-0000000000e1', 2, now() - interval '2 hours', now() + interval '1 hour'),
 ('98000000-0000-4000-8000-0000000000e1', 3, now() + interval '22 hours', now() + interval '25 hours'),
 ('98000000-0000-4000-8000-0000000000e2', 1, now() - interval '400 days', now() - interval '399 days');
insert into public.email_templates (event_id, kind, subject, body) values
 ('98000000-0000-4000-8000-0000000000e1', 'qr_pass', 'Pass for {{event_name}}', 'Hi {{name}} custom text');
insert into public.sessions (id, event_id, name, normalized_name) values
 ('98000000-0000-4000-8000-0000000000a1', '98000000-0000-4000-8000-0000000000e1', 'Web Dev', 'web dev'),
 ('98000000-0000-4000-8000-0000000000a2', '98000000-0000-4000-8000-0000000000e1', 'ML', 'ml');
insert into public.participants (id, event_id, participant_code, name, email, roll_no, status) values
 ('98000000-0000-4000-8000-000000000101', '98000000-0000-4000-8000-0000000000e1', 'DC-0001', 'Asha', 'a@example.invalid', 'R1', 'approved'),
 ('98000000-0000-4000-8000-000000000102', '98000000-0000-4000-8000-0000000000e1', 'DC-0002', 'Bala', 'b@example.invalid', 'R2', 'approved'),
 ('98000000-0000-4000-8000-000000000103', '98000000-0000-4000-8000-0000000000e1', 'DC-0003', 'Chen', 'c@example.invalid', 'R3', 'approved'),
 ('98000000-0000-4000-8000-000000000104', '98000000-0000-4000-8000-0000000000e1', 'DC-0004', '=HYPERLINK("http://x")', 'd@example.invalid', 'R4', 'approved'),
 ('98000000-0000-4000-8000-000000000105', '98000000-0000-4000-8000-0000000000e1', 'DC-0005', 'Esha', 'e@example.invalid', 'R5', 'imported'),
 ('98000000-0000-4000-8000-000000000106', '98000000-0000-4000-8000-0000000000e1', 'DC-0006', 'Farid', 'f@example.invalid', 'R6', 'rejected'),
 ('98000000-0000-4000-8000-000000000107', '98000000-0000-4000-8000-0000000000e1', 'DC-0007', 'Gita', 'g@example.invalid', 'R7', 'approved');
update public.participants set extra = '{"team":"Blue","diet":"Veg"}' where id = '98000000-0000-4000-8000-000000000101';
insert into public.participant_sessions (participant_id, session_id) values
 ('98000000-0000-4000-8000-000000000101', '98000000-0000-4000-8000-0000000000a1'),
 ('98000000-0000-4000-8000-000000000102', '98000000-0000-4000-8000-0000000000a1'),
 ('98000000-0000-4000-8000-000000000103', '98000000-0000-4000-8000-0000000000a2'),
 ('98000000-0000-4000-8000-000000000105', '98000000-0000-4000-8000-0000000000a2');
-- Asha: days 1 and 2. Bala: day 1 only. Chen: day 2, plus a voided day-1 mark. Gita: day 1, then withdrawn.
insert into public.attendance (event_id, participant_id, day_no, checked_in_at, method, scanned_by, note, voided_at, voided_by, void_reason) values
 ('98000000-0000-4000-8000-0000000000e1', '98000000-0000-4000-8000-000000000101', 1, now() - interval '25 hours', 'qr', '98000000-0000-4000-8000-000000000002', null, null, null, null),
 ('98000000-0000-4000-8000-0000000000e1', '98000000-0000-4000-8000-000000000101', 2, now() - interval '1 hour', 'qr', '98000000-0000-4000-8000-000000000002', null, null, null, null),
 ('98000000-0000-4000-8000-0000000000e1', '98000000-0000-4000-8000-000000000102', 1, now() - interval '25 hours', 'manual', '98000000-0000-4000-8000-000000000001', 'Phone died', null, null, null),
 ('98000000-0000-4000-8000-0000000000e1', '98000000-0000-4000-8000-000000000103', 1, now() - interval '25 hours', 'qr', '98000000-0000-4000-8000-000000000002', null, now(), '98000000-0000-4000-8000-000000000001', 'Wrong person'),
 ('98000000-0000-4000-8000-0000000000e1', '98000000-0000-4000-8000-000000000103', 2, now() - interval '30 minutes', 'typed', '98000000-0000-4000-8000-000000000002', null, null, null, null),
 ('98000000-0000-4000-8000-0000000000e1', '98000000-0000-4000-8000-000000000107', 1, now() - interval '25 hours', 'qr', '98000000-0000-4000-8000-000000000002', null, null, null, null);
update public.participants set status = 'withdrawn' where id = '98000000-0000-4000-8000-000000000107';
insert into public.email_jobs (event_id, participant_id, kind, to_email, state, idempotency_key) values
 ('98000000-0000-4000-8000-0000000000e1', '98000000-0000-4000-8000-000000000101', 'qr_pass', 'a@example.invalid', 'delivered', 'k1'),
 ('98000000-0000-4000-8000-0000000000e1', '98000000-0000-4000-8000-000000000102', 'qr_pass', 'b@example.invalid', 'bounced', 'k2'),
 ('98000000-0000-4000-8000-0000000000e1', '98000000-0000-4000-8000-000000000103', 'qr_pass', 'c@example.invalid', 'queued', 'k3');
select private.issue_token('98000000-0000-4000-8000-000000000101');

set local role authenticated;

-- Volunteers and admins without MFA are refused on every new RPC.
do $$
declare
  ev uuid := '98000000-0000-4000-8000-0000000000e1';
  who text;
begin
  foreach who in array array['98000000-0000-4000-8000-000000000002:aal2', '98000000-0000-4000-8000-000000000001:aal1'] loop
    perform set_config('request.jwt.claim.sub', split_part(who, ':', 1), true);
    perform set_config('request.jwt.claims', jsonb_build_object('aal', split_part(who, ':', 2))::text, true);
    begin perform public.dashboard_summary(ev); raise exception 'dashboard %', who; exception when insufficient_privilege then null; end;
    begin perform public.admin_attendance_grid(ev); raise exception 'grid %', who; exception when insufficient_privilege then null; end;
    begin perform public.report_participants(ev); raise exception 'report p %', who; exception when insufficient_privilege then null; end;
    begin perform public.report_attendance_long(ev); raise exception 'report a %', who; exception when insufficient_privilege then null; end;
    begin perform public.report_email_log(ev); raise exception 'report e %', who; exception when insufficient_privilege then null; end;
    begin perform public.admin_all_events(); raise exception 'all events %', who; exception when insufficient_privilege then null; end;
    begin perform public.admin_clone_event(ev, 'X', 'XX', current_date); raise exception 'clone %', who; exception when insufficient_privilege then null; end;
    begin perform public.admin_staff(); raise exception 'staff %', who; exception when insufficient_privilege then null; end;
    begin perform public.admin_set_staff_active('98000000-0000-4000-8000-000000000001', false, 'x'); raise exception 'deactivate %', who; exception when insufficient_privilege then null; end;
    begin perform public.admin_set_staff_role('98000000-0000-4000-8000-000000000002', 'admin', 'x'); raise exception 'role %', who; exception when insufficient_privilege then null; end;
    begin perform public.admin_provision_staff('x@example.invalid', 'X', 'admin'); raise exception 'provision %', who; exception when insufficient_privilege then null; end;
    begin perform public.admin_audit_log(); raise exception 'audit %', who; exception when insufficient_privilege then null; end;
  end loop;
end;
$$;
select set_config('request.jwt.claim.sub', '', true);
select set_config('request.jwt.claims', '', true);
set local role anon;
do $$
begin
  perform public.dashboard_summary('98000000-0000-4000-8000-0000000000e1');
  raise exception 'anon dashboard';
exception when insufficient_privilege then null;
end;
$$;

set local role authenticated;
select set_config('request.jwt.claim.sub', '98000000-0000-4000-8000-000000000001', true);
select set_config('request.jwt.claims', '{"aal":"aal2"}', true);

-- Dashboard equals independent counts.
do $$
declare
  ev uuid := '98000000-0000-4000-8000-0000000000e1';
  d jsonb := public.dashboard_summary(ev);
  day jsonb;
  approved int;
  present int;
begin
  if d #>> '{totals,registered}' <> '7' or d #>> '{totals,approved}' <> '4' or d #>> '{totals,pending}' <> '1'
    or d #>> '{totals,rejected}' <> '1' or d #>> '{totals,withdrawn}' <> '1' then raise exception 'totals: %', d -> 'totals'; end if;
  if d #>> '{event,live_day}' <> '2' or d #>> '{event,days_elapsed}' <> '2' then raise exception 'event: %', d -> 'event'; end if;
  select count(*) into approved from public.participants where event_id = ev and status = 'approved';
  for day in select * from jsonb_array_elements(d -> 'days') loop
    select count(*) into present from public.participants p where p.event_id = ev and p.status = 'approved'
      and exists (select 1 from public.attendance a where a.participant_id = p.id and a.day_no = (day ->> 'day_no')::int and a.voided_at is null);
    if (day ->> 'present')::int <> present then raise exception 'present day %: %', day ->> 'day_no', day; end if;
    if (day ->> 'opened')::boolean then
      if (day ->> 'present')::int + (day ->> 'absent')::int <> approved then raise exception 'present+absent day %', day; end if;
    elsif day ->> 'absent' is not null then raise exception 'future day has absent: %', day; end if;
  end loop;
  -- Day 1: Asha and Bala (Chen's mark is voided, Gita withdrew). Day 2: Asha and Chen.
  if d #>> '{days,0,present}' <> '2' or d #>> '{days,0,absent}' <> '2' or d #>> '{days,1,present}' <> '2' then
    raise exception 'day numbers: %', d -> 'days'; end if;
  -- Sessions: Web Dev = Asha (2/2 = 100) and Bala (1/2 = 50), avg 75; ML registered counts the pending Esha.
  if d -> 'sessions' -> 1 ->> 'name' <> 'Web Dev' or d -> 'sessions' -> 1 ->> 'registered' <> '2'
    or d -> 'sessions' -> 1 ->> 'present_today' <> '1' or (d -> 'sessions' -> 1 ->> 'avg_pct')::numeric <> 75 then
    raise exception 'web dev session: %', d -> 'sessions'; end if;
  if d -> 'sessions' -> 0 ->> 'registered' <> '2' or d -> 'sessions' -> 0 ->> 'approved' <> '1' then
    raise exception 'ml session: %', d -> 'sessions'; end if;
  if d #>> '{qr,issued}' <> '1' or d #>> '{qr,emailed}' <> '1' or d #>> '{qr,failed}' <> '1'
    or d #>> '{qr,in_progress}' <> '1' or d #>> '{qr,not_sent}' <> '1' then raise exception 'qr: %', d -> 'qr'; end if;
  if d #>> '{email,delivered}' <> '1' or d #>> '{email,bounced}' <> '1' then raise exception 'email: %', d -> 'email'; end if;
end;
$$;

-- Grid percentages (§6.4): elapsed = 2, total = 3.
do $$
declare
  g jsonb := public.admin_attendance_grid('98000000-0000-4000-8000-0000000000e1');
begin
  if jsonb_array_length(g) <> 4 then raise exception 'grid rows: %', g; end if;
  if g -> 0 ->> 'participant_code' <> 'DC-0001' or (g -> 0 ->> 'days_attended')::int <> 2
    or (g -> 0 ->> 'pct_elapsed')::numeric <> 100 or (g -> 0 ->> 'pct_total')::numeric <> 66.7 then
    raise exception 'asha grid: %', g -> 0; end if;
  if (g -> 2 ->> 'days_attended')::int <> 1 or g -> 2 -> 'days' -> 0 ->> 'at' is not null then
    raise exception 'voided mark counted: %', g -> 2; end if;
  if (g -> 0 -> 'days' -> 2 ->> 'opened')::boolean then raise exception 'day 3 opened'; end if;
  if jsonb_array_length(public.admin_attendance_grid('98000000-0000-4000-8000-0000000000e1', 1, 2)) <> 2 then
    raise exception 'grid paging'; end if;
  begin perform public.admin_attendance_grid('98000000-0000-4000-8000-0000000000e1', 0, 5000); raise exception 'page cap';
  exception when invalid_parameter_value then null; end;
end;
$$;

-- Reports.
do $$
declare
  ev uuid := '98000000-0000-4000-8000-0000000000e1';
  r jsonb;
begin
  r := public.report_participants(ev);
  if jsonb_array_length(r) <> 7 or r -> 0 ->> 'qr' <> 'v1' or r -> 0 ->> 'email_status' <> 'delivered'
    or r -> 0 ->> 'sessions' <> 'Web Dev' then raise exception 'participants report: %', r -> 0; end if;
  if r -> 3 ->> 'name' <> '=HYPERLINK("http://x")' then raise exception 'name altered server-side'; end if;
  if r -> 0 -> 'extra' <> '[{"label":"Team","value":"Blue"}]' then raise exception 'export extras: %', r -> 0 -> 'extra'; end if;
  r := public.report_attendance_long(ev);
  if jsonb_array_length(r) <> 6 or (select count(*) from jsonb_array_elements(r) x where (x ->> 'voided')::boolean) <> 1 then
    raise exception 'attendance long: %', r; end if;
  if not r @> '[{"participant_code":"DC-0002","method":"manual","note":"Phone died","scanned_by":"Desk Admin"}]' then
    raise exception 'manual row: %', r; end if;
  r := public.report_email_log(ev);
  if jsonb_array_length(r) <> 3 then raise exception 'email log: %', r; end if;
end;
$$;

-- All events lists archived ones too, with counts.
do $$
declare
  r jsonb := public.admin_all_events();
begin
  if not r @> '[{"slug":"old-fest","status":"archived"}]' then raise exception 'archived missing: %', r; end if;
  if not r @> '[{"slug":"dash-camp","participants":7,"qr_sent":1,"present_today":2}]' then raise exception 'counts: %', r; end if;
end;
$$;

-- Clone (CR-01 §8): draft, windows shifted with the same local times, same mapping and email text,
-- zero participants, tokens, emails, attendance; staff only when asked; audited.
create temporary table clones (kind text primary key, id uuid);
grant all on clones to authenticated;
do $$
declare
  ev uuid := '98000000-0000-4000-8000-0000000000e1';
begin
  insert into clones values ('plain', public.admin_clone_event(ev, 'Dash Camp 2K27', 'dc27', current_date + 364));
  insert into clones values ('staffed', public.admin_clone_event(ev, 'Dash Camp 2K27', 'DC28', current_date + 400, true));
  begin perform public.admin_clone_event(ev, 'Dup', 'dc', current_date); raise exception 'duplicate prefix';
  exception when unique_violation then null; end;
  begin perform public.admin_clone_event(ev, 'Bad', 'D', current_date); raise exception 'short prefix';
  exception when invalid_parameter_value then null; end;
end;
$$;
reset role;
do $$
declare
  ev uuid := '98000000-0000-4000-8000-0000000000e1';
  plain uuid := (select id from clones where kind = 'plain');
  staffed uuid := (select id from clones where kind = 'staffed');
  shifted integer;
begin
  if (select status from public.events where id = plain) <> 'draft'
    or (select slug from public.events where id = plain) <> 'dash-camp-2k27'
    or (select code_prefix from public.events where id = plain) <> 'DC27'
    or (select cloned_from from public.events where id = plain) <> ev
    or (select end_date - start_date from public.events where id = plain) <> 2
    or (select csv_mapping from public.events where id = plain) is distinct from (select csv_mapping from public.events where id = ev)
    or (select venue from public.events where id = plain) <> 'Hall 1' then
    raise exception 'clone settings: %', (select to_jsonb(e) from public.events e where id = plain); end if;
  select count(*) into shifted from public.event_days n join public.event_days o
    on o.event_id = ev and o.day_no = n.day_no
    where n.event_id = plain
      and (n.opens_at at time zone 'Asia/Kolkata') = (o.opens_at at time zone 'Asia/Kolkata') + interval '365 days'
      and (n.closes_at at time zone 'Asia/Kolkata') = (o.closes_at at time zone 'Asia/Kolkata') + interval '365 days';
  if shifted <> 3 then raise exception 'windows not shifted: %', shifted; end if;
  if (select body from public.email_templates where event_id = plain and kind = 'qr_pass') <> 'Hi {{name}} custom text' then
    raise exception 'email text not copied'; end if;
  if exists (select 1 from public.participants where event_id = plain)
    or exists (select 1 from public.attendance where event_id = plain)
    or exists (select 1 from public.email_jobs where event_id = plain)
    or exists (select 1 from public.sessions where event_id = plain)
    or exists (select 1 from public.event_staff where event_id = plain) then raise exception 'clone copied data'; end if;
  if not exists (select 1 from public.audit_logs where action = 'event.clone' and entity_id = plain::text
    and after ->> 'cloned_from' = ev::text) then raise exception 'clone not audited'; end if;

  if (select slug from public.events where id = staffed) <> 'dash-camp-2k27-2' then raise exception 'slug suffix'; end if;
  if not exists (select 1 from public.event_staff where event_id = staffed and profile_id = '98000000-0000-4000-8000-000000000002') then
    raise exception 'staff not copied'; end if;
end;
$$;
set local role authenticated;

-- Users: guards, deactivate, role change, provisioning, audit.
do $$
declare
  me uuid := '98000000-0000-4000-8000-000000000001';
  vol uuid := '98000000-0000-4000-8000-000000000002';
  staff jsonb := public.admin_staff();
begin
  if not staff @> jsonb_build_array(jsonb_build_object('id', me, 'is_me', true, 'email', 'desk@example.invalid'))
    or not staff @> jsonb_build_array(jsonb_build_object('id', vol, 'events', jsonb_build_array('Dash Camp'))) then
    raise exception 'staff list: %', staff; end if;
  begin perform public.admin_set_staff_active(me, false, 'test'); raise exception 'self deactivate';
  exception when invalid_parameter_value then null; end;
  begin perform public.admin_set_staff_role(me, 'volunteer', 'test'); raise exception 'self demote';
  exception when invalid_parameter_value then null; end;
  begin perform public.admin_set_staff_active(vol, false, ' '); raise exception 'reason required';
  exception when invalid_parameter_value then null; end;
  if not public.admin_set_staff_active(vol, false, 'Lost phone') then raise exception 'deactivate'; end if;
  if (select active from public.profiles where id = vol) then raise exception 'still active'; end if;
  if public.admin_set_staff_active(vol, false, 'Again') then raise exception 'repeat deactivate'; end if;
  if not public.admin_set_staff_active(vol, true) then raise exception 'reactivate'; end if;
  if not public.admin_set_staff_role(vol, 'admin', 'Runs the desk') then raise exception 'promote'; end if;
  if not public.admin_set_staff_role(vol, 'volunteer', 'Back to gate') then raise exception 'demote'; end if;
  if (select count(*) from public.audit_logs where entity_id = vol::text
      and action in ('staff.deactivate', 'staff.reactivate', 'staff.role_change')) <> 4 then raise exception 'staff audit'; end if;
  if (select reason from public.audit_logs where entity_id = vol::text and action = 'staff.deactivate') <> 'Lost phone' then
    raise exception 'audit reason'; end if;

  if public.admin_provision_staff('missing@example.invalid', 'Nobody', 'admin') <> 'missing' then raise exception 'missing'; end if;
  if public.admin_provision_staff('NEW@example.invalid', 'New Admin', 'admin') <> 'pending' then raise exception 'pending'; end if;
  if (select role from public.profiles where id = '98000000-0000-4000-8000-000000000003') <> 'admin' then raise exception 'role'; end if;
  if public.admin_provision_staff('gate@example.invalid', 'Gate', 'admin') <> 'unavailable' then raise exception 'existing'; end if;
  if (select role from public.profiles where id = vol) <> 'volunteer' then raise exception 'existing profile changed'; end if;
end;
$$;

-- The caller is always an active admin, so the RPCs cannot remove the last one; the shared guard
-- still refuses it on its own (defence in depth). Checked directly, as the owner.
reset role;
update public.profiles set active = false where id = '98000000-0000-4000-8000-000000000003';
do $$
begin
  perform set_config('request.jwt.claim.sub', '98000000-0000-4000-8000-000000000003', true);
  perform private.check_staff_change('98000000-0000-4000-8000-000000000001', true);
  raise exception 'last admin removable';
exception when check_violation then null;
end;
$$;
update public.profiles set active = true where id = '98000000-0000-4000-8000-000000000003';

-- Audit log filters and paging.
set local role authenticated;
select set_config('request.jwt.claim.sub', '98000000-0000-4000-8000-000000000001', true);
do $$
declare
  r jsonb;
  newest bigint;
begin
  r := public.admin_audit_log(p_action => 'event.clone');
  if jsonb_array_length(r -> 'rows') <> 2 or r #>> '{rows,0,actor_name}' <> 'Desk Admin' then raise exception 'audit filter: %', r; end if;
  if not (r -> 'actions') ? 'staff.role_change' then raise exception 'actions list: %', r -> 'actions'; end if;
  r := public.admin_audit_log(p_limit => 1);
  newest := (r #>> '{rows,0,id}')::bigint;
  r := public.admin_audit_log(p_before => newest, p_limit => 1000);
  if (r -> 'rows') @> jsonb_build_array(jsonb_build_object('id', newest)) or jsonb_array_length(r -> 'rows') < 5 then
    raise exception 'audit paging'; end if;
  r := public.admin_audit_log(p_entity => 'profile', p_actor => '98000000-0000-4000-8000-000000000001');
  if jsonb_array_length(r -> 'rows') <> 5 or r #>> '{rows,0,action}' <> 'staff.provision' then raise exception 'actor filter: %', r; end if;
end;
$$;

-- Audit rows stay append-only for admins.
do $$
begin
  update public.audit_logs set reason = 'x';
  raise exception 'audit updatable';
exception when insufficient_privilege then null;
end;
$$;

rollback;
