-- ALEE POS setup for the supplied Enterprise POS HTML
-- Run this whole file once in Supabase Studio -> SQL Editor.
-- It uses the existing seller_products and seller_shops tables.

alter table public.seller_products
  add column if not exists pos_sku text,
  add column if not exists pos_barcode text,
  add column if not exists pos_supplier text;

alter table public.seller_shops
  add column if not exists pos_sales jsonb not null default '[]'::jsonb,
  add column if not exists pos_data jsonb not null default '{}'::jsonb;

create index if not exists seller_products_shop_pos_sku_idx
  on public.seller_products (shop_id, pos_sku)
  where pos_sku is not null;

create index if not exists seller_products_shop_pos_barcode_idx
  on public.seller_products (shop_id, pos_barcode)
  where pos_barcode is not null;

drop function if exists public.alee_pos_complete_sale(uuid, jsonb, text, numeric);

create or replace function public.alee_pos_complete_sale(
  p_shop_id uuid,
  p_items jsonb,
  p_payment_method text,
  p_received numeric default 0,
  p_details jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
as $alee_pos$
declare
  v_shop public.seller_shops%rowtype;
  v_product record;
  v_line record;
  v_item jsonb;
  v_sale_items jsonb := '[]'::jsonb;
  v_sale jsonb;
  v_kept_sales jsonb;
  v_sale_uuid uuid := gen_random_uuid();
  v_sale_code text;
  v_price numeric(12,2);
  v_item_discount numeric(12,2);
  v_subtotal numeric(12,2) := 0;
  v_discount numeric(12,2) := 0;
  v_tax numeric(12,2) := 0;
  v_total numeric(12,2) := 0;
  v_cost_total numeric(12,2) := 0;
  v_cash_tendered numeric(12,2) := greatest(coalesce(p_received, 0), 0);
  v_change numeric(12,2) := 0;
  v_payment text := coalesce(nullif(trim(p_payment_method), ''), 'Cash');
  v_channel text;
  v_customer text;
begin
  if auth.uid() is null then
    raise exception 'Please sign in to use POS.';
  end if;
  if p_items is null or jsonb_typeof(p_items) is distinct from 'array'
     or jsonb_array_length(p_items) < 1
     or jsonb_array_length(p_items) > 50 then
    raise exception 'Add between 1 and 50 items to the bill.';
  end if;
  if v_payment not in ('Cash', 'Card / PayHere', 'QR / Bank Transfer', 'COD', 'Split') then
    raise exception 'Choose a payment method from the POS.';
  end if;
  if exists (
    select 1
    from jsonb_array_elements(p_items) as x(value)
    where coalesce(x.value->>'product_id', '') !~ '^[0-9]+$'
       or coalesce(x.value->>'quantity', '') !~ '^[0-9]{1,4}$'
  ) then
    raise exception 'One or more item quantities are invalid.';
  end if;
  if exists (
    select 1
    from jsonb_array_elements(p_items) as x(value)
    where (x.value->>'quantity')::integer < 1
  ) then
    raise exception 'One or more item quantities are invalid.';
  end if;

  select * into v_shop
  from public.seller_shops
  where id = p_shop_id and owner_id = auth.uid()
  for update;
  if not found then
    raise exception 'Your shop could not be found.';
  end if;

  for v_line in
    select (x.value->>'product_id')::bigint as product_id,
           sum((x.value->>'quantity')::integer)::integer as quantity,
           sum(greatest(0, coalesce(nullif(x.value->>'item_discount', '')::numeric, 0)))::numeric as item_discount
    from jsonb_array_elements(p_items) as x(value)
    group by (x.value->>'product_id')::bigint
    order by (x.value->>'product_id')::bigint
  loop
    select id, name, price, wholesale_price, offer_price, stock, image_urls,
           pos_sku, pos_barcode, pos_supplier, category_label
      into v_product
    from public.seller_products
    where id = v_line.product_id
      and shop_id = v_shop.id
      and owner_id = auth.uid()
    for update;

    if not found then
      raise exception 'An item in this bill no longer belongs to your shop.';
    end if;
    if v_product.stock < v_line.quantity then
      raise exception 'Not enough stock for "%". Only % remain.', v_product.name, v_product.stock;
    end if;

    v_price := case
      when v_product.offer_price > 0 and v_product.offer_price < v_product.price
        then v_product.offer_price
      else v_product.price
    end;
    v_item_discount := least(v_price * v_line.quantity, greatest(0, v_line.item_discount));

    update public.seller_products
    set stock = stock - v_line.quantity
    where id = v_product.id
      and shop_id = v_shop.id
      and owner_id = auth.uid()
      and stock >= v_line.quantity;

    if not found then
      raise exception 'Stock changed while completing the sale. Refresh and try again.';
    end if;

    v_subtotal := v_subtotal + v_price * v_line.quantity;
    v_cost_total := v_cost_total + coalesce(v_product.wholesale_price, 0) * v_line.quantity;
    v_sale_items := v_sale_items || jsonb_build_array(jsonb_build_object(
      'id', v_product.id,
      'productId', v_product.id,
      'code', coalesce(v_product.pos_sku, v_product.pos_barcode, v_product.id::text),
      'name', v_product.name,
      'qty', v_line.quantity,
      'quantity', v_line.quantity,
      'price', v_price,
      'cost', coalesce(v_product.wholesale_price, 0),
      'itemDiscount', v_item_discount,
      'sku', v_product.pos_sku,
      'barcode', v_product.pos_barcode,
      'image_url', coalesce(v_product.image_urls[1], ''),
      'category', v_product.category_label
    ));
  end loop;

  v_subtotal := round(v_subtotal, 2);
  v_discount := least(v_subtotal, greatest(0, coalesce(nullif(p_details->>'discount', '')::numeric, 0)));
  v_tax := greatest(0, coalesce(nullif(p_details->>'tax', '')::numeric, 0));
  v_total := round(greatest(0, v_subtotal - v_discount + v_tax), 2);

  if v_payment = 'Cash' and v_cash_tendered < v_total then
    raise exception 'Amount received is less than the bill total.';
  end if;
  if v_payment = 'Cash' then
    v_change := round(v_cash_tendered - v_total, 2);
  else
    v_cash_tendered := greatest(0, coalesce(nullif(p_details->>'cashTendered', '')::numeric, 0));
    v_change := greatest(0, coalesce(nullif(p_details->>'change', '')::numeric, 0));
  end if;

  v_sale_code := 'ALEE-' || upper(left(replace(v_sale_uuid::text, '-', ''), 8));
  v_channel := coalesce(nullif(p_details->>'channel', ''), 'Shop POS');
  v_customer := coalesce(nullif(p_details->>'customer', ''), 'Walk-in Customer');

  v_sale := jsonb_build_object(
    'id', v_sale_code,
    'sale_uuid', v_sale_uuid,
    'date', now(),
    'channel', v_channel,
    'customerId', p_details->'customerId',
    'customer', v_customer,
    'method', v_payment,
    'subtotal', v_subtotal,
    'discount', v_discount,
    'tax', v_tax,
    'total', v_total,
    'profit', round(v_subtotal - v_discount - v_cost_total, 2),
    'status', 'Completed',
    'cashier', coalesce(nullif(p_details->>'cashier', ''), 'Shop owner'),
    'cashTendered', v_cash_tendered,
    'change', v_change,
    'currency_code', coalesce(v_shop.currency_code, 'LKR'),
    'items', v_sale_items
  );

  select coalesce(jsonb_agg(entry.value order by entry.ordinality), '[]'::jsonb)
    into v_kept_sales
  from jsonb_array_elements(jsonb_build_array(v_sale) || coalesce(v_shop.pos_sales, '[]'::jsonb))
       with ordinality as entry(value, ordinality);

  update public.seller_shops
  set pos_sales = v_kept_sales,
      updated_at = now()
  where id = v_shop.id and owner_id = auth.uid();
  if not found then
    raise exception 'The sale could not be saved to your shop.';
  end if;

  return v_sale;
end;
$alee_pos$;

create or replace function public.alee_pos_refund_sale(
  p_shop_id uuid,
  p_sale_id uuid
)
returns jsonb
language plpgsql
as $alee_pos$
declare
  v_shop public.seller_shops%rowtype;
  v_sale jsonb;
  v_refunded jsonb;
  v_item jsonb;
  v_kept_sales jsonb;
begin
  if auth.uid() is null then
    raise exception 'Please sign in to use POS.';
  end if;

  select * into v_shop
  from public.seller_shops
  where id = p_shop_id and owner_id = auth.uid()
  for update;
  if not found then
    raise exception 'Your shop could not be found.';
  end if;

  select entry.value into v_sale
  from jsonb_array_elements(coalesce(v_shop.pos_sales, '[]'::jsonb)) as entry(value)
  where coalesce(entry.value->>'sale_uuid', entry.value->>'id') = p_sale_id::text
  limit 1;

  if v_sale is null then
    raise exception 'This POS receipt was not found.';
  end if;
  if lower(coalesce(v_sale->>'status', '')) = 'refunded' then
    raise exception 'This receipt has already been refunded.';
  end if;

  for v_item in select value from jsonb_array_elements(v_sale->'items')
  loop
    update public.seller_products
    set stock = stock + coalesce((v_item->>'quantity')::integer, (v_item->>'qty')::integer)
    where id = coalesce(nullif(v_item->>'productId', '')::bigint, nullif(v_item->>'id', '')::bigint)
      and shop_id = v_shop.id
      and owner_id = auth.uid();

    if not found then
      raise exception 'An item from this receipt is no longer in your shop.';
    end if;
  end loop;

  v_refunded := v_sale || jsonb_build_object('status', 'Refunded', 'refunded_at', now());

  select coalesce(jsonb_agg(
           case
             when coalesce(entry.value->>'sale_uuid', entry.value->>'id') = p_sale_id::text
               then v_refunded
             else entry.value
           end
           order by entry.ordinality
         ), '[]'::jsonb)
    into v_kept_sales
  from jsonb_array_elements(coalesce(v_shop.pos_sales, '[]'::jsonb))
       with ordinality as entry(value, ordinality);

  update public.seller_shops
  set pos_sales = v_kept_sales,
      updated_at = now()
  where id = v_shop.id and owner_id = auth.uid();
  if not found then
    raise exception 'The refund could not be saved to your shop.';
  end if;

  return v_refunded;
end;
$alee_pos$;
