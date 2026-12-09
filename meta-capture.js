/* ── Meta history to the cloud ────────────────────────────────────────────────
   After a pull from Ads Manager (meta-connect.js), and only while signed in to
   the shared database, three more things are read from Meta with the same
   token and stored per Shopee account (public.meta_store):

     creative metrics   per ad per day: impressions, reach, all clicks, link
                        clicks, video plays, 3-second views, ThruPlay,
                        quartiles, rankings (rows of the pull itself)
     placements         the same per platform and position (one more call)
     structure          campaign / ad set / ad settings: status, objective,
                        budgets, optimization goal, the ad's link
     change history     Meta's activity log for the pulled dates, plus what
                        the database sees changed since the last pull

   This never touches the dashboard numbers or saved spend: daily_ads stays
   the only cost source. Each part may fail on its own (a token without some
   permission); what was read is still stored and the rest is reported.
   The token is never sent to the database. */
'use strict';
const MetaCapture = (() => {
  const WINDOW_DAYS = 31;
  const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
  const isId = s => /^\d{6,30}$/.test(String(s || ''));
  const num = v => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
  // Text the database accepts: no control characters, bounded length.
  const clean = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ').trim().slice(0, max);
  const shift = (d, n) => { const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };

  // Meta's action lists: [{action_type, value}]. One type, or the whole list
  // summed for the video_* fields (which hold one entry per action type).
  function action(list, type) {
    if (!Array.isArray(list)) return null;
    const hits = list.filter(a => a && (type == null || a.action_type === type));
    return hits.length ? hits.reduce((s, a) => s + num(a.value), 0) : null;
  }
  const ranking = v => { const s = clean(v, 64).toUpperCase(); return s === 'UNKNOWN' ? '' : s; };

  /* 64-bit FNV-1a as two 32-bit halves: a stable key for one activity entry. */
  function hash(text) {
    let h1 = 0x811c9dc5, h2 = 0x01000193;
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
      h2 = Math.imul(h2 ^ c, 0x5bd1e995) >>> 0;
    }
    return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
  }

  function adDaily(rows) {
    const by = new Map();
    for (const r of rows || []) {
      const date = r && r.date_start, id = r && String(r.ad_id || '');
      if (!isDate(date) || !isId(id)) continue;
      const video = {
        video_plays: action(r.video_play_actions), video_3s: action(r.actions, 'video_view'),
        thruplay: action(r.video_thruplay_watched_actions), video_p25: action(r.video_p25_watched_actions),
        video_p50: action(r.video_p50_watched_actions), video_p75: action(r.video_p75_watched_actions),
        video_p95: action(r.video_p95_watched_actions), video_p100: action(r.video_p100_watched_actions),
      };
      const row = {
        date, ad_id: id, adset_id: isId(r.adset_id) ? String(r.adset_id) : '', campaign_id: isId(r.campaign_id) ? String(r.campaign_id) : '',
        spend: num(r.spend), impressions: num(r.impressions), reach: num(r.reach), clicks_all: num(r.clicks),
        link_clicks: action(r.actions, 'link_click') != null ? action(r.actions, 'link_click') : num(r.inline_link_clicks),
        ...video,
        quality_ranking: ranking(r.quality_ranking), engagement_ranking: ranking(r.engagement_rate_ranking),
        conversion_ranking: ranking(r.conversion_rate_ranking),
      };
      const key = date + '|' + id, prev = by.get(key);
      if (!prev) { by.set(key, row); continue; }
      // The same ad twice on one day (paging overlap) adds up; it does not replace.
      for (const k of ['spend', 'impressions', 'reach', 'clicks_all', 'link_clicks']) prev[k] += row[k];
      for (const k of Object.keys(video)) if (row[k] != null) prev[k] = (prev[k] || 0) + row[k];
    }
    return [...by.values()].sort((a, b) => a.date.localeCompare(b.date) || a.ad_id.localeCompare(b.ad_id));
  }

  function placements(rows) {
    const by = new Map();
    for (const r of rows || []) {
      const date = r && r.date_start, id = r && String(r.ad_id || '');
      if (!isDate(date) || !isId(id)) continue;
      const platform = clean(r.publisher_platform, 64) || 'unknown', position = clean(r.platform_position, 128) || 'unknown';
      const key = [date, id, platform, position].join('|');
      const link = action(r.actions, 'link_click'), v3 = action(r.actions, 'video_view');
      const prev = by.get(key) || { date, ad_id: id, platform, position, spend: 0, impressions: 0, reach: 0, clicks_all: 0, link_clicks: 0, video_3s: null };
      prev.spend += num(r.spend); prev.impressions += num(r.impressions); prev.reach += num(r.reach); prev.clicks_all += num(r.clicks);
      prev.link_clicks += link != null ? link : num(r.inline_link_clicks);
      if (v3 != null) prev.video_3s = (prev.video_3s || 0) + v3;
      by.set(key, prev);
    }
    return [...by.values()];
  }

  /* The URL a person lands on from the ad. Meta keeps it in different places
     per creative type; the first one present wins. */
  function linkOf(creative) {
    if (!creative || typeof creative !== 'object') return '';
    const oss = creative.object_story_spec || {}, feed = creative.asset_feed_spec || {};
    const cta = d => d && d.call_to_action && d.call_to_action.value && d.call_to_action.value.link;
    const candidates = [
      oss.link_data && oss.link_data.link, cta(oss.link_data), cta(oss.video_data), oss.template_data && oss.template_data.link,
      Array.isArray(feed.link_urls) && feed.link_urls[0] && feed.link_urls[0].website_url,
      creative.link_url, creative.object_url, creative.template_url,
    ];
    return clean(candidates.find(x => typeof x === 'string' && x.trim()) || '', 4096);
  }
  const budget = v => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
  const time = v => (typeof v === 'string' && !Number.isNaN(Date.parse(v.replace(/([+-]\d{2})(\d{2})$/, '$1:$2'))) ? v : null);

  function objects(structure) {
    if (!structure) return [];
    const base = (o, level) => ({
      object_id: String(o.id), level, name: clean(o.name, 2048), status: clean(o.status, 64), effective_status: clean(o.effective_status, 64),
      daily_budget: budget(o.daily_budget), lifetime_budget: budget(o.lifetime_budget),
      bid_strategy: clean(o.bid_strategy, 128), created_time: time(o.created_time), updated_time: time(o.updated_time),
    });
    const out = [];
    for (const c of structure.campaigns || []) if (c && isId(c.id)) out.push({ ...base(c, 'campaign'), objective: clean(c.objective, 128) });
    for (const s of structure.adsets || []) if (s && isId(s.id)) out.push({ ...base(s, 'adset'),
      parent_id: isId(s.campaign_id) ? String(s.campaign_id) : '', campaign_id: isId(s.campaign_id) ? String(s.campaign_id) : '',
      optimization_goal: clean(s.optimization_goal, 128) });
    for (const a of structure.ads || []) if (a && isId(a.id)) {
      const row = { ...base(a, 'ad'), parent_id: isId(a.adset_id) ? String(a.adset_id) : '', campaign_id: isId(a.campaign_id) ? String(a.campaign_id) : '',
        link_url: linkOf(a.creative), creative_id: a.creative && /^\d{1,30}$/.test(String(a.creative.id || '')) ? String(a.creative.id) : '' };
      // Ads have no budget of their own.
      delete row.daily_budget; delete row.lifetime_budget;
      out.push(row);
    }
    return out;
  }

  // What kind of decision an activity entry belongs to.
  function fieldOf(type) {
    const t = String(type || '').toLowerCase();
    if (/budget|spend_cap/.test(t)) return 'budget';
    if (/run_status|status|pause|archive|delete/.test(t)) return 'status';
    if (/creative|link/.test(t)) return 'creative';
    if (/bid/.test(t)) return 'bid';
    if (/target|audience/.test(t)) return 'targeting';
    if (/name/.test(t)) return 'name';
    if (/create/.test(t)) return 'created';
    return '';
  }
  const show = v => (v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));
  // extra_data is a JSON string; budget entries look like
  // {"old_value":{"old_value":5000000,"currency":"IDR"},"new_value":{...}},
  // other types use plain old_value/new_value. Unknown shapes are kept whole.
  function oldNew(extra, side) {
    if (!extra || typeof extra !== 'object') return '';
    const v = extra[side];
    if (v && typeof v === 'object' && !Array.isArray(v) && side in v) return show(v[side]);
    return show(v);
  }

  function changes(entries) {
    const out = [];
    for (const e of entries || []) {
      if (!e || !e.event_time || Number.isNaN(Date.parse(String(e.event_time).replace(/([+-]\d{2})(\d{2})$/, '$1:$2')))) continue;
      let extra = null;
      if (typeof e.extra_data === 'string' && e.extra_data) { try { extra = JSON.parse(e.extra_data); } catch (_) { extra = { raw: e.extra_data.slice(0, 4000) }; } }
      else if (e.extra_data && typeof e.extra_data === 'object') extra = e.extra_data;
      if (extra && JSON.stringify(extra).length > 15000) extra = { truncated: JSON.stringify(extra).slice(0, 4000) };
      out.push({
        change_key: hash([e.event_time, e.event_type, e.object_id, typeof e.extra_data === 'string' ? e.extra_data : JSON.stringify(e.extra_data || null)].join('|')),
        changed_at: e.event_time, object_id: /^\d{1,30}$/.test(String(e.object_id || '')) ? String(e.object_id) : '',
        object_type: clean(e.object_type, 64), object_name: clean(e.object_name, 2048), event_type: clean(e.event_type, 128),
        label: clean(e.translated_event_type, 512), field: fieldOf(e.event_type),
        old_value: clean(oldNew(extra, 'old_value'), 4096), new_value: clean(oldNew(extra, 'new_value'), 4096),
        actor_name: clean(e.actor_name, 512), extra,
      });
    }
    return out;
  }

  /* One meta_store call per window of at most 31 days, so a long pull is
     never one huge request. Objects and the change log go with the first. */
  function payloads({ since, until, rows, placementRows, structure, activities }) {
    const daily = adDaily(rows), place = placementRows ? placements(placementRows) : null, out = [];
    for (let start = since; start <= until; start = shift(start, WINDOW_DAYS)) {
      const end = shift(start, WINDOW_DAYS - 1) < until ? shift(start, WINDOW_DAYS - 1) : until;
      const inside = r => r.date >= start && r.date <= end;
      const payload = { ad_daily: daily.filter(inside) };
      if (place) payload.placements = place.filter(inside);
      if (!out.length) {
        if (structure) payload.objects = objects(structure);
        if (activities) payload.changes = changes(activities);
      }
      out.push({ since: start, until: end, payload });
    }
    return out;
  }

  /* Read the extra parts from Meta, then store them. Returns a summary for
     the person: what was stored and which parts could not be read. */
  async function capture({ api, rpc, token, adAccount, since, until, result, remoteId, signal, now }) {
    const failed = [];
    const rows = (result && result.rows) || [];
    const adIds = [...new Set(rows.map(r => String(r.ad_id || '')).filter(isId))];
    let placementRows = null, structure = null, activities = null;
    try { placementRows = await api.fetchPlacements(token, adAccount, since, until, { signal }); }
    catch (err) { if (err && err.name === 'AbortError') throw err; failed.push('placement'); }
    try { structure = adIds.length ? await api.fetchStructure(token, adIds, { signal }) : { ads: [], adsets: [], campaigns: [] }; }
    catch (err) { if (err && err.name === 'AbortError') throw err; failed.push('struktur iklan'); }
    try { activities = await api.fetchActivities(token, adAccount, since, until, { signal, now }); }
    catch (err) { if (err && err.name === 'AbortError') throw err; failed.push('riwayat perubahan Meta'); }
    if (structure && structure.creative === false) failed.push('link iklan');
    if (result && result.creative === false) failed.push('metrik video');
    const totals = { ad_daily: 0, placements: 0, objects: 0, snapshot_changes: 0, log_changes: 0 };
    for (const part of payloads({ since, until, rows, placementRows, structure, activities })) {
      const done = await rpc('meta_store', { p_account_id: remoteId, p_ad_account: adAccount, p_since: part.since, p_until: part.until, p_payload: part.payload });
      Object.keys(totals).forEach(k => { totals[k] += num(done && done[k]); });
    }
    return { totals, failed };
  }

  function describe(summary) {
    const t = summary.totals;
    const parts = [`${t.ad_daily} baris metrik iklan harian`];
    if (t.placements) parts.push(`${t.placements} baris placement`);
    if (t.objects) parts.push(`${t.objects} kampanye/ad set/iklan`);
    const fresh = t.log_changes + t.snapshot_changes;
    parts.push(fresh ? `${fresh} perubahan baru di riwayat` : 'tidak ada perubahan baru di riwayat');
    let text = 'Riwayat Meta tersimpan di cloud: ' + parts.join(', ') + '.';
    if (summary.failed.length) text += ' Tidak terbaca dari Meta: ' + summary.failed.join(', ') + '.';
    return text;
  }

  /* ── Browser glue ───────────────────────────────────────────────────────── */
  function browser() {
    let LAST = null;
    async function afterPull({ api, token, adAccount, since, until, result, acct }) {
      const store = window.__cloudStore, client = store && store.client;
      if (!client || !client.configured || !client.signedIn) {
        LAST = { state: 'signed-out' };
        return { state: 'signed-out', message: 'Riwayat dan metrik kreatif Meta tidak disimpan karena belum masuk ke database bersama.' };
      }
      try {
        const rpc = (name, args) => client.rpc(name, args);
        let remote = ((await rpc('daily_list_accounts')) || []).find(a => a.name === acct);
        if (!remote) remote = await rpc('daily_ensure_account', { p_name: acct });
        const summary = await capture({ api, rpc, token, adAccount, since, until, result, remoteId: remote.id });
        LAST = { state: 'saved', at: new Date(), acct, summary };
        return { state: 'saved', summary, message: describe(summary) };
      } catch (err) {
        LAST = { state: 'error', message: err && err.message };
        return { state: 'error', message: 'Riwayat Meta gagal disimpan ke cloud: ' + ((err && err.message) || 'kesalahan tidak dikenal') + '. Data dashboard tidak berubah; tarik ulang untuk mencoba lagi.' };
      }
    }
    // What the cloud holds for this account, for the line in the Meta dialog.
    async function summary(acct) {
      const store = window.__cloudStore, client = store && store.client;
      if (!client || !client.configured || !client.signedIn || !acct) return null;
      const remote = ((await client.rpc('daily_list_accounts')) || []).find(a => a.name === acct);
      if (!remote) return null;
      const today = new Date().toISOString().slice(0, 10);
      const data = await client.rpc('meta_read', { p_account_id: remote.id, p_since: shift(today, -30), p_until: today, p_placements: false });
      return data;
    }
    return { afterPull, summary, last: () => LAST };
  }

  const api = { adDaily, placements, linkOf, objects, changes, payloads, capture, describe, hash, fieldOf };
  if (typeof window !== 'undefined' && typeof document !== 'undefined') Object.assign(api, browser());
  return api;
})();
if (typeof window !== 'undefined') window.MetaCapture = MetaCapture;
if (typeof module !== 'undefined' && module.exports) module.exports = MetaCapture;
