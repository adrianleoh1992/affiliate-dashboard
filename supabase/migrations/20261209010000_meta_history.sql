-- Meta ad history for decisions (adrian, 2026-12-09): three things the daily
-- store does not keep, all captured when someone pulls from Ads Manager in
-- the dashboard (there is no server job):
--
--   meta_ad_daily        creative metrics per ad per day: impressions, reach,
--                        all clicks, link clicks, video plays, 3-second views,
--                        ThruPlay and quartiles, Meta's rankings. Separates
--                        "the creative is weak" from "the product does not
--                        sell". Video columns are NULL when Meta returned
--                        no video metric for that row (image ads, or a pull
--                        whose video fields Meta refused). Frequency per day = impressions / reach; reach
--                        is NOT additive over days, so a period frequency
--                        cannot be built by summing these rows.
--   meta_placement_daily the same numbers per ad, day, platform and position.
--   meta_objects         latest known campaign / ad set / ad: names, status,
--                        objective, budgets, optimization goal, link of the ad.
--   meta_changes         change history: Meta's own activity log (who paused,
--                        budget old -> new, creative edits, with Meta's time)
--                        plus differences the dashboard itself sees between
--                        two pulls (source 'snapshot', time = when it was seen).
--
-- None of this feeds profit: spend in daily_ads stays the only cost source.
-- Budgets are stored as Meta returns them (an integer in the currency's
-- smallest unit as Meta defines it).
--
-- Same access model as the daily store: private schema, RLS on, no grants;
-- writes only through public.meta_store, reads through public.meta_read, for
-- members with access to the account. No Meta token is accepted anywhere.

create table dashboard.meta_ad_daily (
  account_id bigint not null references dashboard.accounts (id),
  ad_account text not null check (ad_account ~ '^act_[0-9]{1,30}$'),
  date dashboard.day not null,
  ad_id text not null check (ad_id ~ '^[0-9]{6,30}$'),
  adset_id text not null default '' check (adset_id ~ '^([0-9]{6,30})?$'),
  campaign_id text not null default '' check (campaign_id ~ '^([0-9]{6,30})?$'),
  spend dashboard.amount not null default 0,
  impressions dashboard.amount not null default 0,
  reach dashboard.amount not null default 0,
  clicks_all dashboard.amount not null default 0,
  link_clicks dashboard.amount not null default 0,
  video_plays double precision check (video_plays is null or dashboard._num_ok(video_plays)),
  video_3s double precision check (video_3s is null or dashboard._num_ok(video_3s)),
  thruplay double precision check (thruplay is null or dashboard._num_ok(thruplay)),
  video_p25 double precision check (video_p25 is null or dashboard._num_ok(video_p25)),
  video_p50 double precision check (video_p50 is null or dashboard._num_ok(video_p50)),
  video_p75 double precision check (video_p75 is null or dashboard._num_ok(video_p75)),
  video_p95 double precision check (video_p95 is null or dashboard._num_ok(video_p95)),
  video_p100 double precision check (video_p100 is null or dashboard._num_ok(video_p100)),
  quality_ranking text not null default '' check (dashboard._label_ok(quality_ranking, 64, true)),
  engagement_ranking text not null default '' check (dashboard._label_ok(engagement_ranking, 64, true)),
  conversion_ranking text not null default '' check (dashboard._label_ok(conversion_ranking, 64, true)),
  fetched_at timestamptz not null default now(),
  fetched_by uuid,
  primary key (account_id, date, ad_id)
);

create table dashboard.meta_placement_daily (
  account_id bigint not null references dashboard.accounts (id),
  ad_account text not null check (ad_account ~ '^act_[0-9]{1,30}$'),
  date dashboard.day not null,
  ad_id text not null check (ad_id ~ '^[0-9]{6,30}$'),
  platform text not null check (dashboard._label_ok(platform, 64)),
  position text not null check (dashboard._label_ok(position, 128)),
  spend dashboard.amount not null default 0,
  impressions dashboard.amount not null default 0,
  reach dashboard.amount not null default 0,
  clicks_all dashboard.amount not null default 0,
  link_clicks dashboard.amount not null default 0,
  video_3s double precision check (video_3s is null or dashboard._num_ok(video_3s)),
  fetched_at timestamptz not null default now(),
  primary key (account_id, date, ad_id, platform, position)
);

create table dashboard.meta_objects (
  account_id bigint not null references dashboard.accounts (id),
  object_id text not null check (object_id ~ '^[0-9]{6,30}$'),
  level text not null check (level in ('campaign', 'adset', 'ad')),
  ad_account text not null check (ad_account ~ '^act_[0-9]{1,30}$'),
  name text not null default '' check (dashboard._label_ok(name, 2048, true)),
  parent_id text not null default '' check (parent_id ~ '^([0-9]{6,30})?$'),
  campaign_id text not null default '' check (campaign_id ~ '^([0-9]{6,30})?$'),
  status text not null default '' check (dashboard._label_ok(status, 64, true)),
  effective_status text not null default '' check (dashboard._label_ok(effective_status, 64, true)),
  objective text not null default '' check (dashboard._label_ok(objective, 128, true)),
  optimization_goal text not null default '' check (dashboard._label_ok(optimization_goal, 128, true)),
  bid_strategy text not null default '' check (dashboard._label_ok(bid_strategy, 128, true)),
  daily_budget double precision check (daily_budget is null or dashboard._num_ok(daily_budget)),
  lifetime_budget double precision check (lifetime_budget is null or dashboard._num_ok(lifetime_budget)),
  link_url text not null default '' check (dashboard._label_ok(link_url, 4096, true)),
  creative_id text not null default '' check (creative_id ~ '^([0-9]{1,30})?$'),
  created_time timestamptz,
  updated_time timestamptz,
  first_seen timestamptz not null default now(),
  last_seen timestamptz not null default now(),
  primary key (account_id, object_id)
);

create table dashboard.meta_changes (
  account_id bigint not null references dashboard.accounts (id),
  change_key text not null check (change_key ~ '^[0-9a-f]{8,64}$'),
  source text not null check (source in ('meta_log', 'snapshot')),
  ad_account text not null check (ad_account ~ '^act_[0-9]{1,30}$'),
  changed_at timestamptz not null,
  object_id text not null default '' check (object_id ~ '^([0-9]{1,30})?$'),
  object_type text not null default '' check (dashboard._label_ok(object_type, 64, true)),
  object_name text not null default '' check (dashboard._label_ok(object_name, 2048, true)),
  event_type text not null default '' check (dashboard._label_ok(event_type, 128, true)),
  label text not null default '' check (dashboard._label_ok(label, 512, true)),
  field text not null default '' check (dashboard._label_ok(field, 64, true)),
  old_value text not null default '' check (dashboard._label_ok(old_value, 4096, true)),
  new_value text not null default '' check (dashboard._label_ok(new_value, 4096, true)),
  actor_name text not null default '' check (dashboard._label_ok(actor_name, 512, true)),
  extra jsonb check (extra is null or octet_length(extra::text) <= 16384),
  recorded_at timestamptz not null default now(),
  primary key (account_id, change_key)
);
create index meta_changes_by_time on dashboard.meta_changes (account_id, changed_at);

alter table dashboard.meta_ad_daily enable row level security;
alter table dashboard.meta_placement_daily enable row level security;
alter table dashboard.meta_objects enable row level security;
alter table dashboard.meta_changes enable row level security;
revoke all on dashboard.meta_ad_daily, dashboard.meta_placement_daily, dashboard.meta_objects, dashboard.meta_changes
  from public, anon, authenticated;

-- Store one pull. p_payload = {ad_daily: [...], placements: [...] | absent,
-- objects: [...], changes: [...]}.
--   ad_daily, placements  replace this ad account's rows for p_since..p_until:
--                         Meta leaves out days without delivery, so a re-pull
--                         drops what Meta no longer reports instead of
--                         keeping a stale row. A missing 'placements' key
--                         (the breakdown call failed) leaves placements as
--                         they were.
--   objects               upsert; a different status, budget, link, name or
--                         optimization goal than last time is also written
--                         to meta_changes as source 'snapshot'.
--   changes               added once (change_key), never edited.
create or replace function public.meta_store(p_account_id bigint, p_ad_account text, p_since date, p_until date, p_payload jsonb)
returns jsonb
language plpgsql security definer set search_path = dashboard, pg_temp as $$
declare
  n_daily int := 0; n_place int := 0; n_obj int := 0; n_snap int := 0; n_log int := 0;
begin
  perform dashboard._require_member();
  perform 1 from dashboard.accounts where id = p_account_id for update;
  if not found then raise exception 'Akun tidak ditemukan' using errcode = 'PT404'; end if;
  perform dashboard._require_access(p_account_id);
  if p_ad_account is null or p_ad_account !~ '^act_[0-9]{1,30}$' then
    raise exception 'Akun iklan tidak valid' using errcode = 'PT400';
  end if;
  if p_since is null or p_until is null or p_since > p_until or p_until - p_since > 400 then
    raise exception 'Rentang tanggal tidak valid' using errcode = 'PT400';
  end if;
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' or octet_length(p_payload::text) > 20971520 then
    raise exception 'Isi data Meta tidak valid' using errcode = 'PT400';
  end if;
  if exists (select 1 from jsonb_each(p_payload) e where e.key in ('token', 'access_token')) then
    raise exception 'Token tidak boleh disimpan' using errcode = 'PT400';
  end if;
  if exists (select 1 from jsonb_each(p_payload) e
      where e.key in ('ad_daily', 'placements', 'objects', 'changes') and jsonb_typeof(e.value) <> 'array') then
    raise exception 'Isi data Meta tidak valid' using errcode = 'PT400';
  end if;

  if p_payload ? 'ad_daily' then
    if exists (select 1 from jsonb_array_elements(p_payload -> 'ad_daily') r
        where (r ->> 'date')::date not between p_since and p_until) then
      raise exception 'Baris harian di luar rentang tarikan' using errcode = 'PT400';
    end if;
    delete from dashboard.meta_ad_daily
      where account_id = p_account_id and ad_account = p_ad_account and date between p_since and p_until;
    insert into dashboard.meta_ad_daily (account_id, ad_account, date, ad_id, adset_id, campaign_id, spend, impressions, reach,
        clicks_all, link_clicks, video_plays, video_3s, thruplay, video_p25, video_p50, video_p75, video_p95, video_p100,
        quality_ranking, engagement_ranking, conversion_ranking, fetched_by)
      select p_account_id, p_ad_account, r.date, r.ad_id, coalesce(r.adset_id, ''), coalesce(r.campaign_id, ''),
        coalesce(r.spend, 0), coalesce(r.impressions, 0), coalesce(r.reach, 0), coalesce(r.clicks_all, 0), coalesce(r.link_clicks, 0),
        r.video_plays, r.video_3s, r.thruplay, r.video_p25, r.video_p50, r.video_p75, r.video_p95, r.video_p100,
        coalesce(r.quality_ranking, ''), coalesce(r.engagement_ranking, ''), coalesce(r.conversion_ranking, ''), auth.uid()
      from jsonb_to_recordset(p_payload -> 'ad_daily') as r (date date, ad_id text, adset_id text, campaign_id text,
        spend float8, impressions float8, reach float8, clicks_all float8, link_clicks float8, video_plays float8, video_3s float8,
        thruplay float8, video_p25 float8, video_p50 float8, video_p75 float8, video_p95 float8, video_p100 float8,
        quality_ranking text, engagement_ranking text, conversion_ranking text);
    get diagnostics n_daily = row_count;
  end if;

  if p_payload ? 'placements' then
    if exists (select 1 from jsonb_array_elements(p_payload -> 'placements') r
        where (r ->> 'date')::date not between p_since and p_until) then
      raise exception 'Baris placement di luar rentang tarikan' using errcode = 'PT400';
    end if;
    delete from dashboard.meta_placement_daily
      where account_id = p_account_id and ad_account = p_ad_account and date between p_since and p_until;
    insert into dashboard.meta_placement_daily (account_id, ad_account, date, ad_id, platform, position, spend, impressions, reach,
        clicks_all, link_clicks, video_3s)
      select p_account_id, p_ad_account, r.date, r.ad_id, r.platform, r.position, coalesce(r.spend, 0), coalesce(r.impressions, 0),
        coalesce(r.reach, 0), coalesce(r.clicks_all, 0), coalesce(r.link_clicks, 0), r.video_3s
      from jsonb_to_recordset(p_payload -> 'placements') as r (date date, ad_id text, platform text, position text,
        spend float8, impressions float8, reach float8, clicks_all float8, link_clicks float8, video_3s float8);
    get diagnostics n_place = row_count;
  end if;

  if p_payload ? 'objects' then
    create temporary table if not exists _meta_incoming (like dashboard.meta_objects including defaults) on commit drop;
    truncate _meta_incoming;
    insert into _meta_incoming (account_id, object_id, level, ad_account, name, parent_id, campaign_id, status, effective_status,
        objective, optimization_goal, bid_strategy, daily_budget, lifetime_budget, link_url, creative_id, created_time, updated_time)
      select distinct on (r.object_id) p_account_id, r.object_id, r.level, p_ad_account, coalesce(r.name, ''), coalesce(r.parent_id, ''),
        coalesce(r.campaign_id, ''), coalesce(r.status, ''), coalesce(r.effective_status, ''), coalesce(r.objective, ''),
        coalesce(r.optimization_goal, ''), coalesce(r.bid_strategy, ''), r.daily_budget, r.lifetime_budget, coalesce(r.link_url, ''),
        coalesce(r.creative_id, ''), r.created_time, r.updated_time
      from jsonb_to_recordset(p_payload -> 'objects') as r (object_id text, level text, name text, parent_id text, campaign_id text,
        status text, effective_status text, objective text, optimization_goal text, bid_strategy text,
        daily_budget float8, lifetime_budget float8, link_url text, creative_id text, created_time timestamptz, updated_time timestamptz)
      order by r.object_id;

    -- What changed since the object was last seen. Only fields a person sets;
    -- effective_status follows parents and billing, so it is not a change.
    insert into dashboard.meta_changes (account_id, change_key, source, ad_account, changed_at, object_id, object_type, object_name,
        field, old_value, new_value, extra)
      select p_account_id,
        md5(concat_ws('|', 'snapshot', n.object_id, d.field, d.old_value, d.new_value, o.last_seen::text)),
        'snapshot', p_ad_account, now(), n.object_id, n.level, n.name, d.field, d.old_value, d.new_value,
        jsonb_build_object('previous_seen', dashboard._iso(o.last_seen))
      from _meta_incoming n
      join dashboard.meta_objects o on o.account_id = p_account_id and o.object_id = n.object_id
      cross join lateral (values
        ('status', o.status, n.status),
        ('daily_budget', coalesce(o.daily_budget::text, ''), coalesce(n.daily_budget::text, '')),
        ('lifetime_budget', coalesce(o.lifetime_budget::text, ''), coalesce(n.lifetime_budget::text, '')),
        ('link_url', o.link_url, n.link_url),
        ('name', o.name, n.name),
        ('optimization_goal', o.optimization_goal, n.optimization_goal),
        ('bid_strategy', o.bid_strategy, n.bid_strategy)
      ) as d (field, old_value, new_value)
      where d.old_value is distinct from d.new_value
        -- A field Meta did not return this time (e.g. no link read) is not a change.
        and not (d.field in ('link_url', 'optimization_goal', 'bid_strategy', 'name', 'status') and d.new_value = '')
      on conflict (account_id, change_key) do nothing;
    get diagnostics n_snap = row_count;

    insert into dashboard.meta_objects as o (account_id, object_id, level, ad_account, name, parent_id, campaign_id, status,
        effective_status, objective, optimization_goal, bid_strategy, daily_budget, lifetime_budget, link_url, creative_id,
        created_time, updated_time, first_seen, last_seen)
      select account_id, object_id, level, ad_account, name, parent_id, campaign_id, status, effective_status, objective,
        optimization_goal, bid_strategy, daily_budget, lifetime_budget, link_url, creative_id, created_time, updated_time, now(), now()
      from _meta_incoming
      on conflict (account_id, object_id) do update set
        level = excluded.level, ad_account = excluded.ad_account,
        name = coalesce(nullif(excluded.name, ''), o.name),
        parent_id = coalesce(nullif(excluded.parent_id, ''), o.parent_id),
        campaign_id = coalesce(nullif(excluded.campaign_id, ''), o.campaign_id),
        status = coalesce(nullif(excluded.status, ''), o.status),
        effective_status = coalesce(nullif(excluded.effective_status, ''), o.effective_status),
        objective = coalesce(nullif(excluded.objective, ''), o.objective),
        optimization_goal = coalesce(nullif(excluded.optimization_goal, ''), o.optimization_goal),
        bid_strategy = coalesce(nullif(excluded.bid_strategy, ''), o.bid_strategy),
        daily_budget = excluded.daily_budget, lifetime_budget = excluded.lifetime_budget,
        link_url = coalesce(nullif(excluded.link_url, ''), o.link_url),
        creative_id = coalesce(nullif(excluded.creative_id, ''), o.creative_id),
        created_time = coalesce(excluded.created_time, o.created_time),
        updated_time = coalesce(excluded.updated_time, o.updated_time),
        last_seen = now();
    get diagnostics n_obj = row_count;
  end if;

  if p_payload ? 'changes' then
    insert into dashboard.meta_changes (account_id, change_key, source, ad_account, changed_at, object_id, object_type, object_name,
        event_type, label, field, old_value, new_value, actor_name, extra)
      select distinct on (r.change_key) p_account_id, r.change_key, 'meta_log', p_ad_account, r.changed_at, coalesce(r.object_id, ''),
        coalesce(r.object_type, ''), coalesce(r.object_name, ''), coalesce(r.event_type, ''), coalesce(r.label, ''),
        coalesce(r.field, ''), coalesce(r.old_value, ''), coalesce(r.new_value, ''), coalesce(r.actor_name, ''), r.extra
      from jsonb_to_recordset(p_payload -> 'changes') as r (change_key text, changed_at timestamptz, object_id text, object_type text,
        object_name text, event_type text, label text, field text, old_value text, new_value text, actor_name text, extra jsonb)
      order by r.change_key
      on conflict (account_id, change_key) do nothing;
    get diagnostics n_log = row_count;
  end if;

  return jsonb_build_object('ad_daily', n_daily, 'placements', n_place, 'objects', n_obj,
    'snapshot_changes', n_snap, 'log_changes', n_log,
    'placements_kept', not (p_payload ? 'placements'));
end $$;

-- Everything stored for one account and date range, plus all its objects and
-- the change history inside the range. Placements only when asked: they are
-- the bulk of the rows.
create or replace function public.meta_read(p_account_id bigint, p_since date, p_until date, p_placements boolean default false)
returns jsonb
language plpgsql stable security definer set search_path = dashboard, pg_temp as $$
begin
  perform dashboard._require_member();
  if not exists (select 1 from dashboard.accounts where id = p_account_id) then
    raise exception 'Akun tidak ditemukan' using errcode = 'PT404';
  end if;
  perform dashboard._require_access(p_account_id);
  if p_since is null or p_until is null or p_since > p_until or p_until - p_since > 400 then
    raise exception 'Rentang tanggal tidak valid' using errcode = 'PT400';
  end if;
  return jsonb_build_object(
    'ad_daily', coalesce((select jsonb_agg((to_jsonb(x) - 'account_id' - 'fetched_by') order by x.date, x.ad_id)
      from dashboard.meta_ad_daily x where x.account_id = p_account_id and x.date between p_since and p_until), '[]'),
    'placements', case when coalesce(p_placements, false) then coalesce((select jsonb_agg((to_jsonb(x) - 'account_id')
        order by x.date, x.ad_id, x.platform, x.position)
      from dashboard.meta_placement_daily x where x.account_id = p_account_id and x.date between p_since and p_until), '[]') else null end,
    'objects', coalesce((select jsonb_agg((to_jsonb(x) - 'account_id') order by x.level, x.object_id)
      from dashboard.meta_objects x where x.account_id = p_account_id), '[]'),
    'changes', coalesce((select jsonb_agg((to_jsonb(x) - 'account_id') order by x.changed_at desc, x.change_key)
      from dashboard.meta_changes x where x.account_id = p_account_id
        and x.changed_at >= p_since::timestamptz - interval '1 day' and x.changed_at < p_until::timestamptz + interval '2 days'), '[]'),
    'totals', jsonb_build_object(
      'ad_daily', (select count(*) from dashboard.meta_ad_daily x where x.account_id = p_account_id),
      'ad_daily_days', (select count(distinct date) from dashboard.meta_ad_daily x where x.account_id = p_account_id),
      'placements', (select count(*) from dashboard.meta_placement_daily x where x.account_id = p_account_id),
      'objects', (select count(*) from dashboard.meta_objects x where x.account_id = p_account_id),
      'changes', (select count(*) from dashboard.meta_changes x where x.account_id = p_account_id),
      'first_day', (select min(date) from dashboard.meta_ad_daily x where x.account_id = p_account_id),
      'last_day', (select max(date) from dashboard.meta_ad_daily x where x.account_id = p_account_id)));
end $$;

revoke execute on function public.meta_store(bigint, text, date, date, jsonb), public.meta_read(bigint, date, date, boolean)
  from public, anon;
grant execute on function public.meta_store(bigint, text, date, date, jsonb), public.meta_read(bigint, date, date, boolean)
  to authenticated;
