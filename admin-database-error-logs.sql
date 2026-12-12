-- Admin-only diagnostics for database/schema failures surfaced by the website.
-- Run this file once in Supabase SQL Editor.
begin;

create table if not exists public.admin_database_error_logs (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  user_id uuid not null references auth.users(id) on delete cascade,
  page_path text not null default '/' check (char_length(page_path) <= 200),
  action text not null default 'Database operation' check (char_length(action) <= 160),
  error_code text not null default '' check (char_length(error_code) <= 50),
  error_message text not null check (char_length(error_message) <= 500),
  schema_hint text not null default '' check (char_length(schema_hint) <= 200)
);

create index if not exists admin_database_error_logs_created_at_idx
  on public.admin_database_error_logs (created_at desc);
create index if not exists admin_database_error_logs_user_created_at_idx
  on public.admin_database_error_logs (user_id, created_at desc);

alter table public.admin_database_error_logs enable row level security;
revoke all on table public.admin_database_error_logs from public, anon, authenticated;
grant select, insert on table public.admin_database_error_logs to authenticated;

drop policy if exists "Users may submit their own database diagnostics" on public.admin_database_error_logs;
create policy "Users may submit their own database diagnostics"
  on public.admin_database_error_logs for insert to authenticated
  with check (user_id = (select auth.uid()));

drop policy if exists "ALEE admins may read database diagnostics" on public.admin_database_error_logs;
create policy "ALEE admins may read database diagnostics"
  on public.admin_database_error_logs for select to authenticated
  using (
    lower(coalesce((select auth.jwt() ->> 'email'), '')) in
      ('aleeshopping2026@gmail.com', 'aleeshopping@gmail.com')
  );

create or replace function public.enforce_admin_database_error_log_rate()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  recent_count integer;
begin
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(new.user_id::text, 0)
  );

  select pg_catalog.count(*)::integer into recent_count
  from public.admin_database_error_logs
  where user_id = new.user_id and created_at > pg_catalog.now() - interval '1 minute';

  if recent_count >= 20 then
    raise exception 'Too many database diagnostic reports' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

revoke all on function public.enforce_admin_database_error_log_rate() from public, anon, authenticated;
drop trigger if exists enforce_admin_database_error_log_rate on public.admin_database_error_logs;
create trigger enforce_admin_database_error_log_rate
  before insert on public.admin_database_error_logs
  for each row execute function public.enforce_admin_database_error_log_rate();

commit;