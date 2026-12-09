begin;

create table public.import_batches (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events on delete cascade,
  created_by uuid references public.profiles on delete set null,
  mapping jsonb not null,
  identity_field text not null,
  timezone text not null,
  created_at timestamptz not null default now(),
  committed_at timestamptz,
  selected_rows integer[],
  check ((committed_at is null) = (selected_rows is null))
);

create table public.import_rows (
  batch_id uuid not null references public.import_batches on delete cascade,
  row_number integer not null,
  participant jsonb not null,
  sessions jsonb not null,
  primary key (batch_id, row_number)
);

alter table public.participants add column import_batch_id uuid references public.import_batches on delete set null;

create table public.sessions (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events on delete cascade,
  name text not null,
  normalized_name text not null,
  unique (event_id, normalized_name)
);

create table public.participant_sessions (
  participant_id uuid not null references public.participants on delete cascade,
  session_id uuid not null references public.sessions on delete cascade,
  primary key (participant_id, session_id)
);

alter table public.import_batches enable row level security;
alter table public.import_rows enable row level security;
alter table public.sessions enable row level security;
alter table public.participant_sessions enable row level security;
revoke all on public.import_batches, public.import_rows, public.sessions, public.participant_sessions from public, anon, authenticated;

create function public.stage_import(
  p_event_id uuid, p_actor uuid, p_mapping jsonb, p_identity text, p_timezone text, p_rows jsonb
)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  batch_id uuid;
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
  insert into public.import_batches (event_id, created_by, mapping, identity_field, timezone)
    values (p_event_id, p_actor, p_mapping, p_identity, p_timezone) returning id into batch_id;
  insert into public.import_rows (batch_id, row_number, participant, sessions)
    select batch_id, row."row", row."values", row.sessions
    from jsonb_to_recordset(p_rows) as row("row" integer, "values" jsonb, sessions jsonb, state text)
    where row.state in ('new', 'duplicate');
  return batch_id;
end;
$$;

create function public.import_commit(p_batch_id uuid, p_rows integer[])
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  batch public.import_batches%rowtype;
  event public.events%rowtype;
  selected integer[];
  start_seq integer;
  imported record;
  new_id uuid;
  session_name text;
  session_key text;
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;

  select coalesce(array_agg(distinct number order by number), '{}') into selected from unnest(p_rows) as number;
  if cardinality(selected) not between 1 and 2000 or array_position(selected, null) is not null then
    raise exception 'Select valid rows' using errcode = '22023';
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
  if batch.committed_at is not null and batch.selected_rows = selected then
    return cardinality(selected);
  end if;
  if batch.committed_at is not null or batch.created_at < now() - interval '24 hours'
    or event.status not in ('draft', 'open') or event.csv_mapping is distinct from batch.mapping
    or event.identity_field <> batch.identity_field or event.timezone <> batch.timezone
    or (select count(*) from public.import_rows where batch_id = p_batch_id and row_number = any(selected)) <> cardinality(selected) then
    raise exception 'Review again before importing' using errcode = 'PT409';
  end if;

  if exists (
    select 1 from public.import_rows r
    join public.participants p on p.event_id = event.id and (
      lower(p.email::text) = r.participant->>'email'
      or p.roll_no = r.participant->>'roll_no'
      or p.contact_number = r.participant->>'contact_number'
      or (lower(p.name) = lower(r.participant->>'name') and lower(p.branch) = lower(r.participant->>'branch'))
    )
    where r.batch_id = p_batch_id and r.row_number = any(selected)
  ) then
    raise exception 'Selected rows match existing registrations' using errcode = 'PT409';
  end if;

  if exists (
    select 1 from public.import_rows r where r.batch_id = p_batch_id and r.row_number = any(selected)
    and r.participant->>'roll_no' is not null
    group by r.participant->>'roll_no' having count(*) > 1
  ) then
    raise exception 'Select one row per roll number' using errcode = '23505';
  end if;

  start_seq := event.next_participant_seq;
  for imported in
    select r.sessions, value.* from public.import_rows r
    cross join lateral jsonb_to_record(r.participant) as value(
      name text, email text, roll_no text, branch text, contact_number text, whatsapp_number text,
      feedback text, registered_at timestamptz, extra jsonb
    )
    where r.batch_id = p_batch_id and r.row_number = any(selected) order by r.row_number
  loop
    insert into public.participants (
      event_id, import_batch_id, participant_code, name, email, roll_no, branch,
      contact_number, whatsapp_number, feedback, registered_at, extra
    ) values (
      event.id, p_batch_id, event.code_prefix || '-' || lpad(start_seq::text, greatest(4, length(start_seq::text)), '0'),
      imported.name, imported.email, imported.roll_no, imported.branch, imported.contact_number,
      imported.whatsapp_number, imported.feedback, imported.registered_at, imported.extra
    ) returning id into new_id;
    start_seq := start_seq + 1;

    for session_name in select jsonb_array_elements_text(imported.sessions) loop
      session_key := regexp_replace(lower(session_name), '[[:space:]]', '', 'g');
      insert into public.sessions (event_id, name, normalized_name) values (event.id, session_name, session_key)
        on conflict (event_id, normalized_name) do nothing;
      insert into public.participant_sessions (participant_id, session_id)
        select new_id, id from public.sessions where event_id = event.id and normalized_name = session_key
        on conflict do nothing;
    end loop;
  end loop;

  update public.events set next_participant_seq = start_seq where id = event.id;
  update public.import_batches set committed_at = now(), selected_rows = selected where id = p_batch_id;
  delete from public.import_rows where batch_id = p_batch_id;
  insert into public.audit_logs (actor, actor_role, action, entity, entity_id, after)
    values (auth.uid(), 'admin', 'import.commit', 'import_batch', p_batch_id::text,
      jsonb_build_object('event_id', event.id, 'participants_added', cardinality(selected)));
  return cardinality(selected);
end;
$$;

revoke all on function public.stage_import(uuid, uuid, jsonb, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.stage_import(uuid, uuid, jsonb, text, text, jsonb) to service_role;
revoke all on function public.import_commit(uuid, integer[]) from public, anon, authenticated;
grant execute on function public.import_commit(uuid, integer[]) to authenticated;

commit;
