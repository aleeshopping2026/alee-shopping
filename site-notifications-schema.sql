-- In-site notification inbox for chat messages and order events.
-- Run once in Supabase Dashboard > SQL Editor.
create table if not exists public.site_notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  source_key text not null unique,
  kind text not null check (kind in ('message', 'order', 'order_update', 'announcement')),
  title text not null,
  body text not null default '',
  href text not null default 'index.html',
  conversation_id text,
  order_id text,
  is_read boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists site_notifications_user_created_idx
  on public.site_notifications (user_id, created_at desc);
create index if not exists site_notifications_unread_idx
  on public.site_notifications (user_id, created_at desc)
  where is_read = false;

alter table public.site_notifications enable row level security;
revoke all on public.site_notifications from anon;
revoke all on public.site_notifications from authenticated;
grant select on public.site_notifications to authenticated;
grant update (is_read) on public.site_notifications to authenticated;
grant all on public.site_notifications to service_role;

drop policy if exists "Users read their own site notifications" on public.site_notifications;
create policy "Users read their own site notifications"
  on public.site_notifications for select to authenticated
  using (auth.uid() = user_id);

drop policy if exists "Users mark their own site notifications read" on public.site_notifications;
create policy "Users mark their own site notifications read"
  on public.site_notifications for update to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

do $$
begin
  alter publication supabase_realtime add table public.site_notifications;
exception
  when duplicate_object then null;
  when undefined_object then null;
end;
$$;
