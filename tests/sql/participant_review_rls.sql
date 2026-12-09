begin;

insert into auth.users (id) values
  ('90000000-0000-4000-8000-000000000001'), ('90000000-0000-4000-8000-000000000002');
insert into public.profiles (id, full_name, role) values
  ('90000000-0000-4000-8000-000000000001', 'Test Admin', 'admin'),
  ('90000000-0000-4000-8000-000000000002', 'Test Volunteer', 'volunteer');
insert into public.events (id, slug, name, code_prefix, total_days, min_days_for_certificate)
values ('90000000-0000-4000-8000-000000000003', 'review-fixture', 'Test Event', 'REVIEW', 1, 1);
insert into public.participants (event_id, participant_code, name, email) values
  ('90000000-0000-4000-8000-000000000003', 'REVIEW-1', 'First', 'shared@example.invalid'),
  ('90000000-0000-4000-8000-000000000003', 'REVIEW-2', 'Second', 'shared@example.invalid');

set local role authenticated;
set local request.jwt.claim.sub = '90000000-0000-4000-8000-000000000001';
set local request.jwt.claims = '{"aal":"aal2"}';
do $$
begin
  if (select count(*) from public.participants) <> 2 then
    raise exception 'Admin should be able to review both participants with the same email';
  end if;
end;
$$;

set local request.jwt.claim.sub = '90000000-0000-4000-8000-000000000002';
do $$
begin
  if exists(select 1 from public.participants) then raise exception 'Volunteer cannot read participant rows'; end if;
  begin
    perform public.admin_import_context('90000000-0000-4000-8000-000000000003');
    raise exception 'Volunteer cannot access import review';
  exception when insufficient_privilege then null;
  end;
end;
$$;

rollback;
