begin;

create function public.admin_provision_event_volunteer(p_event_id uuid, p_email text, p_full_name text)
returns text
language plpgsql security definer
set search_path = ''
as $$
declare
  account record;
  profile public.profiles%rowtype;
  email_address text := lower(btrim(p_email));
  name_value text := btrim(p_full_name);
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;
  if email_address is null or char_length(email_address) > 254
    or email_address !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'
    or name_value is null or char_length(name_value) not between 1 and 120 then
    raise exception 'Valid volunteer name and email required' using errcode = '22023';
  end if;
  perform 1 from public.events where id = p_event_id and status <> 'archived' for share;
  if not found then
    raise exception 'Event is missing or archived' using errcode = '22023';
  end if;

  select u.id, u.email_confirmed_at, u.invited_at into account
    from auth.users u where lower(u.email) = email_address and u.deleted_at is null
    limit 1 for share;
  if not found then return 'missing'; end if;

  insert into public.profiles (id, full_name, role)
    values (account.id, name_value, 'volunteer')
  on conflict (id) do nothing
  returning * into profile;

  if found then
    insert into public.audit_logs (actor, actor_role, action, entity, entity_id, after)
    values (auth.uid(), 'admin', 'volunteer.provision', 'profile', account.id::text,
      jsonb_build_object('role', 'volunteer'));
  else
    select * into profile from public.profiles where id = account.id for share;
    if not found or profile.role <> 'volunteer' or not profile.active then return 'unavailable'; end if;
  end if;

  perform public.assign_event_volunteers(p_event_id, array[account.id]);
  if account.email_confirmed_at is not null then return 'assigned'; end if;
  if account.invited_at > now() - interval '1 minute' then return 'recent'; end if;
  return 'pending';
end;
$$;

revoke all on function public.admin_provision_event_volunteer(uuid, text, text) from public, anon, authenticated;
grant execute on function public.admin_provision_event_volunteer(uuid, text, text) to authenticated;

commit;
