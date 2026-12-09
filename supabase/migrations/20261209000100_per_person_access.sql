-- Separate data per person, with an admin who sees everything.
--
-- Until now every approved team member saw and wrote every account. adrian
-- (2026-12-09) wants each person to see only their own data, an admin who
-- sees all of it, and the admin deciding which accounts each person may see:
--
--   - an account has an owner: whoever created it in the shared database
--     (existing accounts: whoever uploaded to them first);
--   - a member sees and writes an account when they own it, when the admin
--     granted it to them (dashboard.account_access), or when they are admin;
--   - an account name exists once. Uploading under a name another member
--     owns is refused with "ask the admin", so one Shopee account is never
--     counted twice under two owners;
--   - membership gains a role ('member' | 'admin') and an active flag, so the
--     admin approves and revokes from the dashboard. Nothing is ever removed:
--     revoking sets active = false, a removed grant sets granted = false.
--
-- Every daily_* entry point that takes an account goes through
-- dashboard._lock_account (writes) or dashboard._snapshot (reads); both now
-- call dashboard._require_access, so those functions keep their bodies.

alter table dashboard.team_members add column if not exists role text not null default 'member' check (role in ('member', 'admin'));
alter table dashboard.team_members add column if not exists active boolean not null default true;
alter table dashboard.accounts add column if not exists owner uuid;

-- Existing accounts belong to whoever uploaded to them first.
update dashboard.accounts a set owner = (select u.uploaded_by from dashboard.uploads u
  where u.account_id = a.id and u.uploaded_by is not null order by u.id limit 1)
where a.owner is null;

create table if not exists dashboard.account_access (
  account_id bigint not null references dashboard.accounts (id),
  user_id uuid not null,
  granted boolean not null default true,
  granted_by uuid,
  updated_at timestamptz not null default now(),
  primary key (account_id, user_id)
);
alter table dashboard.account_access enable row level security;
revoke all on dashboard.account_access from public, anon, authenticated;

create or replace function dashboard.is_member() returns boolean
language sql stable security definer set search_path = dashboard, pg_temp as $$
  select exists (select 1 from dashboard.team_members where user_id = auth.uid() and active)
$$;

create or replace function dashboard.is_admin() returns boolean
language sql stable security definer set search_path = dashboard, pg_temp as $$
  select exists (select 1 from dashboard.team_members where user_id = auth.uid() and active and role = 'admin')
$$;

create or replace function dashboard.can_access(p_account_id bigint) returns boolean
language sql stable security definer set search_path = dashboard, pg_temp as $$
  select dashboard.is_admin()
    or exists (select 1 from dashboard.accounts a where a.id = p_account_id and a.owner = auth.uid())
    or exists (select 1 from dashboard.account_access x where x.account_id = p_account_id and x.user_id = auth.uid() and x.granted)
$$;

-- True, or an error that says why. Usable inside a SQL WHERE clause.
-- PT403 = not an approved member; PT423 = member without access to this account.
create or replace function dashboard._require_access(p_account_id bigint) returns boolean
language plpgsql stable security definer set search_path = dashboard, pg_temp as $$
begin
  perform dashboard._require_member();
  if not dashboard.can_access(p_account_id) then
    raise exception 'Anda tidak punya akses ke akun ini. Minta admin memberi akses.' using errcode = 'PT423';
  end if;
  return true;
end $$;

create or replace function dashboard._lock_account(p_account_id bigint, p_expected_revision bigint) returns bigint
language plpgsql security definer set search_path = dashboard, pg_temp as $$
declare current_revision bigint;
begin
  select revision into current_revision from dashboard.accounts where id = p_account_id for update;
  if not found then raise exception 'Akun tidak ditemukan' using errcode = 'PT404'; end if;
  perform dashboard._require_access(p_account_id);
  if p_expected_revision is not null and p_expected_revision is distinct from current_revision then
    raise exception 'STALE_REVISION' using errcode = 'PT409',
      detail = format('expected %s, current %s', p_expected_revision, current_revision);
  end if;
  return current_revision + 1;
end $$;

-- Reads: the same snapshot, for accounts the caller may see.
create or replace function dashboard._snapshot(p_account_id bigint, p_since bigint) returns jsonb
language sql stable security definer set search_path = dashboard, pg_temp as $$
  select jsonb_build_object(
    'format', 'affiliate-daily-backup', 'version', 1, 'database_version', 3,
    'exported_at', dashboard._iso(now()), 'revision', a.revision, 'reset_revision', a.reset_revision,
    'account', jsonb_build_object('id', a.id, 'kind', a.kind, 'name', a.name, 'created', dashboard._iso(a.created_at)),
    'affiliate', coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
        'account_id', x.account_id, 'date', x.date, 'tag', x.tag, 'comm', x.comm, 'comm_done', x.comm_done,
        'comm_pending', x.comm_pending, 'gmv', x.gmv, 'qty', x.qty, 'refund', x.refund, 'orders', x.orders,
        'order_keys', to_jsonb(x.order_keys), 'order_parts', x.order_parts, 'excluded', x.excluded, 'rows', x.rows,
        'merge_version', x.merge_version,
        'created_at', dashboard._iso(x.created_at), 'updated_at', dashboard._iso(x.updated_at))) order by x.date, x.tag)
      from dashboard.daily_affiliate x where x.account_id = a.id and (p_since is null or x.rev > p_since)), '[]'),
    'ads', coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
        'account_id', x.account_id, 'date', x.date, 'ad_unit', x.ad_unit, 'ad_id', x.ad_id, 'ad_key', x.ad_key, 'spend', x.spend,
        'impressions', x.impressions, 'reach', x.reach, 'clicks', x.clicks, 'shop_clicks', x.shop_clicks,
        'lpv', x.lpv, 'results', x.results, 'rows', x.rows, 'cpm', x.cpm, 'cpc', x.cpc, 'ctr', x.ctr,
        'delivery', x.delivery, 'merge_version', x.merge_version,
        'created_at', dashboard._iso(x.created_at), 'updated_at', dashboard._iso(x.updated_at))) order by x.date, x.ad_key)
      from dashboard.daily_ads x where x.account_id = a.id and (p_since is null or x.rev > p_since)), '[]'),
    'clicks', coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
        'account_id', x.account_id, 'date', x.date, 'tag', x.tag, 'clicks', x.clicks,
        'by_region', x.by_region, 'by_source', x.by_source, 'merge_version', 1,
        'created_at', dashboard._iso(x.created_at), 'updated_at', dashboard._iso(x.updated_at))) order by x.date, x.tag)
      from dashboard.daily_clicks x where x.account_id = a.id and (p_since is null or x.rev > p_since)), '[]'),
    'uploads', coalesce((select jsonb_agg(jsonb_build_object(
        'account_id', x.account_id, 'kind', x.kind, 'file_hash', x.file_hash, 'file_name', x.file_name,
        'rows', x.rows, 'added', x.added, 'updated', x.updated, 'duplicates', x.duplicates,
        'period_start', x.period_start, 'period_end', x.period_end, 'uploaded_at', dashboard._iso(x.uploaded_at)) order by x.id)
      from dashboard.uploads x where x.account_id = a.id and (p_since is null or x.rev > p_since)), '[]'),
    'rowhashes', coalesce((select jsonb_agg(jsonb_build_object(
        'account_id', x.account_id, 'kind', x.kind, 'hash', x.hash, 'date', x.date) order by x.kind, x.hash)
      from dashboard.row_hashes x where x.account_id = a.id and (p_since is null or x.rev > p_since)), '[]'),
    'deletions', case when p_since is null then '[]'::jsonb else coalesce((select jsonb_agg(jsonb_build_object(
        'kind', x.kind, 'date', x.date) order by x.kind, x.date)
      from dashboard.day_deletions x where x.account_id = a.id and x.rev > p_since), '[]') end,
    'totals', jsonb_build_object(
      'affiliate', (select count(*) from dashboard.daily_affiliate x where x.account_id = a.id),
      'ads', (select count(*) from dashboard.daily_ads x where x.account_id = a.id),
      'clicks', (select count(*) from dashboard.daily_clicks x where x.account_id = a.id),
      'uploads', (select count(*) from dashboard.uploads x where x.account_id = a.id),
      'rowhashes', (select count(*) from dashboard.row_hashes x where x.account_id = a.id)))
  from dashboard.accounts a where a.id = p_account_id and dashboard._require_access(a.id)
$$;

-- Only the accounts this person may see.
create or replace function public.daily_list_accounts()
returns table (id bigint, kind text, name text, revision bigint, aggregates bigint, created_at text)
language plpgsql stable security definer set search_path = dashboard, pg_temp as $$
begin
  perform dashboard._require_member();
  return query select a.id, a.kind, a.name, a.revision,
    (select count(*) from dashboard.daily_affiliate x where x.account_id = a.id)
    + (select count(*) from dashboard.daily_ads x where x.account_id = a.id)
    + (select count(*) from dashboard.daily_clicks x where x.account_id = a.id),
    dashboard._iso(a.created_at)
  from dashboard.accounts a where dashboard.can_access(a.id) order by a.name;
end $$;

-- A new name becomes the caller's account. A name someone else owns, and the
-- caller was not granted, is refused (HTTP 423) instead of shared silently.
create or replace function public.daily_ensure_account(p_name text) returns jsonb
language plpgsql security definer set search_path = dashboard, pg_temp as $$
declare a dashboard.accounts;
begin
  perform dashboard._require_member();
  if not dashboard._label_ok(btrim(p_name), 2048) then raise exception 'Nama akun tidak valid' using errcode = 'PT400'; end if;
  insert into dashboard.accounts (kind, name, owner) values ('shopee', btrim(p_name), auth.uid())
    on conflict (kind, name) do nothing;
  select * into a from dashboard.accounts where kind = 'shopee' and name = btrim(p_name);
  if not dashboard.can_access(a.id) then
    raise exception 'Nama akun "%" sudah dipakai anggota lain di database bersama. Minta admin memberi Anda akses ke akun ini, atau pakai nama akun lain.', a.name
      using errcode = 'PT423';
  end if;
  return jsonb_build_object('id', a.id, 'name', a.name, 'revision', a.revision);
end $$;

-- Who am I to the shared database. Callable before approval.
create or replace function public.daily_whoami() returns jsonb
language sql stable security definer set search_path = dashboard, pg_temp as $$
  select jsonb_build_object('user_id', auth.uid(), 'member', dashboard.is_member(), 'admin', dashboard.is_admin())
$$;

create or replace function dashboard._require_admin() returns void
language plpgsql stable security definer set search_path = dashboard, pg_temp as $$
begin
  if not dashboard.is_admin() then raise exception 'Hanya admin yang bisa mengatur akses' using errcode = 'PT403'; end if;
end $$;

-- Everything the admin panel shows: every signed-up user, every account with
-- its owner, and every active grant.
create or replace function public.admin_overview() returns jsonb
language plpgsql stable security definer set search_path = dashboard, auth, pg_temp as $$
begin
  perform dashboard._require_admin();
  return jsonb_build_object(
    'users', coalesce((select jsonb_agg(jsonb_build_object('id', u.id, 'email', u.email,
        'member', coalesce(m.active, false), 'role', coalesce(m.role, 'member'), 'known', m.user_id is not null) order by u.email)
      from auth.users u left join dashboard.team_members m on m.user_id = u.id), '[]'),
    'accounts', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'name', a.name, 'owner', a.owner,
        'aggregates', (select count(*) from dashboard.daily_affiliate x where x.account_id = a.id)
          + (select count(*) from dashboard.daily_ads x where x.account_id = a.id)
          + (select count(*) from dashboard.daily_clicks x where x.account_id = a.id)) order by a.name)
      from dashboard.accounts a), '[]'),
    'access', coalesce((select jsonb_agg(jsonb_build_object('account_id', x.account_id, 'user_id', x.user_id))
      from dashboard.account_access x where x.granted), '[]'));
end $$;

-- Approve, revoke, or change the role of a signed-up user.
create or replace function public.admin_set_member(p_user_id uuid, p_active boolean, p_role text) returns jsonb
language plpgsql security definer set search_path = dashboard, auth, pg_temp as $$
begin
  perform dashboard._require_admin();
  if p_role is null or p_role not in ('member', 'admin') or p_active is null then
    raise exception 'Peran tidak valid' using errcode = 'PT400';
  end if;
  if p_user_id = auth.uid() and (not p_active or p_role <> 'admin') then
    raise exception 'Admin tidak bisa mencabut aksesnya sendiri' using errcode = 'PT400';
  end if;
  if not exists (select 1 from auth.users where id = p_user_id) then
    raise exception 'Pengguna tidak ditemukan' using errcode = 'PT404';
  end if;
  insert into dashboard.team_members as m (user_id, role, active) values (p_user_id, p_role, p_active)
    on conflict (user_id) do update set role = excluded.role, active = excluded.active;
  return jsonb_build_object('user_id', p_user_id, 'member', p_active, 'role', p_role);
end $$;

-- Let one person see (and save to) one account, or stop it.
create or replace function public.admin_set_access(p_account_id bigint, p_user_id uuid, p_granted boolean) returns jsonb
language plpgsql security definer set search_path = dashboard, auth, pg_temp as $$
begin
  perform dashboard._require_admin();
  if p_granted is null then raise exception 'Nilai akses tidak valid' using errcode = 'PT400'; end if;
  if not exists (select 1 from dashboard.accounts where id = p_account_id) then
    raise exception 'Akun tidak ditemukan' using errcode = 'PT404';
  end if;
  if not exists (select 1 from auth.users where id = p_user_id) then
    raise exception 'Pengguna tidak ditemukan' using errcode = 'PT404';
  end if;
  insert into dashboard.account_access as x (account_id, user_id, granted, granted_by, updated_at)
    values (p_account_id, p_user_id, p_granted, auth.uid(), now())
    on conflict (account_id, user_id) do update set granted = excluded.granted, granted_by = excluded.granted_by, updated_at = excluded.updated_at;
  return jsonb_build_object('account_id', p_account_id, 'user_id', p_user_id, 'granted', p_granted);
end $$;

-- Settings follow the account's access.
create or replace function public.daily_get_settings(p_account_id bigint) returns jsonb
language plpgsql stable security definer set search_path = dashboard, pg_temp as $$
begin
  if not exists (select 1 from dashboard.accounts where id = p_account_id) then
    perform dashboard._require_member();
    raise exception 'Akun tidak ditemukan' using errcode = 'PT404';
  end if;
  perform dashboard._require_access(p_account_id);
  return coalesce((select jsonb_object_agg(s.key, jsonb_build_object('value', s.value, 'updated_at', dashboard._iso(s.updated_at)))
    from dashboard.account_settings s where s.account_id = p_account_id), '{}'::jsonb);
end $$;

create or replace function public.daily_put_setting(p_account_id bigint, p_key text, p_set jsonb, p_remove text[])
returns jsonb
language plpgsql security definer set search_path = dashboard, pg_temp as $$
declare merged jsonb;
begin
  perform dashboard._require_member();
  if p_key is null or p_key not in ('tag_map', 'ad_id_map', 'opts', 'ads_account', 'meta') then
    raise exception 'Jenis pengaturan tidak dikenal' using errcode = 'PT400';
  end if;
  if p_set is null or jsonb_typeof(p_set) <> 'object' then
    raise exception 'Isi pengaturan tidak valid' using errcode = 'PT400';
  end if;
  perform 1 from dashboard.accounts where id = p_account_id for update;
  if not found then raise exception 'Akun tidak ditemukan' using errcode = 'PT404'; end if;
  perform dashboard._require_access(p_account_id);
  select (coalesce(s.value, '{}'::jsonb) || p_set) - coalesce(p_remove, '{}'::text[]) into merged
    from (select null) x left join dashboard.account_settings s on s.account_id = p_account_id and s.key = p_key;
  if not dashboard._settings_ok(p_key, merged) then
    raise exception 'Isi pengaturan tidak valid' using errcode = 'PT400';
  end if;
  insert into dashboard.account_settings as s (account_id, key, value, updated_at, updated_by)
    values (p_account_id, p_key, merged, now(), auth.uid())
    on conflict (account_id, key) do update set value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by;
  return merged;
end $$;

revoke execute on all functions in schema dashboard from public, anon, authenticated;
revoke execute on function public.daily_whoami(), public.admin_overview(), public.admin_set_member(uuid, boolean, text),
  public.admin_set_access(bigint, uuid, boolean) from public, anon;
grant execute on function public.daily_whoami(), public.admin_overview(), public.admin_set_member(uuid, boolean, text),
  public.admin_set_access(bigint, uuid, boolean) to authenticated;
