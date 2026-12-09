begin;

insert into auth.users (id) values
 ('80000000-0000-4000-8000-000000000001'), ('80000000-0000-4000-8000-000000000002');
insert into public.profiles (id, full_name, role) values
 ('80000000-0000-4000-8000-000000000001', 'Admin', 'admin'),
 ('80000000-0000-4000-8000-000000000002', 'Volunteer', 'volunteer');
insert into public.events (id, slug, name, code_prefix, total_days, min_days_for_certificate, identity_field) values
 ('80000000-0000-4000-8000-000000000003', 'csv-fixture-email', 'Email Event', 'CSVE', 1, 1, 'email'),
 ('80000000-0000-4000-8000-000000000004', 'csv-fixture-roll', 'Roll Event', 'CSVR', 1, 1, 'roll_no');

set local role authenticated;
set local request.jwt.claim.sub = '80000000-0000-4000-8000-000000000001';
set local request.jwt.claims = '{"aal":"aal2"}';
do $$
declare
  email_event constant uuid := '80000000-0000-4000-8000-000000000003';
  roll_event constant uuid := '80000000-0000-4000-8000-000000000004';
  mapping_value constant jsonb := '[{"header":"Participant","field":"name"},{"header":"Contact","field":"email"},{"header":"Shirt","field":"extra","key":"shirt","label":"Shirt","showOnScan":false,"includeInExports":true}]';
begin
  if not public.admin_save_csv_mapping(email_event, mapping_value) then
    raise exception 'Valid mapping should be saved for an email-identity event';
  end if;
  if (select mapping from public.admin_csv_mapping(email_event)) is distinct from mapping_value
    or (select mapping from public.admin_csv_mapping(roll_event)) is not null then
    raise exception 'Mappings must round-trip and stay isolated by event';
  end if;
  if public.admin_save_csv_mapping(email_event, mapping_value) then
    raise exception 'An identical retry must not save twice';
  end if;

  begin
    perform public.admin_save_csv_mapping(roll_event, mapping_value);
    raise exception 'Roll-number events require a roll-number column';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.admin_save_csv_mapping(email_event, mapping_value || '[{"header":"Other","field":"email"}]');
    raise exception 'A system field cannot be mapped twice';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.admin_save_csv_mapping(email_event, mapping_value || '[{"header":"Other","field":"ignore","samples":["value"]}]');
    raise exception 'CSV row samples must not be stored with the mapping';
  exception when invalid_parameter_value then null;
  end;
end;
$$;

set local request.jwt.claim.sub = '80000000-0000-4000-8000-000000000002';
do $$
begin
  perform public.admin_csv_mapping('80000000-0000-4000-8000-000000000003');
  raise exception 'Volunteers cannot see CSV mappings';
exception when insufficient_privilege then null;
end;
$$;

rollback;
