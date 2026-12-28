-- Run once in Supabase SQL Editor to enable shelf fill ads.
begin;
alter table public.site_promotions drop constraint if exists site_promotions_placement_check;
alter table public.site_promotions add constraint site_promotions_placement_check
  check (placement in ('homepage', 'product_popup', 'shelf_fill'));
commit;
