'use strict';

// Meta history tables (20261209010000_meta_history.sql) on a real Postgres,
// called as the "authenticated" role with RLS on, fed by meta-capture.js.
//
//   DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres node supabase/tests/meta-history.db.test.js
//
// Without a reachable Postgres the suite is skipped, unless REQUIRE_DB=1.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const C = require('../../meta-capture');

const BASE = process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/postgres';
const DB = 'meta_history_test_' + process.pid;
const DB_URL = BASE.replace(/\/[^/?]*(\?|$)/, '/' + DB + '$1');
const ROOT = path.join(__dirname, '..');
const OWNER = '00000000-0000-0000-0000-000000000011', OTHER = '00000000-0000-0000-0000-000000000012',
  ADMIN = '00000000-0000-0000-0000-000000000013';

function psql(url, sql) {
  try {
    return execFileSync('psql', [url, '-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=verbose'],
      { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
  } catch (error) {
    const stderr = String(error.stderr || error.message);
    const match = stderr.match(/ERROR:\s+([A-Z0-9]{5}):\s+([^\n]*)/);
    const failure = new Error(match ? match[2] : stderr);
    failure.code = match ? match[1] : 'PSQL';
    throw failure;
  }
}
const literal = value => { const tag = '$j' + Math.random().toString(36).slice(2) + '$'; return tag + value + tag; };
function rpc(uid, name, args) {
  const json = literal(JSON.stringify(args));
  const sql = name === 'meta_store'
    ? `select to_jsonb(public.meta_store((${json}::jsonb->>'p_account_id')::bigint, ${json}::jsonb->>'p_ad_account',
        (${json}::jsonb->>'p_since')::date, (${json}::jsonb->>'p_until')::date, ${json}::jsonb->'p_payload'))`
    : name === 'meta_read'
      ? `select to_jsonb(public.meta_read((${json}::jsonb->>'p_account_id')::bigint, (${json}::jsonb->>'p_since')::date,
          (${json}::jsonb->>'p_until')::date, coalesce((${json}::jsonb->>'p_placements')::boolean, false)))`
      : `select to_jsonb(public.daily_ensure_account(${json}::jsonb->>'p_name'))`;
  return JSON.parse(psql(DB_URL, `begin; set local role authenticated; set local request.jwt.claim.sub = '${uid}'; ${sql}; commit;`));
}
const row = (id, date, extra) => Object.assign({
  ad_id: id, adset_id: '2200000001', campaign_id: '3300000001', date_start: date, spend: '15000', impressions: '1000', reach: '800',
  clicks: '55', actions: [{ action_type: 'link_click', value: '42' }, { action_type: 'video_view', value: '300' }],
  video_thruplay_watched_actions: [{ action_type: 'video_view', value: '90' }],
}, extra || {});
const structure = (status, budget, link) => ({
  campaigns: [{ id: '3300000001', name: 'Camp', status: 'ACTIVE', objective: 'OUTCOME_TRAFFIC' }],
  adsets: [{ id: '2200000001', name: 'Set', campaign_id: '3300000001', status: 'ACTIVE', daily_budget: budget, optimization_goal: 'LINK_CLICKS' }],
  ads: [{ id: '1100000001', name: 'Ad', adset_id: '2200000001', campaign_id: '3300000001', status,
    creative: { id: '4400000001', object_story_spec: { link_data: { link } } } }],
});
function store(uid, account, since, until, input) {
  return C.payloads({ since, until, ...input }).map(part =>
    rpc(uid, 'meta_store', { p_account_id: account, p_ad_account: 'act_1001', p_since: part.since, p_until: part.until, p_payload: part.payload }));
}
const cases = [];
const test = (name, fn) => cases.push({ name, fn });
let ACCOUNT;

test('a pull stores creative metrics, placements, structure and Meta log', () => {
  ACCOUNT = rpc(OWNER, 'daily_ensure_account', { p_name: 'tokoku' }).id;
  const [done] = store(OWNER, ACCOUNT, '2026-12-01', '2026-12-02', {
    rows: [row('1100000001', '2026-12-01'), row('1100000001', '2026-12-02', { video_thruplay_watched_actions: undefined, actions: [] })],
    placementRows: [row('1100000001', '2026-12-01', { publisher_platform: 'instagram', platform_position: 'instagram_reels' })],
    structure: structure('ACTIVE', '100000', 'https://s.shopee.co.id/a'),
    activities: [{ event_time: '2026-12-01T03:00:00+0000', event_type: 'update_ad_set_budget', object_id: '2200000001',
      extra_data: JSON.stringify({ old_value: { old_value: 50000 }, new_value: { new_value: 100000 } }) }],
  });
  assert.deepEqual([done.ad_daily, done.placements, done.objects, done.log_changes, done.snapshot_changes], [2, 1, 3, 1, 0]);
  const read = rpc(OWNER, 'meta_read', { p_account_id: ACCOUNT, p_since: '2026-12-01', p_until: '2026-12-02', p_placements: true });
  assert.equal(read.ad_daily.length, 2);
  assert.equal(read.ad_daily[0].video_3s, 300);
  assert.equal(read.ad_daily[1].video_3s, null, 'no video metric stays empty, not zero');
  assert.equal(read.placements[0].position, 'instagram_reels');
  assert.equal(read.objects.find(o => o.level === 'ad').link_url, 'https://s.shopee.co.id/a');
  assert.equal(read.changes[0].field, 'budget');
  assert.deepEqual([read.changes[0].old_value, read.changes[0].new_value], ['50000', '100000']);
  assert.equal(read.totals.first_day, '2026-12-01');
  assert.ok(!('fetched_by' in read.ad_daily[0]));
});

test('a re-pull replaces the range: revised numbers win and days Meta no longer reports go away', () => {
  store(OWNER, ACCOUNT, '2026-12-01', '2026-12-02', {
    rows: [row('1100000001', '2026-12-01', { spend: '17000' })], placementRows: null, structure: null, activities: null,
  });
  const read = rpc(OWNER, 'meta_read', { p_account_id: ACCOUNT, p_since: '2026-12-01', p_until: '2026-12-02', p_placements: true });
  assert.equal(read.ad_daily.length, 1);
  assert.equal(read.ad_daily[0].spend, 17000);
  assert.equal(read.placements.length, 1, 'placements kept when the breakdown call failed');
  assert.equal(read.changes.length, 1, 'log entries are never removed');
});

test('the Meta log is stored once however often it is pulled', () => {
  const activities = [{ event_time: '2026-12-01T03:00:00+0000', event_type: 'update_ad_set_budget', object_id: '2200000001',
    extra_data: JSON.stringify({ old_value: { old_value: 50000 }, new_value: { new_value: 100000 } }) }];
  const [done] = store(OWNER, ACCOUNT, '2026-12-01', '2026-12-01', { rows: [row('1100000001', '2026-12-01')], structure: null, activities });
  assert.equal(done.log_changes, 0);
});

test('a status, budget or link different from the last pull is recorded as a snapshot change', () => {
  const [done] = store(OWNER, ACCOUNT, '2026-12-03', '2026-12-03', {
    rows: [row('1100000001', '2026-12-03')], structure: structure('PAUSED', '150000', 'https://s.shopee.co.id/b'), activities: [],
  });
  assert.equal(done.snapshot_changes, 3);
  const read = rpc(OWNER, 'meta_read', { p_account_id: ACCOUNT, p_since: '2026-12-01', p_until: '2026-12-31' });
  const snap = read.changes.filter(c => c.source === 'snapshot');
  assert.deepEqual(snap.map(c => c.field).sort(), ['daily_budget', 'link_url', 'status']);
  const status = snap.find(c => c.field === 'status');
  assert.deepEqual([status.old_value, status.new_value, status.object_id], ['ACTIVE', 'PAUSED', '1100000001']);
  assert.equal(read.objects.find(o => o.level === 'adset').daily_budget, 150000);
  // The same state again is not a change.
  const [again] = store(OWNER, ACCOUNT, '2026-12-03', '2026-12-03', {
    rows: [row('1100000001', '2026-12-03')], structure: structure('PAUSED', '150000', 'https://s.shopee.co.id/b'), activities: [],
  });
  assert.equal(again.snapshot_changes, 0);
});

test('only people with access read or write; admin sees everything', () => {
  assert.throws(() => rpc(OTHER, 'meta_read', { p_account_id: ACCOUNT, p_since: '2026-12-01', p_until: '2026-12-02' }), e => e.code === 'PT423');
  assert.throws(() => store(OTHER, ACCOUNT, '2026-12-01', '2026-12-01', { rows: [] }), e => e.code === 'PT423');
  assert.equal(rpc(ADMIN, 'meta_read', { p_account_id: ACCOUNT, p_since: '2026-12-01', p_until: '2026-12-02' }).ad_daily.length, 1);
  assert.throws(() => psql(DB_URL, `begin; set local role authenticated; select count(*) from dashboard.meta_ad_daily; commit;`), /permission denied/);
});

test('refused: tokens, rows outside the range, bad ad accounts', () => {
  const call = (payload, extra) => rpc(OWNER, 'meta_store', Object.assign({ p_account_id: ACCOUNT, p_ad_account: 'act_1001',
    p_since: '2026-12-01', p_until: '2026-12-01', p_payload: payload }, extra || {}));
  assert.throws(() => call({ token: 'EAAB', ad_daily: [] }), e => e.code === 'PT400');
  assert.throws(() => call({ ad_daily: [{ date: '2026-12-05', ad_id: '1100000001' }] }), e => e.code === 'PT400');
  assert.throws(() => call({ ad_daily: [] }, { p_ad_account: '1001' }), e => e.code === 'PT400');
  assert.throws(() => call({ ad_daily: {} }), e => e.code === 'PT400');
});

(async () => {
  try { psql(BASE, 'select 1'); } catch (error) {
    if (process.env.REQUIRE_DB === '1') throw error;
    console.log('Lewati uji riwayat Meta: Postgres tidak tersedia (' + error.message.split('\n')[0] + ')');
    return;
  }
  psql(BASE, `drop database if exists ${DB}; create database ${DB};`);
  let failed = 0;
  try {
    psql(DB_URL, fs.readFileSync(path.join(ROOT, 'tests/supabase-stub.sql'), 'utf8'));
    for (const file of fs.readdirSync(path.join(ROOT, 'migrations')).filter(f => f.endsWith('.sql')).sort())
      psql(DB_URL, fs.readFileSync(path.join(ROOT, 'migrations', file), 'utf8'));
    psql(DB_URL, `insert into auth.users values ('${OWNER}', 'pemilik@example.com'), ('${OTHER}', 'lain@example.com'), ('${ADMIN}', 'admin@example.com');
      insert into dashboard.team_members (user_id) values ('${OWNER}'), ('${OTHER}');
      insert into dashboard.team_members (user_id, role) values ('${ADMIN}', 'admin');`);
    for (const { name, fn } of cases) {
      try { await fn(); console.log('ok -', name); }
      catch (error) { failed++; console.error('not ok -', name, '\n', error); }
    }
  } finally {
    psql(BASE, `drop database if exists ${DB} with (force);`);
  }
  if (failed) { console.error(failed + ' gagal'); process.exit(1); }
  console.log(cases.length + ' uji riwayat Meta lulus');
})().catch(error => { console.error(error); process.exit(1); });
