begin;

create type public.app_role as enum ('admin', 'volunteer');

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  full_name text not null check (length(btrim(full_name)) > 0),
  role public.app_role not null,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

alter table public.profiles enable row level security;
revoke all on public.profiles from public, anon, authenticated;
grant select on public.profiles to authenticated;

create policy "Active staff can read their own profile"
  on public.profiles for select
  to authenticated
  using (active and id = (select auth.uid()));

commit;
