-- ALEE POS setup
-- Run this whole file once in Supabase Studio -> SQL Editor.
-- POS-created items use the same seller_products table as the online shop.

alter table public.seller_products
  add column if not exists pos_sku text,
  add column if not exists pos_barcode text;

alter table public.seller_shops
  add column if not exists pos_sales jsonb not null default '[]'::jsonb;

create index if not exists seller_products_shop_pos_sku_idx
  on public.seller_products (shop_id, pos_sku)
  where pos_sku is not null;

create index if not exists seller_products_shop_pos_barcode_idx
  on public.seller_products (shop_id, pos_barcode)
  where pos_barcode is not null;

create or replace function public.alee_pos_complete_sale(
  p_shop_id uuid,
  p_items jsonb,
  p_payment_method text,
  p_received numeric default 0
)
returns jsonb
language plpgsql
as $alee_pos$
declare
  v_shop public.seller_shops%rowtype;
  v_product record;
  v_line record;
  v_sale_items jsonb := '[]'::jsonb;
  v_sale jsonb;
  v_kept_sales jsonb;
  v_price numeric(12,2);
  v_total numeric(12,2) := 0;
  v_change numeric(12,2) := 0;
  v_received numeric(12,2) := greatest(coalesce(p_received, 0), 0);
  v_payment text := coalesce(nullif(trim(p_payment_method), ''), 'Cash');
  v_sale_id uuid := gen_random_uuid();
begin
  if auth.uid() is null then
    raise exception 'Please sign in to use POS.';
  end if;
  if p_items is null or jsonb_typeof(p_items) is distinct from 'array'
     or jsonb_array_length(p_items) < 1
     or jsonb_array_length(p_items) > 50 then
    raise exception 'Add between 1 and 50 items to the bill.';
  end if;
  if v_payment not in ('Cash', 'Card', 'Bank transfer') then
    raise exception 'Choose Cash, Card or Bank transfer.';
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
           sum((x.value->>'quantity')::integer)::integer as quantity
    from jsonb_array_elements(p_items) as x(value)
    group by (x.value->>'product_id')::bigint
    order by (x.value->>'product_id')::bigint
  loop
    select id, name, price, offer_price, stock, image_urls, pos_sku, pos_barcode, category_label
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

    update public.seller_products
    set stock = stock - v_line.quantity
    where id = v_product.id
      and shop_id = v_shop.id
      and owner_id = auth.uid()
      and stock >= v_line.quantity;

    if not found then
      raise exception 'Stock changed while completing the sale. Refresh and try again.';
    end if;

    v_total := v_total + v_price * v_line.quantity;
    v_sale_items := v_sale_items || jsonb_build_array(jsonb_build_object(
      'id', v_product.id,
      'name', v_product.name,
      'price', v_price,
      'quantity', v_line.quantity,
      'sku', v_product.pos_sku,
      'barcode', v_product.pos_barcode,
      'image_url', coalesce(v_product.image_urls[1], ''),
      'category', v_product.category_label,
      'line_total', v_price * v_line.quantity
    ));
  end loop;

  v_total := round(v_total, 2);
  if v_payment = 'Cash' and v_received < v_total then
    raise exception 'Amount received is less than the bill total.';
  end if;
  if v_payment = 'Cash' then
    v_change := round(v_received - v_total, 2);
  else
    v_received := v_total;
  end if;

  v_sale := jsonb_build_object(
    'id', v_sale_id,
    'created_at', now(),
    'status', 'paid',
    'payment_method', v_payment,
    'received', v_received,
    'change', v_change,
    'total', v_total,
    'currency_code', coalesce(v_shop.currency_code, 'LKR'),
    'items', v_sale_items
  );

  select coalesce(jsonb_agg(kept.value order by kept.ordinality), '[]'::jsonb)
    into v_kept_sales
  from jsonb_array_elements(jsonb_build_array(v_sale) || coalesce(v_shop.pos_sales, '[]'::jsonb))
       with ordinality as kept(value, ordinality)
  where kept.ordinality <= 500;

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
  where entry.value->>'id' = p_sale_id::text
  limit 1;

  if v_sale is null then
    raise exception 'This POS receipt was not found.';
  end if;
  if v_sale->>'status' = 'refunded' then
    raise exception 'This receipt has already been refunded.';
  end if;

  for v_item in select value from jsonb_array_elements(v_sale->'items')
  loop
    update public.seller_products
    set stock = stock + (v_item->>'quantity')::integer
    where id = (v_item->>'id')::bigint
      and shop_id = v_shop.id
      and owner_id = auth.uid();

    if not found then
      raise exception 'An item from this receipt is no longer in your shop.';
    end if;
  end loop;

  v_refunded := v_sale || jsonb_build_object('status', 'refunded', 'refunded_at', now());

  select coalesce(jsonb_agg(
           case when entry.value->>'id' = p_sale_id::text then v_refunded else entry.value end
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
