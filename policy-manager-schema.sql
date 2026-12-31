-- Run after site-promotions-schema.sql and site-logo-schema.sql.
-- Policy documents share the existing host-managed site content table.
-- Run this migration after any older site promotion placement migrations.
alter table public.site_promotions drop constraint if exists site_promotions_placement_check;
alter table public.site_promotions add constraint site_promotions_placement_check
  check (placement in ('homepage','product_popup','shelf_fill','site_logo','policy_document'));

alter table public.site_promotions add column if not exists policy_key text;
alter table public.site_promotions add column if not exists policy_body text;
alter table public.site_promotions add column if not exists policy_updated_at timestamptz;
create unique index if not exists site_promotions_policy_key_uidx
  on public.site_promotions(policy_key);
notify pgrst, 'reload schema';
