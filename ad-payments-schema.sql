-- Run after seller-marketplace-schema.sql, platform-posts-schema.sql,
-- site-promotions-schema.sql, banner-pricing-schema.sql, and verified-badges-schema.sql.
-- One paid request remains private until an ALEE host approves it.

do $$
begin
  if to_regclass('public.seller_shops') is null
    or to_regclass('public.platform_posts') is null
    or to_regclass('public.site_promotions') is null
    or to_regclass('public.banner_ad_pricing') is null
    or to_regclass('public.shop_verified_badges') is null then
    raise exception 'Run seller-marketplace-schema.sql, platform-posts-schema.sql, site-promotions-schema.sql, banner-pricing-schema.sql, and verified-badges-schema.sql first.';
  end if;
end $$;

alter table public.platform_posts add column if not exists expires_at timestamptz;
alter table public.platform_posts add column if not exists payment_order_id uuid;
create unique index if not exists platform_posts_payment_order_uidx
  on public.platform_posts(payment_order_id) where payment_order_id is not null;
create index if not exists platform_posts_active_ads_idx
  on public.platform_posts(expires_at) where post_type = 'ad';

alter table public.site_promotions add column if not exists expires_at timestamptz;
alter table public.site_promotions add column if not exists payment_order_id uuid;
create unique index if not exists site_promotions_payment_order_uidx
  on public.site_promotions(payment_order_id) where payment_order_id is not null;
create index if not exists site_promotions_active_idx on public.site_promotions(expires_at);

create table if not exists public.ad_payment_orders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  shop_id uuid references public.seller_shops(id) on delete set null,
  shop_name text not null default '',
  ad_type text not null check (ad_type in ('country','popup','banner','verified')),
  title text not null check (char_length(title) between 2 and 120),
  description text not null default '' check (char_length(description) <= 1000),
  link_url text not null check (char_length(link_url) between 1 and 1000),
  media_url text not null check (char_length(media_url) between 1 and 2000),
  country_code text not null default 'LK' check (country_code ~ '^[A-Z]{2}$'),
  duration_unit text not null check (duration_unit in ('day','month','year')),
  duration_quantity integer not null check (duration_quantity between 1 and 36),
  amount_usd numeric(10,2) not null check (amount_usd > 0 and amount_usd <= 100000),
  currency text not null default 'USD' check (currency = 'USD'),
  status text not null default 'pending' check (status in ('pending','paid_review','approved','rejected','payment_failed')),
  review_note text not null default '' check (char_length(review_note) <= 500),
  advertiser_name text not null default '',
  advertiser_email text not null default '',
  advertiser_phone text not null default '',
  payhere_payment_id text unique,
  gateway_status_code text,
  paid_at timestamptz,
  published_entity_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint verified_duration_month_or_year check (ad_type <> 'verified' or duration_unit in ('month','year'))
);

create index if not exists ad_payment_orders_user_created_idx
  on public.ad_payment_orders(user_id, created_at desc);
create index if not exists ad_payment_orders_review_idx
  on public.ad_payment_orders(status, created_at desc);
alter table public.ad_payment_orders enable row level security;
revoke all on public.ad_payment_orders from anon, public;
grant select on public.ad_payment_orders to authenticated;
grant all on public.ad_payment_orders to service_role;
drop policy if exists "Users can view their own ad payment orders" on public.ad_payment_orders;
create policy "Users can view their own ad payment orders"
  on public.ad_payment_orders for select to authenticated
  using (user_id = (select auth.uid()));
drop policy if exists "ALEE hosts can view all ad payment orders" on public.ad_payment_orders;
create policy "ALEE hosts can view all ad payment orders"
  on public.ad_payment_orders for select to authenticated
  using (lower(coalesce((select auth.jwt()->>'email'),'')) in ('aleeshopping2026@gmail.com','aleeshopping@gmail.com'));

alter table public.shop_verified_badges add column if not exists payment_order_id uuid;
create unique index if not exists shop_verified_badges_payment_order_uidx
  on public.shop_verified_badges(payment_order_id) where payment_order_id is not null;

create or replace function public.publish_paid_ad_request(p_order_id uuid, p_actor uuid)
returns table (published_order_id uuid, published_status text, published_entity uuid)
language plpgsql
security definer
set search_path = public
as $$
declare
  request_row public.ad_payment_orders%rowtype;
  new_entity_id uuid;
  expiration timestamptz;
  placement_name text;
  media_kind text;
  next_rank integer;
begin
  select * into request_row
  from public.ad_payment_orders
  where id = p_order_id
  for update;

  if not found then raise exception 'Payment request not found.'; end if;
  if request_row.status = 'approved' then
    return query select request_row.id, request_row.status, request_row.published_entity_id;
    return;
  end if;
  if request_row.status <> 'paid_review' then raise exception 'This request has not been confirmed as paid.'; end if;
  if p_actor is null then raise exception 'Host identity is required.'; end if;

  expiration := now() + case request_row.duration_unit
    when 'day' then request_row.duration_quantity * interval '1 day'
    when 'month' then request_row.duration_quantity * interval '30 days'
    else request_row.duration_quantity * interval '365 days'
  end;

  if request_row.ad_type = 'country' then
    insert into public.platform_posts (
      owner_id, shop_id, post_type, title, category, description, link_url,
      media_url, country_code, sort_order, ad_type, expires_at, payment_order_id
    ) values (
      request_row.user_id, request_row.shop_id, 'ad', request_row.title,
      coalesce(nullif(request_row.shop_name,''),'Company'), request_row.description,
      request_row.link_url, request_row.media_url, request_row.country_code,
      1000, 'country', expiration, request_row.id
    ) returning id into new_entity_id;
  elsif request_row.ad_type in ('banner','popup') then
    placement_name := case request_row.ad_type when 'banner' then 'homepage' else 'product_popup' end;
    media_kind := case when request_row.media_url ~* '\.(mp4|webm|mov)(\?|$)' then 'video' else 'image' end;
    select coalesce(max(sort_order),-1)+1 into next_rank
      from public.site_promotions where placement = placement_name;
    insert into public.site_promotions (
      placement, media_type, media_url, title, alt, link, sort_order, expires_at, payment_order_id
    ) values (
      placement_name, media_kind, request_row.media_url, request_row.title,
      request_row.description, request_row.link_url, next_rank, expiration, request_row.id
    ) returning id into new_entity_id;
  elsif request_row.ad_type = 'verified' then
    if request_row.shop_id is null then raise exception 'A shop is required for a verified badge.'; end if;
    perform 1 from public.seller_shops
      where id = request_row.shop_id and owner_id = request_row.user_id;
    if not found then raise exception 'The requested shop is no longer owned by this advertiser.'; end if;
    select case
      when expires_at is not null and expires_at > now() then expires_at
      else now()
    end into expiration
    from public.shop_verified_badges where shop_id = request_row.shop_id;
    expiration := coalesce(expiration, now()) + case request_row.duration_unit
      when 'year' then request_row.duration_quantity * interval '365 days'
      else request_row.duration_quantity * interval '30 days'
    end;
    insert into public.shop_verified_badges(shop_id, granted_by, expires_at, notes, payment_order_id)
    values (request_row.shop_id, p_actor, expiration,
      'Paid ALEE verified-badge request ' || request_row.id::text, request_row.id)
    on conflict (shop_id) do update set
      granted_by = excluded.granted_by,
      expires_at = excluded.expires_at,
      notes = excluded.notes,
      payment_order_id = excluded.payment_order_id,
      updated_at = now()
    returning shop_id into new_entity_id;
  end if;

  update public.ad_payment_orders
    set status = 'approved', published_entity_id = new_entity_id, updated_at = now()
    where id = request_row.id;
  return query select request_row.id, 'approved'::text, new_entity_id;
end;
$$;

revoke all on function public.publish_paid_ad_request(uuid, uuid) from public, anon, authenticated;
grant execute on function public.publish_paid_ad_request(uuid, uuid) to service_role;

notify pgrst, 'reload schema';
