-- Admin sends a staff member a fresh link to set their password: a new invitation when they never
-- accepted the first one, otherwise a password reset link. This RPC authorises and audits; the
-- admin-users function sends the email through Supabase Auth.
create function public.admin_staff_access_link(p_profile_id uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  target record;
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;
  select p.id, p.active, u.email, u.email_confirmed_at into target
    from public.profiles p join auth.users u on u.id = p.id
    where p.id = p_profile_id and u.deleted_at is null;
  if not found or target.email is null then
    raise exception 'Staff account not found' using errcode = 'P0002';
  end if;
  if p_profile_id = auth.uid() then return jsonb_build_object('result', 'self'); end if;
  if not target.active then return jsonb_build_object('result', 'inactive'); end if;
  if exists (select 1 from public.audit_logs where action = 'staff.access_link'
      and entity_id = p_profile_id::text and at > now() - interval '1 minute') then
    return jsonb_build_object('result', 'recent');
  end if;

  insert into public.audit_logs (actor, actor_role, action, entity, entity_id, after)
  values (auth.uid(), 'admin', 'staff.access_link', 'profile', p_profile_id::text,
    jsonb_build_object('kind', case when target.email_confirmed_at is null then 'invite' else 'recovery' end));
  return jsonb_build_object('result', 'ok', 'email', target.email,
    'kind', case when target.email_confirmed_at is null then 'invite' else 'recovery' end);
end;
$$;

revoke all on function public.admin_staff_access_link(uuid) from public, anon, authenticated;
grant execute on function public.admin_staff_access_link(uuid) to authenticated;
