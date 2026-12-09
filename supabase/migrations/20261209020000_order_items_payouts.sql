-- Products and status per order, and actual payouts (adrian, 2026-12-09:
-- keep what decides which products to advertise again and whether pending
-- commission can be trusted before scaling).
--
-- 1. dashboard.order_items: the product lines of each saved order, keyed like
--    daily_affiliate's order parts (account, date, tag, order hash). Every
--    status is kept, Dibatalkan and Belum Dibayar included, with product
--    name, shop, price and Shopee's commission %. A revised report rewrites
--    the order's items, the same "replace per order" rule as the parts.
--    Items are an annex to the parts: daily_items returns only orders that
--    the account's saved order parts still hold, so a removed day, a restored
--    backup or a refused save never shows stale products, and the daily
--    totals, merge rules and daily_* functions stay exactly as they were.
--
-- 2. dashboard.payouts: commission Shopee actually paid out, entered per
--    payout (date, amount, optional period, note). Removing one marks it
--    removed; nothing is ever erased.
--
-- Same access model as the rest: private schema, RLS on, no grants, only the
-- SECURITY DEFINER entry points below, for members with access to the account
-- (dashboard._require_access). No buyer data: Shopee's commission report has
-- none, and order IDs arrive only as the browser's 16-hex hash.

create table if not exists dashboard.order_items (
  account_id bigint not null references dashboard.accounts (id),
  date date not null,
  tag text not null check (dashboard._label_ok(tag, 2048)),
  order_key text not null check (order_key ~ '^(r:)?[0-9a-f]{16}$'),
  items jsonb not null,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  primary key (account_id, date, tag, order_key)
);
alter table dashboard.order_items enable row level security;
revoke all on dashboard.order_items from public, anon, authenticated;

-- One order's product lines, as DailyAgg.aggregateItems writes them.
create or replace function dashboard._items_ok(items jsonb) returns boolean
language sql immutable set search_path = dashboard, pg_catalog, pg_temp as $$
  select jsonb_typeof(items) = 'array' and jsonb_array_length(items) between 1 and 500
    and not exists (
      select 1 from jsonb_array_elements(items) it
      where jsonb_typeof(it) <> 'object'
        or exists (select 1 from jsonb_object_keys(it) k where k not in ('p', 'n', 's', 'si', 'st', 'q', 'g', 'c', 'r', 'h', 'pct', 'a', 'k'))
        or jsonb_typeof(it->'p') is distinct from 'string' or (it->>'p') !~ '^(i:[0-9]{1,30}|h:[0-9a-f]{16})$'
        or exists (select 1 from (values ('n', 300), ('s', 200), ('si', 40), ('st', 64), ('k', 120)) f(name, units)
          where it ? f.name and (jsonb_typeof(it->f.name) <> 'string' or not dashboard._label_ok(it->>f.name, f.units, true)))
        or exists (select 1 from unnest(array['q', 'g', 'c', 'r', 'h', 'pct']) f(name)
          where it ? f.name and (jsonb_typeof(it->f.name) <> 'number' or not dashboard._num_ok((it->>f.name)::float8)))
        or (it ? 'pct' and ((it->>'pct')::float8 < 0 or (it->>'pct')::float8 > 100))
        or (it ? 'a' and (jsonb_typeof(it->'a') <> 'string' or (it->>'a') not in ('d', 'i'))))
$$;

-- Write the items of up to 5000 orders. Each order replaces what was saved
-- for it. Called by the browser right after daily_ingest saved the same file.
create or replace function public.daily_put_items(p_account_id bigint, p_orders jsonb) returns jsonb
language plpgsql security definer set search_path = dashboard, pg_temp as $$
declare written integer := 0; bad record;
begin
  perform dashboard._require_member();
  if not exists (select 1 from dashboard.accounts where id = p_account_id) then
    raise exception 'Akun tidak ditemukan' using errcode = 'PT404';
  end if;
  perform dashboard._require_access(p_account_id);
  if p_orders is null or jsonb_typeof(p_orders) <> 'array' or jsonb_array_length(p_orders) > 5000 then
    raise exception 'Format rincian produk tidak valid' using errcode = 'PT400';
  end if;
  select o into bad from jsonb_array_elements(p_orders) o
  where jsonb_typeof(o) <> 'object'
    or coalesce(o->>'date', '') !~ '^\d{4}-\d{2}-\d{2}$'
    or not coalesce(dashboard._label_ok(o->>'tag', 2048), false)
    or coalesce(o->>'order_key', '') !~ '^(r:)?[0-9a-f]{16}$'
    or not coalesce(dashboard._items_ok(o->'items'), false)
  limit 1;
  if found then raise exception 'Rincian produk tidak valid' using errcode = 'PT400'; end if;
  with up as (
    insert into dashboard.order_items as t (account_id, date, tag, order_key, items, updated_at, updated_by)
    select distinct on ((o->>'date')::date, o->>'tag', o->>'order_key')
      p_account_id, (o->>'date')::date, o->>'tag', o->>'order_key', o->'items', now(), auth.uid()
    from jsonb_array_elements(p_orders) o
    on conflict (account_id, date, tag, order_key) do update
      set items = excluded.items, updated_at = excluded.updated_at, updated_by = excluded.updated_by
      where t.items is distinct from excluded.items
    returning 1)
  select count(*) into written from up;
  return jsonb_build_object('orders', jsonb_array_length(p_orders), 'written', written);
end $$;

-- Saved items between two dates (either may be null), only for orders the
-- account's saved order parts still hold.
create or replace function public.daily_items(p_account_id bigint, p_start date, p_end date) returns jsonb
language plpgsql stable security definer set search_path = dashboard, pg_temp as $$
begin
  perform dashboard._require_member();
  if not exists (select 1 from dashboard.accounts where id = p_account_id) then
    raise exception 'Akun tidak ditemukan' using errcode = 'PT404';
  end if;
  perform dashboard._require_access(p_account_id);
  return coalesce((select jsonb_agg(jsonb_build_object('date', i.date, 'tag', i.tag, 'order_key', i.order_key, 'items', i.items)
      order by i.date, i.tag, i.order_key)
    from dashboard.order_items i
    join dashboard.daily_affiliate a on a.account_id = i.account_id and a.date = i.date and a.tag = i.tag
    where i.account_id = p_account_id
      and (p_start is null or i.date >= p_start) and (p_end is null or i.date <= p_end)
      and a.merge_version = 2 and a.order_parts ? i.order_key), '[]'::jsonb);
end $$;

create table if not exists dashboard.payouts (
  account_id bigint not null references dashboard.accounts (id),
  id text not null check (id ~ '^[0-9a-z-]{8,64}$'),
  paid_on date not null,
  amount numeric(16, 2) not null check (abs(amount) < 100000000000000),
  period_start date,
  period_end date,
  note text not null default '' check (dashboard._label_ok(note, 500, true)),
  removed boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid,
  primary key (account_id, id),
  check (period_start is null or period_end is null or period_start <= period_end)
);
alter table dashboard.payouts enable row level security;
revoke all on dashboard.payouts from public, anon, authenticated;

create or replace function dashboard._payouts_of(p_account_id bigint) returns jsonb
language sql stable security definer set search_path = dashboard, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id', p.id, 'paid_on', p.paid_on, 'amount', p.amount,
      'period_start', p.period_start, 'period_end', p.period_end, 'note', p.note, 'updated_at', dashboard._iso(p.updated_at)))
    order by p.paid_on, p.created_at, p.id), '[]'::jsonb)
  from dashboard.payouts p where p.account_id = p_account_id and not p.removed
$$;

create or replace function public.daily_payouts(p_account_id bigint) returns jsonb
language plpgsql stable security definer set search_path = dashboard, pg_temp as $$
begin
  perform dashboard._require_member();
  if not exists (select 1 from dashboard.accounts where id = p_account_id) then
    raise exception 'Akun tidak ditemukan' using errcode = 'PT404';
  end if;
  perform dashboard._require_access(p_account_id);
  return dashboard._payouts_of(p_account_id);
end $$;

-- Add or change one payout ({id, paid_on, amount, period_start?, period_end?,
-- note?}), or remove it ({id, removed: true}). Returns the account's payouts.
create or replace function public.daily_put_payout(p_account_id bigint, p_payout jsonb) returns jsonb
language plpgsql security definer set search_path = dashboard, pg_temp as $$
declare v_id text; v_paid date; v_amount numeric; v_start date; v_end date; v_note text;
begin
  perform dashboard._require_member();
  if not exists (select 1 from dashboard.accounts where id = p_account_id) then
    raise exception 'Akun tidak ditemukan' using errcode = 'PT404';
  end if;
  perform dashboard._require_access(p_account_id);
  if p_payout is null or jsonb_typeof(p_payout) <> 'object' or coalesce(p_payout->>'id', '') !~ '^[0-9a-z-]{8,64}$' then
    raise exception 'Data pencairan tidak valid' using errcode = 'PT400';
  end if;
  v_id := p_payout->>'id';
  if coalesce((p_payout->>'removed')::boolean, false) then
    update dashboard.payouts set removed = true, updated_at = now(), updated_by = auth.uid()
      where account_id = p_account_id and id = v_id;
    return dashboard._payouts_of(p_account_id);
  end if;
  begin
    v_paid := (p_payout->>'paid_on')::date;
    v_amount := (p_payout->>'amount')::numeric;
    v_start := nullif(p_payout->>'period_start', '')::date;
    v_end := nullif(p_payout->>'period_end', '')::date;
  exception when others then
    raise exception 'Tanggal atau jumlah pencairan tidak valid' using errcode = 'PT400';
  end;
  v_note := coalesce(p_payout->>'note', '');
  if v_paid is null or v_amount is null or jsonb_typeof(p_payout->'amount') <> 'number' or abs(v_amount) >= 100000000000000
     or (v_start is not null and v_end is not null and v_start > v_end) or not dashboard._label_ok(v_note, 500, true) then
    raise exception 'Data pencairan tidak valid' using errcode = 'PT400';
  end if;
  insert into dashboard.payouts as p (account_id, id, paid_on, amount, period_start, period_end, note, removed, updated_at, updated_by)
    values (p_account_id, v_id, v_paid, round(v_amount, 2), v_start, v_end, v_note, false, now(), auth.uid())
    on conflict (account_id, id) do update set paid_on = excluded.paid_on, amount = excluded.amount,
      period_start = excluded.period_start, period_end = excluded.period_end, note = excluded.note,
      removed = false, updated_at = excluded.updated_at, updated_by = excluded.updated_by;
  return dashboard._payouts_of(p_account_id);
end $$;

revoke execute on function dashboard._items_ok(jsonb), dashboard._payouts_of(bigint) from public, anon, authenticated;
revoke execute on function public.daily_put_items(bigint, jsonb), public.daily_items(bigint, date, date),
  public.daily_payouts(bigint), public.daily_put_payout(bigint, jsonb) from public, anon;
grant execute on function public.daily_put_items(bigint, jsonb), public.daily_items(bigint, date, date),
  public.daily_payouts(bigint), public.daily_put_payout(bigint, jsonb) to authenticated;
