-- In-site notification inbox for chat, orders, shop followers and new shops.
-- Run in Supabase Dashboard > SQL Editor after the chat, group chat, shop,
-- social/follow, and store-order schemas have been installed. Safe to rerun.
create table if not exists public.site_notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  source_key text not null unique,
  kind text not null check (kind in ('message', 'order', 'order_update', 'follow', 'shop', 'announcement')),
  title text not null,
  body text not null default '',
  href text not null default 'index.html',
  conversation_id text,
  order_id text,
  is_read boolean not null default false,
  created_at timestamptz not null default now()
);

alter table public.site_notifications drop constraint if exists site_notifications_kind_check;
alter table public.site_notifications add constraint site_notifications_kind_check
  check (kind in ('message', 'order', 'order_update', 'follow', 'shop', 'announcement'));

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

-- The triggers below need the existing ALEE chat, shop, follow, and order tables.
do $$
begin
  if to_regclass('public.seller_messages') is null
    or to_regclass('public.seller_conversations') is null
    or to_regclass('public.seller_chat_group_members') is null
    or to_regclass('public.seller_chat_preferences') is null
    or to_regclass('public.shop_follows') is null
    or to_regclass('public.seller_shops') is null
    or to_regclass('public.store_orders') is null then
    raise exception 'Run the existing seller chat, group chat, shop, shop social, and seller orders schemas before this notification schema.';
  end if;
end;
$$;

alter table public.seller_chat_preferences add column if not exists mute_until timestamptz;

create or replace function public.alee_site_message_notification()
returns trigger
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
declare
  v_buyer_id uuid;
  v_seller_id uuid;
  v_shop_id uuid;
  v_is_group boolean;
  v_buyer_label text;
  v_recipients uuid[];
  v_recipient_id uuid;
  v_title text;
  v_preview text;
begin
  if coalesce(new.deleted_for_everyone, false)
    or coalesce(new.body, '') like '🛒 New order%' then
    return new;
  end if;

  select c.buyer_id, c.seller_id, c.shop_id, c.is_group, c.buyer_label
    into v_buyer_id, v_seller_id, v_shop_id, v_is_group, v_buyer_label
  from public.seller_conversations c
  where c.id = new.conversation_id;
  if not found then return new; end if;

  if coalesce(v_is_group, false) then
    select array_agg(gm.user_id) into v_recipients
    from public.seller_chat_group_members gm
    where gm.conversation_id = new.conversation_id and gm.user_id <> new.sender_id;
    select coalesce(nullif(btrim(new.sender_label), ''), nullif(u.raw_user_meta_data ->> 'full_name', ''), 'Group member')
      into v_title from auth.users u where u.id = new.sender_id;
    v_title := coalesce(v_title, 'Group member');
  else
    v_recipients := array_remove(array[v_buyer_id, v_seller_id], new.sender_id);
    if new.sender_id = v_seller_id then
      select coalesce(s.shop_name, 'alee shopping') into v_title
      from public.seller_shops s where s.id = v_shop_id;
      v_title := coalesce(v_title, 'alee shopping');
    else
      v_title := coalesce(nullif(v_buyer_label, ''), 'Customer');
    end if;
  end if;
  if coalesce(array_length(v_recipients, 1), 0) = 0 then return new; end if;

  if coalesce(new.body, '') like '::ALEE_CHAT_ACTION::%' then
    v_preview := 'Sent a chat update';
  elsif nullif(btrim(new.body), '') is null then
    v_preview := 'Sent an attachment';
  else
    v_preview := left(regexp_replace(new.body, '[[:space:]]+', ' ', 'g'), 120);
  end if;

  foreach v_recipient_id in array v_recipients loop
    if exists (
      select 1 from public.seller_chat_preferences p
      where p.user_id = v_recipient_id and p.conversation_id = new.conversation_id
        and p.is_muted and (p.mute_until is null or p.mute_until > now())
    ) then
      continue;
    end if;
    insert into public.site_notifications(user_id, source_key, kind, title, body, href, conversation_id)
    values (
      v_recipient_id,
      'chat:' || new.id::text || ':' || v_recipient_id::text,
      'message', left(v_title, 100), v_preview,
      'index.html?openChat=' || new.conversation_id::text,
      new.conversation_id::text
    ) on conflict (source_key) do nothing;
  end loop;
  return new;
end;
$$;

revoke all on function public.alee_site_message_notification() from public, anon, authenticated;
drop trigger if exists alee_site_message_notification on public.seller_messages;
create trigger alee_site_message_notification
  after insert on public.seller_messages
  for each row execute function public.alee_site_message_notification();

create or replace function public.alee_site_order_touch_updated_at()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if new.status is distinct from old.status then
    new.updated_at := clock_timestamp();
  end if;
  return new;
end;
$$;

drop trigger if exists alee_site_order_touch_updated_at on public.store_orders;
create trigger alee_site_order_touch_updated_at
  before update of status on public.store_orders
  for each row execute function public.alee_site_order_touch_updated_at();

create or replace function public.alee_site_order_notification()
returns trigger
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
declare
  v_shop_owner uuid;
  v_shop_name text;
  v_admin_id uuid;
  v_recipient_id uuid;
  v_status_label text;
  v_event_ms bigint;
begin
  if tg_op = 'INSERT' then
    if new.shop_id is not null then
      select s.owner_id, s.shop_name into v_shop_owner, v_shop_name
      from public.seller_shops s where s.id = new.shop_id;
    end if;
    select u.id into v_admin_id from auth.users u
    where lower(u.email) = 'aleeshopping2026@gmail.com' limit 1;
    foreach v_recipient_id in array array[v_shop_owner, v_admin_id] loop
      if v_recipient_id is null or v_recipient_id = new.user_id then continue; end if;
      insert into public.site_notifications(user_id, source_key, kind, title, body, href, order_id)
      values (
        v_recipient_id,
        'order:created:' || new.id::text || ':' || v_recipient_id::text,
        'order', 'New order received',
        'A customer placed an order at ' || coalesce(v_shop_name, 'alee shopping') || '. Open Orders to review it.',
        'orders.html', new.id::text
      ) on conflict (source_key) do nothing;
    end loop;
    return new;
  end if;

  if new.status is not distinct from old.status or new.user_id is null then return new; end if;
  v_status_label := case new.status
    when 'new' then 'New'
    when 'confirmed' then 'Confirmed'
    when 'processing' then 'Preparing'
    when 'shipped' then 'Shipped'
    when 'completed' then 'Completed'
    when 'cancelled' then 'Cancelled'
    else new.status
  end;
  v_event_ms := floor(extract(epoch from new.updated_at) * 1000)::bigint;
  insert into public.site_notifications(user_id, source_key, kind, title, body, href, order_id)
  values (
    new.user_id,
    'order:status:' || new.id::text || ':' || v_event_ms::text || ':' || new.user_id::text,
    'order_update', 'Order update',
    'Your order #' || upper(left(replace(new.id::text, '-', ''), 8)) || ' is now ' || v_status_label || '.',
    'index.html', new.id::text
  ) on conflict (source_key) do nothing;
  return new;
end;
$$;

revoke all on function public.alee_site_order_notification() from public, anon, authenticated;
drop trigger if exists alee_site_order_created_notification on public.store_orders;
create trigger alee_site_order_created_notification
  after insert on public.store_orders
  for each row execute function public.alee_site_order_notification();
drop trigger if exists alee_site_order_status_notification on public.store_orders;
create trigger alee_site_order_status_notification
  after update of status on public.store_orders
  for each row execute function public.alee_site_order_notification();

create or replace function public.alee_site_follow_notification()
returns trigger
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
declare
  v_owner_id uuid;
  v_shop_name text;
  v_event_ms bigint;
begin
  select s.owner_id, s.shop_name into v_owner_id, v_shop_name
  from public.seller_shops s where s.id = new.shop_id;
  if v_owner_id is null or v_owner_id = new.follower_id then return new; end if;
  v_event_ms := floor(extract(epoch from new.created_at) * 1000)::bigint;
  insert into public.site_notifications(user_id, source_key, kind, title, body, href)
  values (
    v_owner_id,
    'follow:' || new.shop_id::text || ':' || new.follower_id::text || ':' || v_event_ms::text,
    'follow', 'New follower: ' || left(new.follower_name, 70),
    'Started following ' || coalesce(v_shop_name, 'your shop') || '.',
    'shop.html?shop=' || new.shop_id::text
  ) on conflict (source_key) do nothing;
  return new;
end;
$$;

revoke all on function public.alee_site_follow_notification() from public, anon, authenticated;
drop trigger if exists alee_site_follow_notification on public.shop_follows;
create trigger alee_site_follow_notification
  after insert on public.shop_follows
  for each row execute function public.alee_site_follow_notification();

create or replace function public.alee_site_shop_notification()
returns trigger
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
declare
  v_admin_id uuid;
begin
  select u.id into v_admin_id from auth.users u
  where lower(u.email) = 'aleeshopping2026@gmail.com' limit 1;
  if v_admin_id is null or v_admin_id = new.owner_id then return new; end if;
  insert into public.site_notifications(user_id, source_key, kind, title, body, href)
  values (
    v_admin_id,
    'shop:created:' || new.id::text,
    'shop', 'New shop joined',
    left(new.shop_name, 80) || ' joined aleeshopping. Review its profile.',
    'shop.html?shop=' || new.id::text
  ) on conflict (source_key) do nothing;
  return new;
end;
$$;

revoke all on function public.alee_site_shop_notification() from public, anon, authenticated;
drop trigger if exists alee_site_shop_notification on public.seller_shops;
create trigger alee_site_shop_notification
  after insert on public.seller_shops
  for each row execute function public.alee_site_shop_notification();

notify pgrst, 'reload schema';
