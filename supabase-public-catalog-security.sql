-- Harden the four public catalog views without changing their API columns.
-- Run this only after the latest seller marketplace, order, product listing,
-- verified badge, dashboard profile, and shop access schemas have been applied.
-- This migration does not grant public access to seller_shops, seller_products,
-- or store_orders. Public catalog rows are returned through narrow, fixed-path
-- functions, and the public views run with SECURITY INVOKER.

begin;

do $preflight$
begin
  if to_regclass('public.seller_shops') is null
     or to_regclass('public.seller_products') is null
     or to_regclass('public.store_orders') is null
     or to_regclass('public.shop_verified_badges') is null then
    raise exception 'Run the latest seller marketplace, orders, and verified badge schemas before this security migration.';
  end if;

  if not exists (select 1 from information_schema.columns where table_schema='public' and table_name='seller_shops' and column_name='is_locked')
     or not exists (select 1 from information_schema.columns where table_schema='public' and table_name='seller_shops' and column_name='banner_url')
     or not exists (select 1 from information_schema.columns where table_schema='public' and table_name='seller_products' and column_name='free_shipping')
     or not exists (select 1 from information_schema.columns where table_schema='public' and table_name='seller_products' and column_name='delivery_days') then
    raise exception 'Run the latest shop access, dashboard profile, and product listing schemas before this security migration.';
  end if;
end
$preflight$;

-- The shop directory view exposes only the same public profile fields already
-- used by chat and the order page. Locked shops stay hidden.
create or replace function public.get_public_seller_shops()
returns table (
  id uuid,
  shop_name text,
  phone text,
  phone2 text,
  address text,
  external_link text,
  created_at timestamptz,
  logo_url text,
  shop_category text,
  youtube_url text,
  instagram_url text,
  facebook_url text,
  bio text,
  tiktok_url text
)
language sql
stable
security definer
set search_path = ''
as $function$
  select s.id, s.shop_name, s.phone, s.phone2, s.address, s.external_link,
         s.created_at, s.logo_url, s.shop_category, s.youtube_url,
         s.instagram_url, s.facebook_url, s.bio, s.tiktok_url
  from public.seller_shops s
  where not s.is_locked;
$function$;

-- Keep the older compact product view available for existing site clients.
create or replace function public.get_public_seller_products()
returns table (
  id bigint,
  shop_id uuid,
  name text,
  price numeric,
  category text,
  category_label text,
  description text,
  features text[],
  sizes text[],
  image_urls text[],
  created_at timestamptz
)
language sql
stable
security definer
set search_path = ''
as $function$
  select p.id, p.shop_id, p.name, p.price, p.category, p.category_label,
         p.description, p.features, p.sizes, p.image_urls, p.created_at
  from public.seller_products p
  join public.seller_shops s on s.id = p.shop_id
  where not s.is_locked;
$function$;

-- Preserve the complete shop profile view, including active verified badges
-- and the banner used by shop pages.
create or replace function public.get_public_seller_shops_profile()
returns table (
  id uuid,
  shop_name text,
  phone text,
  phone2 text,
  address text,
  external_link text,
  created_at timestamptz,
  logo_url text,
  shop_category text,
  youtube_url text,
  instagram_url text,
  facebook_url text,
  bio text,
  tiktok_url text,
  country_code text,
  currency_code text,
  is_verified boolean,
  verified_until timestamptz,
  banner_url text
)
language sql
stable
security definer
set search_path = ''
as $function$
  select s.id, s.shop_name, s.phone, s.phone2, s.address, s.external_link,
         s.created_at, s.logo_url, s.shop_category, s.youtube_url,
         s.instagram_url, s.facebook_url, s.bio, s.tiktok_url,
         s.country_code, s.currency_code,
         (b.shop_id is not null) as is_verified,
         b.expires_at as verified_until,
         s.banner_url
  from public.seller_shops s
  left join public.shop_verified_badges b on b.shop_id = s.id
    and (b.expires_at is null or b.expires_at > pg_catalog.now())
  where not s.is_locked;
$function$;

-- Keep all current product card and detail fields, including shipping options,
-- delivery estimate, and aggregate sold_count. Order rows are never returned.
create or replace function public.get_public_seller_products_profile()
returns table (
  id bigint,
  shop_id uuid,
  name text,
  price numeric,
  category text,
  category_label text,
  description text,
  features text[],
  sizes text[],
  image_urls text[],
  created_at timestamptz,
  wholesale_price numeric,
  offer_price numeric,
  stock integer,
  condition text,
  colors text[],
  currency_code text,
  free_shipping boolean,
  sold_count bigint,
  delivery_days smallint
)
language sql
stable
security definer
set search_path = ''
as $function$
  select p.id, p.shop_id, p.name, p.price, p.category, p.category_label,
         p.description, p.features, p.sizes, p.image_urls, p.created_at,
         p.wholesale_price, p.offer_price, p.stock, p.condition, p.colors,
         coalesce(s.currency_code, 'LKR') as currency_code,
         p.free_shipping,
         coalesce((
           select pg_catalog.sum(
             case
               when item.value->>'quantity' ~ '^[0-9]+$'
                 then (item.value->>'quantity')::bigint
               else 1::bigint
             end
           )
           from public.store_orders o
           cross join lateral pg_catalog.jsonb_array_elements(o.items) as item(value)
           where o.shop_id = p.shop_id
             and o.status <> 'cancelled'
             and item.value->>'product_id' = p.id::text
         ), 0)::bigint as sold_count,
         p.delivery_days
  from public.seller_products p
  join public.seller_shops s on s.id = p.shop_id
  where not s.is_locked;
$function$;

-- Reusable post-schema step. The original feature schemas keep their own view
-- definitions for fresh installs; after this migration they call this helper
-- at the end so re-running one of them does not restore SECURITY DEFINER views.
create or replace function public.refresh_public_catalog_views()
returns void
language plpgsql
security definer
set search_path = ''
as $function$
begin
  execute 'create or replace view public.seller_shops_public with (security_barrier = true, security_invoker = true) as select * from public.get_public_seller_shops()';
  execute 'create or replace view public.seller_products_public with (security_barrier = true, security_invoker = true) as select id, shop_id, name, price::numeric(12,2) as price, category, category_label, description, features, sizes, image_urls, created_at from public.get_public_seller_products()';
  execute 'create or replace view public.seller_shops_profile_public with (security_barrier = true, security_invoker = true) as select * from public.get_public_seller_shops_profile()';
  execute 'create or replace view public.seller_products_profile_public with (security_barrier = true, security_invoker = true) as select id, shop_id, name, price::numeric(12,2) as price, category, category_label, description, features, sizes, image_urls, created_at, wholesale_price::numeric(12,2) as wholesale_price, offer_price::numeric(12,2) as offer_price, stock, condition, colors, currency_code, free_shipping, sold_count, delivery_days from public.get_public_seller_products_profile()';
end;
$function$;

revoke all on function public.get_public_seller_shops() from public, anon, authenticated;
revoke all on function public.get_public_seller_products() from public, anon, authenticated;
revoke all on function public.get_public_seller_shops_profile() from public, anon, authenticated;
revoke all on function public.get_public_seller_products_profile() from public, anon, authenticated;
grant execute on function public.get_public_seller_shops() to anon, authenticated;
grant execute on function public.get_public_seller_products() to anon, authenticated;
grant execute on function public.get_public_seller_shops_profile() to anon, authenticated;
grant execute on function public.get_public_seller_products_profile() to anon, authenticated;
revoke all on function public.refresh_public_catalog_views() from public, anon, authenticated;

select public.refresh_public_catalog_views();

grant select on public.seller_shops_public to anon, authenticated;
grant select on public.seller_products_public to anon, authenticated;
grant select on public.seller_shops_profile_public to anon, authenticated;
grant select on public.seller_products_profile_public to anon, authenticated;

notify pgrst, 'reload schema';

commit;
