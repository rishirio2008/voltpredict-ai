-- Run this in your Supabase project: SQL Editor -> New query -> paste -> Run.

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text,
  name text,
  city text,
  occupants integer default 4,
  tariff text default 'domestic',
  consumer_number text,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

create table if not exists public.user_data (
  user_id uuid primary key references auth.users(id) on delete cascade,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz default now()
);

alter table public.profiles enable row level security;
alter table public.user_data enable row level security;

drop policy if exists "profiles own row" on public.profiles;
create policy "profiles own row" on public.profiles
  for all using (auth.uid() = id) with check (auth.uid() = id);

drop policy if exists "user_data own row" on public.user_data;
create policy "user_data own row" on public.user_data
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- Allow the app to read/write its own profile and data after sign-in.
grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on public.profiles to authenticated;
grant select, insert, update, delete on public.user_data to authenticated;
