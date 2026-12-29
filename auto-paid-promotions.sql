-- Run after ad-payments-schema.sql and banner-pricing-schema.sql.
-- Offer prices are set by the host in Banner Ad Pricing. No default is assumed.
alter table public.banner_ad_pricing
  drop constraint if exists banner_ad_pricing_ad_type_check,
  add constraint banner_ad_pricing_ad_type_check
    check (ad_type in ('country','popup','banner','offer','verified'));

alter table public.ad_payment_orders
  drop constraint if exists ad_payment_orders_ad_type_check,
  add constraint ad_payment_orders_ad_type_check
    check (ad_type in ('country','popup','banner','offer','verified'));

-- Publish when an existing payment confirmation changes an order to paid_review.
-- Existing paid_review orders are left untouched.
create or replace function public.publish_confirmed_promotion()
returns trigger
language plpgsql
as $$
declare
  expires timestamptz;
  badge_duration interval;
  entity_id uuid;
  placement_name text;
  media_kind text;
  next_rank integer;
begin
  if new.status <> 'paid_review' or old.status is not distinct from new.status then
    return new;
  end if;
  expires := coalesce(new.paid_at, now()) + case new.duration_unit
    when 'day' then new.duration_quantity * interval '1 day'
    when 'month' then new.duration_quantity * interval '30 days'
    else new.duration_quantity * interval '365 days'
  end;

  if new.ad_type in ('country','offer') then
    insert into public.platform_posts
      (owner_id, shop_id, post_type, title, category, description, link_url,
       media_url, country_code, sort_order, ad_type, expires_at, payment_order_id)
    values
      (new.user_id, new.shop_id, 'ad', new.title,
       coalesce(nullif(new.shop_name,''),'Company'), new.description, new.link_url,
       new.media_url, new.country_code, 1000, new.ad_type, expires, new.id)
    returning id into entity_id;
  elsif new.ad_type in ('banner','popup') then
    placement_name := case new.ad_type when 'banner' then 'homepage' else 'product_popup' end;
    media_kind := case when new.media_url ~* '\.(mp4|webm|mov)(\?|$)' then 'video' else 'image' end;
    select coalesce(max(sort_order),-1)+1 into next_rank
      from public.site_promotions where placement = placement_name;
    insert into public.site_promotions
      (placement, media_type, media_url, title, alt, link, sort_order, expires_at, payment_order_id)
    values
      (placement_name, media_kind, new.media_url, new.title, new.description,
       new.link_url, next_rank, expires, new.id)
    returning id into entity_id;
  elsif new.ad_type = 'verified' then
    if new.shop_id is null then raise exception 'A shop is required for a verified badge.'; end if;
    perform 1 from public.seller_shops where id = new.shop_id and owner_id = new.user_id;
    if not found then raise exception 'The requested shop is no longer owned by this advertiser.'; end if;
    badge_duration := case new.duration_unit
      when 'year' then new.duration_quantity * interval '365 days'
      else new.duration_quantity * interval '30 days'
    end;
    select expires_at into expires from public.shop_verified_badges
      where shop_id = new.shop_id for update;
    if found then
      -- Keep an existing permanent badge permanent.
      if expires is not null then expires := greatest(expires, now()) + badge_duration; end if;
    else
      expires := now() + badge_duration;
    end if;
    insert into public.shop_verified_badges (shop_id, granted_by, expires_at, notes, payment_order_id)
    values (new.shop_id, null, expires, 'Paid ALEE request ' || new.id::text, new.id)
    on conflict (shop_id) do update set
      granted_by = excluded.granted_by, expires_at = excluded.expires_at,
      notes = excluded.notes, payment_order_id = excluded.payment_order_id, updated_at = now()
    returning shop_id into entity_id;
  else
    raise exception 'Unknown paid promotion type.';
  end if;

  update public.ad_payment_orders
    set status = 'approved', published_entity_id = entity_id, updated_at = now()
    where id = new.id;
  return new;
end;
$$;

drop trigger if exists publish_confirmed_promotion on public.ad_payment_orders;
create trigger publish_confirmed_promotion
after update of status on public.ad_payment_orders
for each row when (new.status = 'paid_review' and old.status is distinct from new.status)
execute function public.publish_confirmed_promotion();

notify pgrst, 'reload schema';

-- A zero rate keeps Offer checkout unavailable until the host sets a price.
insert into public.banner_ad_pricing (ad_type, base_price_usd)
values ('offer', 0) on conflict (ad_type) do nothing;
