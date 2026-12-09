begin;

create function public.admin_csv_mapping(p_event_id uuid)
returns table (identity_field text, mapping jsonb)
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;
  return query
    select e.identity_field, e.csv_mapping from public.events e
    where e.id = p_event_id and e.status <> 'archived';
end;
$$;

create function public.admin_save_csv_mapping(p_event_id uuid, p_mapping jsonb)
returns boolean
language plpgsql security definer
set search_path = ''
as $$
declare
  event_record public.events%rowtype;
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;
  select * into event_record from public.events where id = p_event_id for update;
  if not found or event_record.status = 'archived'
    or jsonb_typeof(p_mapping) is distinct from 'array' then
    raise exception 'Invalid event or mapping' using errcode = '22023';
  end if;

  if jsonb_array_length(p_mapping) not between 2 and 100 or pg_column_size(p_mapping) > 65_536
    or exists (
      select 1 from jsonb_array_elements(p_mapping) as item
      where jsonb_typeof(item) <> 'object'
        or case when jsonb_typeof(item) = 'object' then
          item - array['header', 'field', 'label', 'key', 'showOnScan', 'includeInExports', 'splitSessions', 'dateFormat'] <> '{}'::jsonb
          else false end
        or jsonb_typeof(item -> 'header') is distinct from 'string'
        or jsonb_typeof(item -> 'field') is distinct from 'string'
        or nullif(btrim(item ->> 'header'), '') is null or char_length(item ->> 'header') > 240
        or coalesce(item ->> 'field', '') not in (
          'name', 'email', 'roll_no', 'branch', 'phone', 'whatsapp', 'sessions',
          'registered_at', 'feedback', 'extra', 'ignore'
        )
        or (item ->> 'field' = 'extra' and (
          coalesce(item ->> 'label', '') !~ '[^[:space:]]' or char_length(item ->> 'label') > 80
          or coalesce(item ->> 'key', '') !~ '^[a-z0-9]+(_[a-z0-9]+)*$'
          or jsonb_typeof(item -> 'showOnScan') is distinct from 'boolean'
          or jsonb_typeof(item -> 'includeInExports') is distinct from 'boolean'
        ))
        or (item ->> 'field' = 'sessions' and jsonb_typeof(item -> 'splitSessions') is distinct from 'boolean')
        or (item ->> 'field' = 'registered_at'
          and coalesce(item ->> 'dateFormat', '') not in ('auto', 'day_first', 'month_first', 'iso'))
    )
    or (select count(distinct lower(btrim(item ->> 'header'))) from jsonb_array_elements(p_mapping) as item)
      <> jsonb_array_length(p_mapping)
    or exists (
      select item ->> 'field' from jsonb_array_elements(p_mapping) as item
      where item ->> 'field' not in ('extra', 'ignore')
      group by 1 having count(*) > 1
    )
    or exists (
      select item ->> 'key' from jsonb_array_elements(p_mapping) as item
      where item ->> 'field' = 'extra' group by 1 having count(*) > 1
    )
    or not p_mapping @> '[{"field":"name"},{"field":"email"}]'::jsonb
    or (event_record.identity_field = 'roll_no' and not p_mapping @> '[{"field":"roll_no"}]'::jsonb) then
    raise exception 'Invalid CSV column mapping' using errcode = '22023';
  end if;

  if event_record.csv_mapping is not distinct from p_mapping then return false; end if;
  update public.events set csv_mapping = p_mapping where id = p_event_id;
  insert into public.audit_logs (actor, actor_role, action, entity, entity_id, before, after)
  values (auth.uid(), 'admin', 'event.csv_mapping_save', 'event', p_event_id::text, event_record.csv_mapping, p_mapping);
  return true;
end;
$$;

revoke all on function public.admin_csv_mapping(uuid), public.admin_save_csv_mapping(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.admin_csv_mapping(uuid), public.admin_save_csv_mapping(uuid, jsonb) to authenticated;

commit;
