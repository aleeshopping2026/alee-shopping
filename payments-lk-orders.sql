-- Run after ad-payments-schema.sql and auto-paid-promotions.sql.
-- Existing PayHere orders remain unchanged.
alter table public.ad_payment_orders
  add column if not exists payment_gateway text,
  add column if not exists gateway_mode text,
  add column if not exists gateway_checkout_id text;

create unique index if not exists ad_payment_orders_gateway_checkout_uidx
  on public.ad_payment_orders(payment_gateway, gateway_checkout_id)
  where gateway_checkout_id is not null;
