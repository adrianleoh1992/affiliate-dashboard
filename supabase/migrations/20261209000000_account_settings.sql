-- Per-account settings in the shared database, so a second browser or a
-- second team member opens an account with the same tag pairings and the
-- same analysis settings instead of starting from an empty localStorage.
--
--   tag_map      manual ad -> Shopee tag pairings (Kelola Tag)      {ad: tag}
--   ad_id_map    Meta Ad ID -> tag learned from exact names          {id: tag}
--   opts         analysis settings (Setelan)                         {field: value}
--   ads_account  optional ads account label                          {name: text}
--   meta         Meta ad account choice, never the token             {field: value}
--
-- Every value is a flat JSON object. Writes are patches, not replacements:
-- a browser sends only the entries it changed (p_set) and the ones it removed
-- (p_remove), so two people editing different pairings never lose each
-- other's work. The same entry edited twice: the later write wins.
--
-- Same access model as the daily store: private schema, RLS on, no grants,
-- only the SECURITY DEFINER entry points below, for approved team members.
-- No Meta token is accepted: a 'token' field is refused.

create table dashboard.account_settings (
  account_id bigint not null references dashboard.accounts (id),
  key text not null check (key in ('tag_map', 'ad_id_map', 'opts', 'ads_account', 'meta')),
  value jsonb not null check (jsonb_typeof(value) = 'object' and octet_length(value::text) <= 1048576),
  updated_at timestamptz not null default now(),
  updated_by uuid,
  primary key (account_id, key)
);
alter table dashboard.account_settings enable row level security;
revoke all on dashboard.account_settings from public, anon, authenticated;

-- A value a browser can store back into localStorage as it is: flat, short
-- keys and values without control characters, strings (numbers in opts and
-- meta too), and no token anywhere.
create or replace function dashboard._settings_ok(p_key text, p_value jsonb) returns boolean
language sql immutable set search_path = dashboard, pg_catalog, pg_temp as $$
  select jsonb_typeof(p_value) = 'object'
    and not (p_value ? 'token')
    and not exists (
      select 1 from jsonb_each(p_value) e
      where not dashboard._label_ok(e.key, 2048)
        or case jsonb_typeof(e.value)
             when 'string' then not dashboard._label_ok(e.value #>> '{}', 2048, p_key in ('opts', 'meta'))
             when 'number' then p_key not in ('opts', 'meta')
             else true end
        or (p_key = 'ad_id_map' and e.key !~ '^[0-9]{1,30}$')
        or (p_key = 'ads_account' and e.key <> 'name'))
$$;

-- All settings of one account: {key: {value, updated_at}}.
create or replace function public.daily_get_settings(p_account_id bigint) returns jsonb
language plpgsql stable security definer set search_path = dashboard, pg_temp as $$
begin
  perform dashboard._require_member();
  if not exists (select 1 from dashboard.accounts where id = p_account_id) then
    raise exception 'Akun tidak ditemukan' using errcode = 'PT404';
  end if;
  return coalesce((select jsonb_object_agg(s.key, jsonb_build_object('value', s.value, 'updated_at', dashboard._iso(s.updated_at)))
    from dashboard.account_settings s where s.account_id = p_account_id), '{}'::jsonb);
end $$;

-- Patch one setting and return its new whole value.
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
  -- Serialise with saves on the same account; the daily revision is not changed.
  perform 1 from dashboard.accounts where id = p_account_id for update;
  if not found then raise exception 'Akun tidak ditemukan' using errcode = 'PT404'; end if;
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

revoke execute on function dashboard._settings_ok(text, jsonb) from public, anon, authenticated;
revoke execute on function public.daily_get_settings(bigint), public.daily_put_setting(bigint, text, jsonb, text[]) from public, anon;
grant execute on function public.daily_get_settings(bigint), public.daily_put_setting(bigint, text, jsonb, text[]) to authenticated;
