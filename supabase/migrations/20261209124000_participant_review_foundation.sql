begin;

create schema if not exists extensions;
create extension if not exists citext with schema extensions;
set local search_path = public, extensions;

create type public.participant_status as enum ('imported', 'approved', 'rejected', 'withdrawn');
create table public.participants (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events on delete cascade,
  participant_code text not null,
  name text not null,
  certificate_name text,
  email citext not null,
  roll_no text,
  branch text,
  contact_number text,
  whatsapp_number text,
  feedback text,
  registered_at timestamptz,
  status public.participant_status not null default 'imported',
  approved_at timestamptz,
  approved_by uuid references public.profiles on delete set null,
  email_bad boolean not null default false,
  extra jsonb not null default '{}'::jsonb,
  source text not null default 'csv' check (source in ('csv', 'manual')),
  created_at timestamptz not null default now(),
  unique (event_id, participant_code)
);
create unique index participants_roll_uq on public.participants (event_id, roll_no) where roll_no is not null;
create index participants_email_idx on public.participants (event_id, email);

alter table public.participants enable row level security;
revoke all on public.participants from public, anon, authenticated;
grant select on public.participants to authenticated;
create policy "Verified admins can read participants"
  on public.participants for select to authenticated using ((select private.is_admin()));

create function public.admin_import_context(p_event_id uuid)
returns table (identity_field text, mapping jsonb, timezone text)
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if not private.is_admin() then
    raise exception 'Active admin authentication required' using errcode = '42501';
  end if;
  return query
    select e.identity_field, e.csv_mapping, e.timezone from public.events e
    where e.id = p_event_id and e.status in ('draft', 'open');
end;
$$;

revoke all on function public.admin_import_context(uuid) from public, anon, authenticated;
grant execute on function public.admin_import_context(uuid) to authenticated;

commit;
