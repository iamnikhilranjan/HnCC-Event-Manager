-- M3: participant list and search, profile, audited edits, status changes, manual add (CR-01 §6.4).
begin;

create index participants_event_code_idx on public.participants (event_id, participant_code);
create index participant_sessions_session_idx on public.participant_sessions (session_id);

-- Normalise participant fields the same way the import does (plan §9.3). Raises 22023 with
-- the offending field name as the message, so the UI can point at it.
create function private.normalise_participant(p_fields jsonb, p_identity text)
returns jsonb
language plpgsql immutable set search_path = ''
as $$
declare
  result jsonb := '{}';
  value text;
  digits text;
  field text;
begin
  if jsonb_typeof(p_fields) is distinct from 'object' then
    raise exception 'fields' using errcode = '22023';
  end if;
  if p_fields ? 'name' then
    value := btrim(regexp_replace(coalesce(p_fields ->> 'name', ''), '[[:space:]]+', ' ', 'g'));
    if value = '' or char_length(value) > 160 then raise exception 'name' using errcode = '22023'; end if;
    result := result || jsonb_build_object('name', value);
  end if;
  if p_fields ? 'certificate_name' then
    value := nullif(btrim(regexp_replace(coalesce(p_fields ->> 'certificate_name', ''), '[[:space:]]+', ' ', 'g')), '');
    if char_length(value) > 160 then raise exception 'certificate_name' using errcode = '22023'; end if;
    result := result || jsonb_build_object('certificate_name', value);
  end if;
  if p_fields ? 'email' then
    value := lower(btrim(coalesce(p_fields ->> 'email', '')));
    if value !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' or char_length(value) > 254 then
      raise exception 'email' using errcode = '22023';
    end if;
    result := result || jsonb_build_object('email', value);
  end if;
  if p_fields ? 'roll_no' then
    value := nullif(upper(regexp_replace(coalesce(p_fields ->> 'roll_no', ''), '[[:space:]]', '', 'g')), '');
    if (value is null and p_identity = 'roll_no') or char_length(value) > 64 then
      raise exception 'roll_no' using errcode = '22023';
    end if;
    result := result || jsonb_build_object('roll_no', value);
  end if;
  if p_fields ? 'branch' then
    value := nullif(btrim(regexp_replace(coalesce(p_fields ->> 'branch', ''), '[[:space:]]+', ' ', 'g')), '');
    if char_length(value) > 80 then raise exception 'branch' using errcode = '22023'; end if;
    result := result || jsonb_build_object('branch', value);
  end if;
  foreach field in array array['contact_number', 'whatsapp_number'] loop
    if p_fields ? field then
      digits := regexp_replace(coalesce(p_fields ->> field, ''), '[^0-9]', '', 'g');
      digits := regexp_replace(digits, '^(0|91)(?=[6-9][0-9]{9}$)', '');
      if digits = '' then
        result := result || jsonb_build_object(field, null);
      elsif digits ~ '^[6-9][0-9]{9}$' then
        result := result || jsonb_build_object(field, digits);
      else
        raise exception '%', field using errcode = '22023';
      end if;
    end if;
  end loop;
  if p_fields ? 'feedback' then
    value := nullif(btrim(coalesce(p_fields ->> 'feedback', '')), '');
    if char_length(value) > 2000 then raise exception 'feedback' using errcode = '22023'; end if;
    result := result || jsonb_build_object('feedback', value);
  end if;
  if p_fields ? 'extra' then
    if jsonb_typeof(p_fields -> 'extra') <> 'object' or exists (
      select 1 from jsonb_each(p_fields -> 'extra') as item
      where item.key !~ '^[a-z0-9]+(_[a-z0-9]+)*$' or jsonb_typeof(item.value) <> 'string'
        or char_length(item.value #>> '{}') > 500
    ) then
      raise exception 'extra' using errcode = '22023';
    end if;
    result := result || jsonb_build_object('extra', (
      select coalesce(jsonb_object_agg(item.key, btrim(item.value #>> '{}')), '{}')
      from jsonb_each(p_fields -> 'extra') as item));
  end if;
  return result;
end;
$$;
revoke all on function private.normalise_participant(jsonb, text) from public, anon, authenticated;

-- Session ids must belong to the event.
create function private.event_session_ids(p_event_id uuid, p_ids jsonb)
returns uuid[]
language plpgsql stable set search_path = ''
as $$
declare
  ids uuid[];
begin
  if jsonb_typeof(p_ids) is distinct from 'array' or exists (
    select 1 from jsonb_array_elements(p_ids) as item
    where jsonb_typeof(item) <> 'string' or item #>> '{}' !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
  ) then
    raise exception 'sessions' using errcode = '22023';
  end if;
  ids := array(select distinct (item #>> '{}')::uuid from jsonb_array_elements(p_ids) as item);
  if (select count(*) from public.sessions where event_id = p_event_id and id = any(ids)) <> cardinality(ids) then
    raise exception 'sessions' using errcode = '22023';
  end if;
  return ids;
end;
$$;
revoke all on function private.event_session_ids(uuid, jsonb) from public, anon, authenticated;

-- Participants of an event matching the list filters. Search covers name, email, roll number,
-- participant code and phone numbers (plan §13).
create function private.matching_participants(
  p_event_id uuid, p_search text, p_statuses text[], p_session_id uuid, p_branch text, p_source text
)
returns setof public.participants
language sql stable set search_path = ''
as $$
  select p.* from public.participants p
  where p.event_id = p_event_id
    and (p_statuses is null or cardinality(p_statuses) = 0 or p.status::text = any(p_statuses))
    and (p_session_id is null or exists (
      select 1 from public.participant_sessions ps where ps.participant_id = p.id and ps.session_id = p_session_id))
    and (p_branch is null or p.branch = p_branch)
    and (p_source is null or p.source = p_source)
    and (nullif(btrim(p_search), '') is null or (
      with term as (select '%' || replace(replace(replace(btrim(p_search), '\', '\\'), '%', '\%'), '_', '\_') || '%' as pattern,
        nullif(regexp_replace(regexp_replace(p_search, '[^0-9]', '', 'g'), '^(0|91)(?=[6-9][0-9]{9}$)', ''), '') as digits)
      select p.name ilike term.pattern or p.email::text ilike term.pattern or p.roll_no ilike term.pattern
        or p.participant_code ilike term.pattern
        or (char_length(term.digits) >= 4 and (p.contact_number like '%' || term.digits || '%'
          or p.whatsapp_number like '%' || term.digits || '%'))
      from term
    ));
$$;
revoke all on function private.matching_participants(uuid, text, text[], uuid, text, text) from public, anon, authenticated;

create function public.admin_participants(
  p_event_id uuid, p_search text default null, p_statuses text[] default null, p_session_id uuid default null,
  p_branch text default null, p_source text default null, p_limit integer default 50, p_offset integer default 0
)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;
  if p_limit not between 1 and 200 or p_offset < 0 or char_length(p_search) > 200 then
    raise exception 'Invalid list request' using errcode = '22023';
  end if;
  return (
    with matching as (
      select * from private.matching_participants(p_event_id, p_search, p_statuses, p_session_id, p_branch, p_source)
    ), page as (
      select m.* from matching m order by m.participant_code limit p_limit offset p_offset
    )
    select jsonb_build_object(
      'total', (select count(*) from matching),
      'rows', coalesce((select jsonb_agg(jsonb_build_object(
          'id', page.id, 'participant_code', page.participant_code, 'name', page.name, 'email', page.email,
          'roll_no', page.roll_no, 'branch', page.branch, 'status', page.status, 'source', page.source,
          'sessions', coalesce((select jsonb_agg(s.name order by s.name) from public.participant_sessions ps
            join public.sessions s on s.id = ps.session_id where ps.participant_id = page.id), '[]'))
        order by page.participant_code) from page), '[]'),
      'status_counts', (select coalesce(jsonb_object_agg(status, total), '{}') from (
          select p.status, count(*) as total from public.participants p where p.event_id = p_event_id group by 1) as counts),
      'event_total', (select count(*) from public.participants where event_id = p_event_id),
      'sessions', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name) order by name)
        from public.sessions where event_id = p_event_id), '[]'),
      'branches', coalesce((select jsonb_agg(branch order by branch) from (
        select distinct branch from public.participants where event_id = p_event_id and branch is not null) as branches), '[]'),
      'identity_field', (select identity_field from public.events where id = p_event_id),
      'extra_fields', coalesce((select jsonb_agg(jsonb_build_object('key', item ->> 'key', 'label', item ->> 'label'))
        from public.events e, jsonb_array_elements(coalesce(e.csv_mapping, '[]')) as item
        where e.id = p_event_id and item ->> 'field' = 'extra'), '[]')
    )
  );
end;
$$;

-- Every participant matching the filters with its status, for "select all matching".
create function public.admin_participant_ids(
  p_event_id uuid, p_search text default null, p_statuses text[] default null, p_session_id uuid default null,
  p_branch text default null, p_source text default null
)
returns table (id uuid, status public.participant_status)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;
  return query select m.id, m.status
    from private.matching_participants(p_event_id, p_search, p_statuses, p_session_id, p_branch, p_source) as m
    order by m.participant_code;
end;
$$;

create function public.admin_participant_profile(p_participant_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  participant public.participants%rowtype;
  event public.events%rowtype;
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;
  select * into participant from public.participants where id = p_participant_id;
  if not found then
    raise exception 'Participant not found' using errcode = 'PT404';
  end if;
  select * into event from public.events where id = participant.event_id;
  return jsonb_build_object(
    'participant', to_jsonb(participant) || jsonb_build_object(
      'approved_by_name', (select full_name from public.profiles where id = participant.approved_by),
      'import_filename', (select filename from public.import_batches where id = participant.import_batch_id)),
    'sessions', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name) order by s.name)
      from public.participant_sessions ps join public.sessions s on s.id = ps.session_id
      where ps.participant_id = participant.id), '[]'),
    'event', jsonb_build_object('id', event.id, 'name', event.name, 'status', event.status,
      'identity_field', event.identity_field, 'timezone', event.timezone),
    'event_sessions', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name) order by name)
      from public.sessions where event_id = event.id), '[]'),
    'extra_fields', coalesce((select jsonb_agg(jsonb_build_object('key', item ->> 'key', 'label', item ->> 'label'))
      from jsonb_array_elements(coalesce(event.csv_mapping, '[]')) as item where item ->> 'field' = 'extra'), '[]'),
    'history', coalesce((select jsonb_agg(jsonb_build_object('at', a.at, 'action', a.action, 'actor', pr.full_name,
        'before', a.before, 'after', a.after, 'reason', a.reason) order by a.id desc)
      from public.audit_logs a left join public.profiles pr on pr.id = a.actor
      where a.entity = 'participant' and a.entity_id = participant.id::text), '[]')
  );
end;
$$;

create function public.admin_update_participant(p_participant_id uuid, p_patch jsonb, p_reason text default null)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  current_row public.participants%rowtype;
  event public.events%rowtype;
  fields jsonb;
  before_values jsonb := '{}';
  after_values jsonb := '{}';
  item record;
  session_ids uuid[];
  old_sessions jsonb;
  new_sessions jsonb;
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;
  if jsonb_typeof(p_patch) is distinct from 'object' or char_length(p_reason) > 500
    or p_patch - array['name', 'certificate_name', 'email', 'roll_no', 'branch', 'contact_number',
      'whatsapp_number', 'feedback', 'extra', 'session_ids'] <> '{}'::jsonb then
    raise exception 'patch' using errcode = '22023';
  end if;
  select * into current_row from public.participants where id = p_participant_id for update;
  if not found then
    raise exception 'Participant not found' using errcode = 'PT404';
  end if;
  select * into event from public.events where id = current_row.event_id;
  if event.status = 'archived' then
    raise exception 'Archived events are read-only' using errcode = 'PT409';
  end if;

  fields := private.normalise_participant(p_patch - 'session_ids', event.identity_field);
  if fields ? 'extra' then
    fields := jsonb_set(fields, '{extra}', current_row.extra || (fields -> 'extra'));
  end if;
  for item in select key, value from jsonb_each(fields) loop
    if (to_jsonb(current_row) -> item.key) is distinct from item.value then
      before_values := before_values || jsonb_build_object(item.key, to_jsonb(current_row) -> item.key);
      after_values := after_values || jsonb_build_object(item.key, item.value);
    end if;
  end loop;

  if p_patch ? 'session_ids' then
    session_ids := private.event_session_ids(event.id, p_patch -> 'session_ids');
    select coalesce(jsonb_agg(s.name order by s.name), '[]') into old_sessions
      from public.participant_sessions ps join public.sessions s on s.id = ps.session_id where ps.participant_id = current_row.id;
    select coalesce(jsonb_agg(name order by name), '[]') into new_sessions from public.sessions where id = any(session_ids);
    if old_sessions is distinct from new_sessions then
      before_values := before_values || jsonb_build_object('sessions', old_sessions);
      after_values := after_values || jsonb_build_object('sessions', new_sessions);
      delete from public.participant_sessions where participant_id = current_row.id;
      insert into public.participant_sessions (participant_id, session_id) select current_row.id, unnest(session_ids);
    end if;
  end if;

  if after_values = '{}'::jsonb then return after_values; end if;
  begin
    update public.participants p set
      name = coalesce(after_values ->> 'name', p.name),
      certificate_name = case when after_values ? 'certificate_name' then after_values ->> 'certificate_name' else p.certificate_name end,
      email = coalesce(after_values ->> 'email', p.email::text),
      roll_no = case when after_values ? 'roll_no' then after_values ->> 'roll_no' else p.roll_no end,
      branch = case when after_values ? 'branch' then after_values ->> 'branch' else p.branch end,
      contact_number = case when after_values ? 'contact_number' then after_values ->> 'contact_number' else p.contact_number end,
      whatsapp_number = case when after_values ? 'whatsapp_number' then after_values ->> 'whatsapp_number' else p.whatsapp_number end,
      feedback = case when after_values ? 'feedback' then after_values ->> 'feedback' else p.feedback end,
      extra = coalesce(after_values -> 'extra', p.extra),
      updated_at = now()
    where p.id = current_row.id;
  exception when unique_violation then
    raise exception 'roll_no' using errcode = '23505';
  end;
  insert into public.audit_logs (actor, actor_role, action, entity, entity_id, before, after, reason)
    values (auth.uid(), 'admin', 'participant.update', 'participant', current_row.id::text,
      before_values, after_values, nullif(btrim(p_reason), ''));
  return after_values;
end;
$$;

-- approve: imported → approved (event must be open, CR-01 §4.1)
-- reject / withdraw: imported or approved → rejected / withdrawn (reason required)
-- reinstate: rejected or withdrawn → imported (needs approval again)
-- p_confirm_count must equal the number of participants that will change, or nothing changes.
create function public.admin_set_participant_status(
  p_event_id uuid, p_participant_ids uuid[], p_action text, p_confirm_count integer, p_reason text default null
)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  event public.events%rowtype;
  allowed public.participant_status[];
  target public.participant_status;
  changed integer;
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;
  if p_action not in ('approve', 'reject', 'withdraw', 'reinstate') or cardinality(p_participant_ids) not between 1 and 5000
    or char_length(p_reason) > 500
    or (p_action in ('reject', 'withdraw') and nullif(btrim(p_reason), '') is null) then
    raise exception 'Invalid status change' using errcode = '22023';
  end if;
  select * into event from public.events where id = p_event_id for update;
  if not found or event.status not in ('draft', 'open') or (p_action = 'approve' and event.status <> 'open') then
    raise exception 'The event does not allow this change' using errcode = 'PT409';
  end if;
  allowed := case p_action when 'approve' then '{imported}' when 'reinstate' then '{rejected,withdrawn}'
    else '{imported,approved}' end::public.participant_status[];
  target := case p_action when 'approve' then 'approved' when 'reject' then 'rejected'
    when 'withdraw' then 'withdrawn' else 'imported' end::public.participant_status;

  create temporary table status_changes on commit drop as
    select p.id, p.status as before_status from public.participants p
    where p.event_id = p_event_id and p.id = any(p_participant_ids) and p.status = any(allowed)
    for update;
  select count(*) into changed from status_changes;
  if changed <> p_confirm_count then
    drop table status_changes;
    raise exception 'The selection changed. Review the count again.' using errcode = 'PT409';
  end if;

  update public.participants p set status = target,
    approved_at = case when target = 'approved' then now() else null end,
    approved_by = case when target = 'approved' then auth.uid() else null end,
    updated_at = now()
  from status_changes c where p.id = c.id;
  insert into public.audit_logs (actor, actor_role, action, entity, entity_id, before, after, reason)
    select auth.uid(), 'admin', 'participant.' || p_action, 'participant', c.id::text,
      jsonb_build_object('status', c.before_status), jsonb_build_object('status', target), nullif(btrim(p_reason), '')
    from status_changes c;
  drop table status_changes;
  return changed;
end;
$$;

-- CR-01 §6.4 "Add without sending": one participant, never a silent duplicate.
-- Returns {code: 'added', id, participant_code} or {code: 'duplicate' | 'shared_email', matches: [...]}.
create function public.admin_add_participant(
  p_event_id uuid, p_fields jsonb, p_session_ids jsonb default '[]', p_allow_shared_email boolean default false
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  event public.events%rowtype;
  fields jsonb;
  session_ids uuid[];
  new_id uuid;
  code text;
  matches jsonb;
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;
  select * into event from public.events where id = p_event_id for update;
  if not found or event.status not in ('draft', 'open') then
    raise exception 'The event does not allow adding participants' using errcode = 'PT409';
  end if;
  if jsonb_typeof(p_fields) is distinct from 'object' or not (p_fields ? 'name' and p_fields ? 'email')
    or p_fields - array['name', 'email', 'roll_no', 'branch', 'contact_number', 'whatsapp_number', 'extra'] <> '{}'::jsonb then
    raise exception 'fields' using errcode = '22023';
  end if;
  if event.identity_field = 'roll_no' and not p_fields ? 'roll_no' then
    raise exception 'roll_no' using errcode = '22023';
  end if;
  fields := private.normalise_participant(p_fields, event.identity_field);
  session_ids := private.event_session_ids(event.id, coalesce(p_session_ids, '[]'));

  select jsonb_agg(jsonb_build_object('id', p.id, 'participant_code', p.participant_code, 'name', p.name,
      'email', p.email, 'roll_no', p.roll_no, 'status', p.status) order by p.participant_code) into matches
  from public.participants p
  where p.event_id = event.id and (
    (event.identity_field = 'email' and p.email = (fields ->> 'email'))
    or (fields ->> 'roll_no' is not null and p.roll_no = fields ->> 'roll_no'));
  if matches is not null then
    return jsonb_build_object('code', 'duplicate', 'matches', matches);
  end if;
  if not p_allow_shared_email then
    select jsonb_agg(jsonb_build_object('id', p.id, 'participant_code', p.participant_code, 'name', p.name,
        'email', p.email, 'roll_no', p.roll_no, 'status', p.status) order by p.participant_code) into matches
    from public.participants p where p.event_id = event.id and p.email = (fields ->> 'email');
    if matches is not null then
      return jsonb_build_object('code', 'shared_email', 'matches', matches);
    end if;
  end if;

  code := event.code_prefix || '-' || lpad(event.next_participant_seq::text, greatest(4, length(event.next_participant_seq::text)), '0');
  insert into public.participants (event_id, participant_code, name, email, roll_no, branch,
    contact_number, whatsapp_number, extra, source)
  values (event.id, code, fields ->> 'name', fields ->> 'email', fields ->> 'roll_no', fields ->> 'branch',
    fields ->> 'contact_number', fields ->> 'whatsapp_number', coalesce(fields -> 'extra', '{}'), 'manual')
  returning id into new_id;
  insert into public.participant_sessions (participant_id, session_id) select new_id, unnest(session_ids);
  update public.events set next_participant_seq = next_participant_seq + 1 where id = event.id;
  insert into public.audit_logs (actor, actor_role, action, entity, entity_id, after)
    values (auth.uid(), 'admin', 'participant.add', 'participant', new_id::text,
      fields || jsonb_build_object('participant_code', code, 'session_ids', to_jsonb(session_ids)));
  return jsonb_build_object('code', 'added', 'id', new_id, 'participant_code', code);
end;
$$;

revoke all on function
  public.admin_participants(uuid, text, text[], uuid, text, text, integer, integer),
  public.admin_participant_ids(uuid, text, text[], uuid, text, text),
  public.admin_participant_profile(uuid),
  public.admin_update_participant(uuid, jsonb, text),
  public.admin_set_participant_status(uuid, uuid[], text, integer, text),
  public.admin_add_participant(uuid, jsonb, jsonb, boolean)
from public, anon, authenticated;
grant execute on function
  public.admin_participants(uuid, text, text[], uuid, text, text, integer, integer),
  public.admin_participant_ids(uuid, text, text[], uuid, text, text),
  public.admin_participant_profile(uuid),
  public.admin_update_participant(uuid, jsonb, text),
  public.admin_set_participant_status(uuid, uuid[], text, integer, text),
  public.admin_add_participant(uuid, jsonb, jsonb, boolean)
to authenticated;

commit;
