-- New events started with a one-line QR email that had no dates, venue or participant code.
-- Use the same default as packages/shared/passEmail.ts (DEFAULT_QR_TEMPLATE), and upgrade
-- existing events that still have the untouched one-line text.

create or replace function public.admin_create_event(payload jsonb)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  actor_id uuid := auth.uid();
  event_name text;
  event_slug text;
  prefix text;
  first_day date;
  last_day date;
  opens time;
  closes time;
  days integer;
  minimum integer;
  identity_field text;
  certificates boolean;
  created public.events%rowtype;
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;

  event_name := btrim(payload ->> 'name');
  event_slug := btrim(payload ->> 'slug');
  prefix := upper(btrim(payload ->> 'code_prefix'));
  first_day := (payload ->> 'start_date')::date;
  last_day := (payload ->> 'end_date')::date;
  opens := (payload ->> 'opens')::time;
  closes := (payload ->> 'closes')::time;
  identity_field := payload ->> 'identity_field';
  certificates := coalesce((payload ->> 'certificates_enabled')::boolean, true);
  if first_day is null or last_day is null or not isfinite(first_day) or not isfinite(last_day) then
    raise exception 'Valid event dates are required' using errcode = '22023';
  end if;
  days := last_day - first_day + 1;
  minimum := case when certificates then coalesce((payload ->> 'minimum_days')::integer, (2 * days + 2) / 3) else 1 end;

  if event_name is null or char_length(event_name) not between 1 and 120
    or event_slug is null or char_length(event_slug) > 80 or event_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$'
    or prefix is null or prefix !~ '^[A-Z0-9]{2,6}$'
    or days not between 1 and 31 or minimum not between 1 and days
    or opens is null or closes is null or opens >= closes or closes = '24:00'::time
    or identity_field is null or identity_field not in ('roll_no', 'email') then
    raise exception 'Invalid event settings' using errcode = '22023';
  end if;

  insert into public.events (
    name, slug, code_prefix, start_date, end_date, venue, total_days,
    min_days_for_certificate, identity_field, certificates_enabled, created_by
  ) values (
    event_name, event_slug, prefix, first_day, last_day, nullif(btrim(payload ->> 'venue'), ''),
    days, minimum, identity_field, certificates, actor_id
  ) returning * into created;

  insert into public.event_days (event_id, day_no, opens_at, closes_at)
  select created.id, day.index + 1,
    ((first_day + day.index) + opens) at time zone created.timezone,
    ((first_day + day.index) + closes) at time zone created.timezone
  from generate_series(0, days - 1) as day(index);

  insert into public.email_templates (event_id, kind, subject, body, updated_by)
  values (created.id, 'qr_pass', 'Your pass for {{event_name}}',
    concat_ws(e'\n\n',
      'Hi {{name}},',
      'You are registered for {{event_name}}.',
      e'Participant code: {{participant_code}}\nSessions: {{sessions}}\nDates: {{date_range}}\nVenue: {{venue}}',
      'Reply to this email if anything here is wrong.'), actor_id);
  if certificates then
    insert into public.email_templates (event_id, kind, subject, body, updated_by)
    values (created.id, 'certificate', 'Your certificate for {{event_name}}',
      'Hi {{name}}, your certificate for {{event_name}} is attached.', actor_id);
  end if;

  insert into public.audit_logs (actor, actor_role, action, entity, entity_id, after)
  values (actor_id, 'admin', 'event.create', 'event', created.id::text, to_jsonb(created));
  return created.id;
end;
$$;

update public.email_templates
set body = concat_ws(e'\n\n',
      'Hi {{name}},',
      'You are registered for {{event_name}}.',
      e'Participant code: {{participant_code}}\nSessions: {{sessions}}\nDates: {{date_range}}\nVenue: {{venue}}',
      'Reply to this email if anything here is wrong.'),
    updated_at = now()
where kind = 'qr_pass' and body = 'Hi {{name}}, open {{pass_link}} to view your event pass.';
