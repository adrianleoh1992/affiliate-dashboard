'use strict';
// Meta history capture: pure builders and the capture flow against a fake
// Meta API and a fake rpc. Synthetic data only.
const assert = require('node:assert/strict');
const test = require('node:test');
const C = require('./meta-capture');
const M = require('./meta-api');

const row = (id, date, extra) => Object.assign({
  ad_id: id, adset_id: '2200000001', campaign_id: '3300000001', date_start: date, date_stop: date,
  spend: '15000', impressions: '1000', reach: '800', clicks: '55', inline_link_clicks: '40',
  actions: [{ action_type: 'link_click', value: '42' }, { action_type: 'video_view', value: '300' }],
  video_play_actions: [{ action_type: 'video_view', value: '600' }],
  video_thruplay_watched_actions: [{ action_type: 'video_view', value: '90' }],
  video_p25_watched_actions: [{ action_type: 'video_view', value: '200' }],
  video_p100_watched_actions: [{ action_type: 'video_view', value: '40' }],
  quality_ranking: 'ABOVE_AVERAGE', engagement_rate_ranking: 'UNKNOWN', conversion_rate_ranking: 'BELOW_AVERAGE_20',
}, extra || {});

test('adDaily keeps creative metrics per ad and day, null when Meta gave no video metric', () => {
  const image = row('1100000002', '2026-12-01', { actions: [{ action_type: 'link_click', value: '5' }] });
  ['video_play_actions', 'video_thruplay_watched_actions', 'video_p25_watched_actions', 'video_p100_watched_actions'].forEach(k => delete image[k]);
  const out = C.adDaily([row('1100000001', '2026-12-01'), image, { ad_id: '', date_start: '2026-12-01', spend: '9' }]);
  assert.equal(out.length, 2);
  const v = out.find(r => r.ad_id === '1100000001');
  assert.deepEqual([v.spend, v.impressions, v.reach, v.clicks_all, v.link_clicks], [15000, 1000, 800, 55, 42]);
  assert.deepEqual([v.video_plays, v.video_3s, v.thruplay, v.video_p25, v.video_p50, v.video_p100], [600, 300, 90, 200, null, 40]);
  assert.deepEqual([v.quality_ranking, v.engagement_ranking, v.conversion_ranking], ['ABOVE_AVERAGE', '', 'BELOW_AVERAGE_20']);
  assert.equal(v.adset_id, '2200000001');
  const i = out.find(r => r.ad_id === '1100000002');
  assert.equal(i.link_clicks, 5);
  assert.equal(i.video_3s, null);
  assert.equal(i.video_plays, null);
});

test('adDaily falls back to inline_link_clicks only when the link_click action is absent', () => {
  const [r] = C.adDaily([row('1100000001', '2026-12-01', { actions: [] })]);
  assert.equal(r.link_clicks, 40);
});

test('placements group per ad, day, platform and position', () => {
  const out = C.placements([
    row('1100000001', '2026-12-01', { publisher_platform: 'instagram', platform_position: 'instagram_stories' }),
    row('1100000001', '2026-12-01', { publisher_platform: 'facebook', platform_position: 'feed', actions: [] }),
  ]);
  assert.equal(out.length, 2);
  const fb = out.find(p => p.platform === 'facebook');
  assert.equal(fb.link_clicks, 40);
  assert.equal(fb.video_3s, null);
  assert.equal(out.find(p => p.platform === 'instagram').video_3s, 300);
});

test('linkOf finds the landing URL in the usual creative shapes', () => {
  assert.equal(C.linkOf({ object_story_spec: { link_data: { link: 'https://s.shopee.co.id/a' } } }), 'https://s.shopee.co.id/a');
  assert.equal(C.linkOf({ object_story_spec: { video_data: { call_to_action: { value: { link: 'https://s.shopee.co.id/v' } } } } }), 'https://s.shopee.co.id/v');
  assert.equal(C.linkOf({ asset_feed_spec: { link_urls: [{ website_url: 'https://s.shopee.co.id/f' }] } }), 'https://s.shopee.co.id/f');
  assert.equal(C.linkOf({ link_url: 'https://x.test/l' }), 'https://x.test/l');
  assert.equal(C.linkOf(null), '');
});

test('objects carry structure with budgets on campaigns and ad sets only', () => {
  const out = C.objects({
    campaigns: [{ id: '3300000001', name: 'Camp', status: 'ACTIVE', objective: 'OUTCOME_TRAFFIC', daily_budget: '5000000' }],
    adsets: [{ id: '2200000001', name: 'Set', campaign_id: '3300000001', status: 'ACTIVE', daily_budget: '100000', optimization_goal: 'LINK_CLICKS', created_time: '2026-11-01T10:00:00+0700' }],
    ads: [{ id: '1100000001', name: 'Ad', adset_id: '2200000001', campaign_id: '3300000001', status: 'PAUSED',
      creative: { id: '4400000001', object_story_spec: { link_data: { link: 'https://s.shopee.co.id/a' } } } }],
  });
  const ad = out.find(o => o.level === 'ad'), set = out.find(o => o.level === 'adset'), camp = out.find(o => o.level === 'campaign');
  assert.equal(ad.link_url, 'https://s.shopee.co.id/a');
  assert.equal(ad.parent_id, '2200000001');
  assert.equal(ad.creative_id, '4400000001');
  assert.ok(!('daily_budget' in ad));
  assert.equal(set.daily_budget, 100000);
  assert.equal(set.optimization_goal, 'LINK_CLICKS');
  assert.equal(set.created_time, '2026-11-01T10:00:00+0700');
  assert.equal(camp.objective, 'OUTCOME_TRAFFIC');
  assert.equal(camp.daily_budget, 5000000);
});

test('changes read Meta activity entries with old and new values and a stable key', () => {
  const entry = {
    event_time: '2026-12-03T09:15:00+0000', event_type: 'update_ad_set_budget', translated_event_type: 'Anggaran ad set diperbarui',
    object_id: '2200000001', object_name: 'Set', object_type: 'CAMPAIGN_GROUP', actor_name: 'Admin',
    extra_data: JSON.stringify({ old_value: { old_value: 100000, currency: 'IDR' }, new_value: { new_value: 150000, currency: 'IDR' } }),
  };
  const status = { event_time: '2026-12-04T01:00:00+0000', event_type: 'update_ad_run_status', object_id: '1100000001',
    extra_data: JSON.stringify({ old_value: 'Active', new_value: 'Paused' }) };
  const [a, b] = C.changes([entry, status, { event_type: 'x' }]);
  assert.equal(a.field, 'budget');
  assert.equal(a.old_value, '100000');
  assert.equal(a.new_value, '150000');
  assert.match(a.change_key, /^[0-9a-f]{16}$/);
  assert.equal(C.changes([entry])[0].change_key, a.change_key);
  assert.equal(b.field, 'status');
  assert.deepEqual([b.old_value, b.new_value], ['Active', 'Paused']);
  assert.equal(C.changes([{ event_time: '2026-12-04T01:00:00+0000', event_type: 'x', extra_data: '{bad' }])[0].extra.raw, '{bad');
});

test('payloads split long pulls into 31-day windows; structure and log go with the first', () => {
  const rows = [row('1100000001', '2026-01-01'), row('1100000001', '2026-02-15')];
  const parts = C.payloads({ since: '2026-01-01', until: '2026-02-20', rows, placementRows: null, structure: { ads: [], adsets: [], campaigns: [] }, activities: [] });
  assert.deepEqual(parts.map(p => [p.since, p.until]), [['2026-01-01', '2026-01-31'], ['2026-02-01', '2026-02-20']]);
  assert.equal(parts[0].payload.ad_daily.length, 1);
  assert.equal(parts[1].payload.ad_daily.length, 1);
  assert.ok('objects' in parts[0].payload && 'changes' in parts[0].payload);
  assert.ok(!('objects' in parts[1].payload));
  // A failed placement call leaves stored placements alone: no key at all.
  assert.ok(!('placements' in parts[0].payload));
});

test('capture stores what Meta returned and names the parts it could not read', async () => {
  const calls = [];
  const api = {
    fetchPlacements: async () => { throw new M.MetaApiError('no', { code: 100 }); },
    fetchStructure: async (token, ids) => ({ ads: ids.map(id => ({ id, name: 'Ad' })), adsets: [], campaigns: [], creative: false }),
    fetchActivities: async () => [{ event_time: '2026-12-01T00:00:00+0000', event_type: 'update_ad_run_status', object_id: '1100000001' }],
  };
  const rpc = async (name, args) => { calls.push({ name, args }); return { ad_daily: args.p_payload.ad_daily.length, objects: (args.p_payload.objects || []).length, log_changes: (args.p_payload.changes || []).length }; };
  const out = await C.capture({ api, rpc, token: 't', adAccount: 'act_1', since: '2026-12-01', until: '2026-12-02',
    result: { rows: [row('1100000001', '2026-12-01')], creative: true }, remoteId: 7 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, 'meta_store');
  assert.equal(calls[0].args.p_account_id, 7);
  assert.ok(!JSON.stringify(calls[0].args).includes('"t"'), 'token never sent to the database');
  assert.deepEqual(out.failed, ['placement', 'link iklan']);
  assert.equal(out.totals.ad_daily, 1);
  assert.match(C.describe(out), /Tidak terbaca dari Meta: placement, link iklan/);
});

test('a cancel stops capture instead of being reported as a missing part', async () => {
  const abort = Object.assign(new Error('x'), { name: 'AbortError' });
  const api = { fetchPlacements: async () => { throw abort; }, fetchStructure: async () => ({}), fetchActivities: async () => [] };
  await assert.rejects(C.capture({ api, rpc: async () => ({}), token: 't', adAccount: 'act_1', since: '2026-12-01', until: '2026-12-01', result: { rows: [] }, remoteId: 1 }), /x/);
});
