-- M2 completion: duplicate and change resolution, session aliases, rollback and import history.
begin;

-- Pending reviews were staged without a review state. They expire after 24 hours anyway;
-- clearing them means the admin selects "Review rows" once more after this migration.
delete from public.import_batches where committed_at is null;

alter table public.import_rows
  add column state text not null default 'new'
    check (state in ('new', 'duplicate', 'changed', 'possible_duplicate')),
  add column match_participant_id uuid references public.participants on delete cascade;
alter table public.import_rows alter column state drop default;

alter table public.import_batches
  add column filename text check (char_length(filename) <= 255),
  add column counts jsonb,
  add column resolutions jsonb,
  add column added_count integer,
  add column updated_count integer,
  add column rolled_back_at timestamptz,
  add column rolled_back_by uuid references public.profiles on delete set null,
  add column rollback_reason text check (char_length(rollback_reason) <= 500);
update public.import_batches
  set resolutions = (select jsonb_agg(jsonb_build_object('row', number, 'action', 'import') order by number)
                     from unnest(selected_rows) as number),
      added_count = cardinality(selected_rows), updated_count = 0
  where committed_at is not null;
alter table public.import_batches drop constraint import_batches_check;
alter table public.import_batches drop column selected_rows;
alter table public.import_batches add constraint import_batches_committed_check
  check ((committed_at is null) = (resolutions is null) and (rolled_back_at is null or committed_at is not null));

-- Set whenever an existing registration is changed after it was created.
alter table public.participants add column updated_at timestamptz;

-- What an import overwrote, so the latest import can be undone.
create table public.import_updates (
  batch_id uuid not null references public.import_batches on delete cascade,
  participant_id uuid not null references public.participants on delete cascade,
  before jsonb not null,
  before_sessions uuid[] not null,
  primary key (batch_id, participant_id)
);

alter table public.sessions
  add column created_batch_id uuid references public.import_batches on delete set null,
  add column created_at timestamptz not null default now();

create table public.session_aliases (
  event_id uuid not null references public.events on delete cascade,
  alias_key text not null check (alias_key ~ '^[^[:space:]]+$'),
  session_id uuid not null references public.sessions on delete cascade,
  created_batch_id uuid references public.import_batches on delete set null,
  created_at timestamptz not null default now(),
  primary key (event_id, alias_key)
);

alter table public.import_updates enable row level security;
alter table public.session_aliases enable row level security;
revoke all on public.import_updates, public.session_aliases from public, anon, authenticated;

-- Admin reads (plan §11.1) used by the validator to compare sessions.
grant select on public.sessions, public.session_aliases, public.participant_sessions to authenticated;
create policy "Verified admins can read sessions"
  on public.sessions for select to authenticated using ((select private.is_admin()));
create policy "Verified admins can read session aliases"
  on public.session_aliases for select to authenticated using ((select private.is_admin()));
create policy "Verified admins can read participant sessions"
  on public.participant_sessions for select to authenticated using ((select private.is_admin()));

drop function public.stage_import(uuid, uuid, jsonb, text, text, jsonb);
create function public.stage_import(
  p_event_id uuid, p_actor uuid, p_mapping jsonb, p_identity text, p_timezone text, p_rows jsonb,
  p_filename text, p_counts jsonb
)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  staged_id uuid;
begin
  if not exists (select 1 from public.profiles where id = p_actor and active and role = 'admin') then
    raise exception 'Active admin required' using errcode = '42501';
  end if;

  perform 1 from public.events where id = p_event_id and status in ('draft', 'open')
    and csv_mapping = p_mapping and identity_field = p_identity and timezone = p_timezone for update;
  if not found then
    raise exception 'Event configuration changed' using errcode = 'PT409';
  end if;

  -- Keep one pending review per admin and event.
  delete from public.import_batches where event_id = p_event_id and created_by = p_actor and committed_at is null;
  insert into public.import_batches (event_id, created_by, mapping, identity_field, timezone, filename, counts)
    values (p_event_id, p_actor, p_mapping, p_identity, p_timezone,
      left(nullif(btrim(p_filename), ''), 255), p_counts)
    returning id into staged_id;
  insert into public.import_rows (batch_id, row_number, participant, sessions, state, match_participant_id)
    select staged_id, row."row", row."values", row.sessions, row.state,
      case when row.state = 'changed' then row.match end
    from jsonb_to_recordset(p_rows) as row("row" integer, "values" jsonb, sessions jsonb, state text, match uuid)
    where row.state in ('new', 'duplicate', 'changed', 'possible_duplicate');
  if exists (
    select 1 from public.import_rows r left join public.participants p on p.id = r.match_participant_id
    where r.batch_id = staged_id and r.state = 'changed' and p.event_id is distinct from p_event_id
  ) then
    raise exception 'Changed rows must match this event' using errcode = '22023';
  end if;
  return staged_id;
end;
$$;

-- Resolve one session name to a session of the event: an existing session, an alias,
-- an alias the admin chose in this commit, or a new session.
create function private.import_session(p_event_id uuid, p_batch_id uuid, p_name text, p_map jsonb)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  session_key text := regexp_replace(lower(p_name), '[[:space:]]', '', 'g');
  target uuid;
begin
  select id into target from public.sessions where event_id = p_event_id and normalized_name = session_key;
  if found then return target; end if;
  select session_id into target from public.session_aliases where event_id = p_event_id and alias_key = session_key;
  if found then return target; end if;
  if p_map ? session_key then
    select id into target from public.sessions where event_id = p_event_id and id = (p_map ->> session_key)::uuid;
    if not found then
      raise exception 'Choose a session from this event' using errcode = '22023';
    end if;
    insert into public.session_aliases (event_id, alias_key, session_id, created_batch_id)
      values (p_event_id, session_key, target, p_batch_id);
    return target;
  end if;
  insert into public.sessions (event_id, name, normalized_name, created_batch_id)
    values (p_event_id, p_name, session_key, p_batch_id) returning id into target;
  return target;
end;
$$;
revoke all on function private.import_session(uuid, uuid, text, jsonb) from public, anon, authenticated;

drop function public.import_commit(uuid, integer[]);
-- p_resolutions: [{ "row": 4, "action": "import" | "update", "merge": [7, 9] }]. Rows not listed are skipped.
--   import: new, duplicate or possible duplicate row becomes a new participant. "merge" adds the
--           sessions of other rows from the same duplicate group (those rows are not imported).
--   update: a changed row overwrites the mapped fields of the participant it matched.
-- p_session_map: { "<new session key>": "<existing session id>" } records an alias instead of a new session.
create function public.import_commit(p_batch_id uuid, p_resolutions jsonb, p_session_map jsonb default '{}')
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  batch public.import_batches%rowtype;
  event public.events%rowtype;
  mapped text[];
  item record;
  next_seq integer;
  new_id uuid;
  session_name text;
  added integer := 0;
  updated integer := 0;
  sessions_before integer;
  aliases_before integer;
  violated text;
  result jsonb;
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;

  if jsonb_typeof(p_resolutions) is distinct from 'array' or jsonb_array_length(p_resolutions) not between 1 and 2000
    or jsonb_typeof(coalesce(p_session_map, '{}')) <> 'object'
    or exists (
      select 1 from jsonb_array_elements(p_resolutions) as value
      where jsonb_typeof(value) <> 'object'
        or case when jsonb_typeof(value) = 'object' then value - array['row', 'action', 'merge'] <> '{}'::jsonb else false end
        or jsonb_typeof(value -> 'row') is distinct from 'number'
        or coalesce(value ->> 'action', '') not in ('import', 'update')
        or (value ? 'merge' and (jsonb_typeof(value -> 'merge') <> 'array' or value ->> 'action' <> 'import'
          or exists (select 1 from jsonb_array_elements(value -> 'merge') as merged where jsonb_typeof(merged) <> 'number')))
    )
    or exists (select 1 from jsonb_each(coalesce(p_session_map, '{}')) as entry
      where jsonb_typeof(entry.value) <> 'string'
        or entry.value #>> '{}' !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$') then
    raise exception 'Invalid import decisions' using errcode = '22023';
  end if;

  select * into batch from public.import_batches where id = p_batch_id and created_by = auth.uid();
  if not found then
    raise exception 'Review again before importing' using errcode = 'PT409';
  end if;
  select * into event from public.events where id = batch.event_id for update;
  select * into batch from public.import_batches where id = p_batch_id and created_by = auth.uid();
  if not found then
    raise exception 'Review again before importing' using errcode = 'PT409';
  end if;

  -- A retried request after a lost response returns the original outcome.
  if batch.committed_at is not null and batch.rolled_back_at is null and batch.resolutions = p_resolutions then
    return jsonb_build_object('added', batch.added_count, 'updated', batch.updated_count);
  end if;
  if batch.committed_at is not null or batch.created_at < now() - interval '24 hours'
    or event.status not in ('draft', 'open') or event.csv_mapping is distinct from batch.mapping
    or event.identity_field <> batch.identity_field or event.timezone <> batch.timezone then
    raise exception 'Review again before importing' using errcode = 'PT409';
  end if;

  drop table if exists pg_temp.import_decisions;
  create temporary table import_decisions on commit drop as
    select (value ->> 'row')::integer as row_number, value ->> 'action' as action,
      coalesce((select array_agg(distinct merged::text::integer) from jsonb_array_elements(value -> 'merge') as merged), '{}') as merge_rows
    from jsonb_array_elements(p_resolutions) as value;

  if (select count(*) from import_decisions) <> (select count(distinct row_number) from import_decisions)
    -- every row exists in the batch and the action suits its review state
    or exists (
      select 1 from import_decisions d
      left join public.import_rows r on r.batch_id = p_batch_id and r.row_number = d.row_number
      where r.row_number is null
        or (d.action = 'import' and r.state not in ('new', 'duplicate', 'possible_duplicate'))
        or (d.action = 'update' and (r.state <> 'changed' or r.match_participant_id is null))
    )
    -- merged rows are other, unselected rows of the same duplicate group, used once
    or exists (
      select 1 from import_decisions d cross join lateral unnest(d.merge_rows) as merged(row_number)
      join public.import_rows main on main.batch_id = p_batch_id and main.row_number = d.row_number
      left join public.import_rows other on other.batch_id = p_batch_id and other.row_number = merged.row_number
      where other.row_number is null or other.state <> 'duplicate' or main.state <> 'duplicate'
        or merged.row_number in (select row_number from import_decisions)
        or not (other.participant ->> 'email' = main.participant ->> 'email'
          or other.participant ->> 'roll_no' = main.participant ->> 'roll_no')
    )
    or (select count(*) from import_decisions, unnest(merge_rows)) <> (select count(distinct m) from import_decisions, unnest(merge_rows) as m)
    or exists (
      select r.match_participant_id from import_decisions d
      join public.import_rows r on r.batch_id = p_batch_id and r.row_number = d.row_number
      where d.action = 'update' group by 1 having count(*) > 1
    ) then
    raise exception 'Invalid import decisions' using errcode = '22023';
  end if;

  -- Anything registered or edited since the review makes the review stale.
  if exists (
    select 1 from import_decisions d
    join public.import_rows r on r.batch_id = p_batch_id and r.row_number = d.row_number
    join public.participants p on p.event_id = event.id
      and (p.created_at >= batch.created_at or p.updated_at >= batch.created_at)
      and (lower(p.email::text) = r.participant ->> 'email' or p.roll_no = r.participant ->> 'roll_no'
        or p.contact_number = r.participant ->> 'contact_number'
        or (lower(p.name) = lower(r.participant ->> 'name') and lower(p.branch) = lower(r.participant ->> 'branch'))
        or p.id = r.match_participant_id)
  ) or exists (
    select 1 from import_decisions d
    join public.import_rows r on r.batch_id = p_batch_id and r.row_number = d.row_number
    left join public.participants p on p.id = r.match_participant_id and p.event_id = event.id
    where d.action = 'update' and p.id is null
  ) then
    raise exception 'Review again before importing' using errcode = 'PT409';
  end if;

  if exists (
    select 1 from import_decisions d
    join public.import_rows r on r.batch_id = p_batch_id and r.row_number = d.row_number
    where r.participant ->> 'roll_no' is not null
    group by r.participant ->> 'roll_no' having count(*) > 1
  ) then
    raise exception 'Select one row per roll number' using errcode = '23505';
  end if;

  select count(*) into sessions_before from public.sessions where event_id = event.id;
  select count(*) into aliases_before from public.session_aliases where event_id = event.id;
  mapped := array(select value ->> 'field' from jsonb_array_elements(batch.mapping) as value);
  next_seq := event.next_participant_seq;

  begin
    for item in
      select d.action, r.match_participant_id, value.*,
        (select coalesce(jsonb_agg(name order by position), '[]') from (
          select distinct on (regexp_replace(lower(name), '[[:space:]]', '', 'g')) name, position
          from (
            select name, ordinality + case when rows.row_number = d.row_number then 0 else rows.row_number end * 1000 as position
            from public.import_rows rows
            cross join lateral jsonb_array_elements_text(rows.sessions) with ordinality as session(name, ordinality)
            where rows.batch_id = p_batch_id and (rows.row_number = d.row_number or rows.row_number = any(d.merge_rows))
          ) as names
          order by regexp_replace(lower(name), '[[:space:]]', '', 'g'), position
        ) as unique_names) as session_names
      from import_decisions d
      join public.import_rows r on r.batch_id = p_batch_id and r.row_number = d.row_number
      cross join lateral jsonb_to_record(r.participant) as value(
        name text, email text, roll_no text, branch text, contact_number text, whatsapp_number text,
        feedback text, registered_at timestamptz, extra jsonb
      )
      order by d.row_number
    loop
      if item.action = 'import' then
        insert into public.participants (
          event_id, import_batch_id, participant_code, name, email, roll_no, branch,
          contact_number, whatsapp_number, feedback, registered_at, extra
        ) values (
          event.id, p_batch_id, event.code_prefix || '-' || lpad(next_seq::text, greatest(4, length(next_seq::text)), '0'),
          item.name, item.email, item.roll_no, item.branch, item.contact_number,
          item.whatsapp_number, item.feedback, item.registered_at, coalesce(item.extra, '{}')
        ) returning id into new_id;
        next_seq := next_seq + 1;
        added := added + 1;
      else
        new_id := item.match_participant_id;
        insert into public.import_updates (batch_id, participant_id, before, before_sessions)
          select p_batch_id, p.id, to_jsonb(p),
            coalesce((select array_agg(session_id) from public.participant_sessions where participant_id = p.id), '{}')
          from public.participants p where p.id = new_id;
        update public.participants p set
          name = case when 'name' = any(mapped) then item.name else p.name end,
          email = case when 'email' = any(mapped) then item.email else p.email end,
          roll_no = case when 'roll_no' = any(mapped) then item.roll_no else p.roll_no end,
          branch = case when 'branch' = any(mapped) then item.branch else p.branch end,
          contact_number = case when 'phone' = any(mapped) then item.contact_number else p.contact_number end,
          whatsapp_number = case when 'whatsapp' = any(mapped) then item.whatsapp_number else p.whatsapp_number end,
          feedback = case when 'feedback' = any(mapped) then item.feedback else p.feedback end,
          registered_at = case when 'registered_at' = any(mapped) then item.registered_at else p.registered_at end,
          extra = p.extra || coalesce(item.extra, '{}'),
          updated_at = now()
        where p.id = new_id;
        if 'sessions' = any(mapped) then
          delete from public.participant_sessions where participant_id = new_id;
        end if;
        updated := updated + 1;
      end if;

      if item.action = 'import' or 'sessions' = any(mapped) then
        for session_name in select jsonb_array_elements_text(item.session_names) loop
          insert into public.participant_sessions (participant_id, session_id)
            values (new_id, private.import_session(event.id, p_batch_id, session_name, coalesce(p_session_map, '{}')))
            on conflict do nothing;
        end loop;
      end if;
    end loop;
  exception when unique_violation then
    get stacked diagnostics violated = constraint_name;
    if violated = 'participants_roll_uq' then
      raise exception 'Select one row per roll number' using errcode = '23505';
    end if;
    raise;
  end;

  -- Snapshots stay while the batch is committed: undoing a later import makes this one
  -- the latest again, and it must still be possible to undo it.
  update public.events set next_participant_seq = next_seq where id = event.id;
  update public.import_batches set committed_at = clock_timestamp(), resolutions = p_resolutions,
    added_count = added, updated_count = updated where id = p_batch_id;
  delete from public.import_rows where batch_id = p_batch_id;

  result := jsonb_build_object('added', added, 'updated', updated);
  insert into public.audit_logs (actor, actor_role, action, entity, entity_id, after)
    values (auth.uid(), 'admin', 'import.commit', 'import_batch', p_batch_id::text, result || jsonb_build_object(
      'event_id', event.id, 'filename', batch.filename,
      'sessions_created', (select count(*) from public.sessions where event_id = event.id) - sessions_before,
      'aliases_created', (select count(*) from public.session_aliases where event_id = event.id) - aliases_before,
      'skipped', (batch.counts ->> 'rows')::integer - (select count(*) from import_decisions)));
  return result;
end;
$$;

-- Undo the event's latest import while none of its participants has been approved or edited.
-- (Attendance and QR tokens reference participants, so they also block the delete.)
create function public.import_rollback(p_batch_id uuid, p_reason text default null)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  batch public.import_batches%rowtype;
  event public.events%rowtype;
  removed integer;
  restored integer;
  result jsonb;
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;
  if char_length(p_reason) > 500 then
    raise exception 'Reason is too long' using errcode = '22023';
  end if;
  select * into batch from public.import_batches where id = p_batch_id;
  if not found then
    raise exception 'Import not found' using errcode = 'PT404';
  end if;
  select * into event from public.events where id = batch.event_id for update;
  select * into batch from public.import_batches where id = p_batch_id;
  if batch.rolled_back_at is not null then
    return jsonb_build_object('removed', batch.added_count, 'restored', batch.updated_count);
  end if;

  if batch.committed_at is null or event.status not in ('draft', 'open')
    or exists (select 1 from public.import_batches later where later.event_id = event.id
      and later.committed_at > batch.committed_at and later.rolled_back_at is null)
    or exists (select 1 from public.participants p where p.import_batch_id = batch.id
      and (p.status <> 'imported' or p.approved_at is not null or p.updated_at > batch.committed_at))
    or exists (select 1 from public.import_updates u join public.participants p on p.id = u.participant_id
      where u.batch_id = batch.id and (p.status <> 'imported' or p.updated_at > batch.committed_at))
    or (select count(*) from public.import_updates where batch_id = batch.id) <> batch.updated_count then
    raise exception 'This import can no longer be undone' using errcode = 'PT409';
  end if;

  begin
    delete from public.participants where import_batch_id = batch.id;
    get diagnostics removed = row_count;
  exception when foreign_key_violation then
    raise exception 'This import can no longer be undone' using errcode = 'PT409';
  end;

  update public.participants p set
    name = old.name, email = old.email, roll_no = old.roll_no, branch = old.branch,
    contact_number = old.contact_number, whatsapp_number = old.whatsapp_number, feedback = old.feedback,
    registered_at = old.registered_at, extra = old.extra, updated_at = old.updated_at
  from public.import_updates u
  cross join lateral jsonb_populate_record(null::public.participants, u.before) as old
  where u.batch_id = batch.id and p.id = u.participant_id;
  get diagnostics restored = row_count;
  delete from public.participant_sessions ps using public.import_updates u
    where u.batch_id = batch.id and ps.participant_id = u.participant_id;
  insert into public.participant_sessions (participant_id, session_id)
    select u.participant_id, session_id from public.import_updates u, unnest(u.before_sessions) as session_id
    where u.batch_id = batch.id
      and exists (select 1 from public.sessions s where s.id = session_id);
  delete from public.import_updates where batch_id = batch.id;

  delete from public.session_aliases where created_batch_id = batch.id;
  delete from public.sessions s where s.created_batch_id = batch.id
    and not exists (select 1 from public.participant_sessions ps where ps.session_id = s.id)
    and not exists (select 1 from public.session_aliases a where a.session_id = s.id);

  -- Codes of removed participants were never sent (nobody was approved), so numbering
  -- continues from the highest code still in use.
  update public.events set next_participant_seq = coalesce((
    select max(substring(participant_code from '-([0-9]+)$')::integer) from public.participants where event_id = event.id
  ), 0) + 1 where id = event.id;

  update public.import_batches set rolled_back_at = now(), rolled_back_by = auth.uid(),
    rollback_reason = nullif(btrim(p_reason), '') where id = batch.id;
  result := jsonb_build_object('removed', removed, 'restored', restored);
  insert into public.audit_logs (actor, actor_role, action, entity, entity_id, after, reason)
    values (auth.uid(), 'admin', 'import.rollback', 'import_batch', batch.id::text,
      result || jsonb_build_object('event_id', event.id, 'filename', batch.filename), nullif(btrim(p_reason), ''));
  return result;
end;
$$;

create function public.admin_import_history(p_event_id uuid)
returns table (
  id uuid, filename text, imported_by text, committed_at timestamptz, added integer, updated integer,
  rolled_back_at timestamptz, can_undo boolean, timezone text
)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;
  return query
    select b.id, b.filename, p.full_name, b.committed_at, b.added_count, b.updated_count, b.rolled_back_at,
      b.rolled_back_at is null and e.status in ('draft', 'open')
        and b.committed_at = max(b.committed_at) filter (where b.rolled_back_at is null) over ()
        and not exists (select 1 from public.participants x where x.import_batch_id = b.id
          and (x.status <> 'imported' or x.approved_at is not null or x.updated_at > b.committed_at))
        and not exists (select 1 from public.import_updates u join public.participants x on x.id = u.participant_id
          where u.batch_id = b.id and (x.status <> 'imported' or x.updated_at > b.committed_at)),
      e.timezone
    from public.import_batches b
    join public.events e on e.id = b.event_id
    left join public.profiles p on p.id = b.created_by
    where b.event_id = p_event_id and b.committed_at is not null
    order by b.committed_at desc
    limit 50;
end;
$$;

-- Sessions and aliases the validator compares against (admin only).
revoke all on function public.stage_import(uuid, uuid, jsonb, text, text, jsonb, text, jsonb) from public, anon, authenticated;
grant execute on function public.stage_import(uuid, uuid, jsonb, text, text, jsonb, text, jsonb) to service_role;
revoke all on function public.import_commit(uuid, jsonb, jsonb), public.import_rollback(uuid, text),
  public.admin_import_history(uuid) from public, anon, authenticated;
grant execute on function public.import_commit(uuid, jsonb, jsonb), public.import_rollback(uuid, text),
  public.admin_import_history(uuid) to authenticated;

commit;
