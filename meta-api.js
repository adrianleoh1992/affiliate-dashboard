/* Meta Marketing API → Meta Ads daily report.
   The browser calls graph.facebook.com directly with the user's own token; there
   is no backend, so the token never leaves this device except to Meta itself.
   The result is rendered as CSV text with the exact Ads Manager export headers
   and handed to the same import pipeline as an uploaded file, so validation,
   deduplication, matching and daily storage stay one code path. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('papaparse'));
  else root.MetaApi = factory(root.Papa);
})(typeof self !== 'undefined' ? self : this, function (Papa) {
  'use strict';

  const VERSION = 'v24.0';
  const BASE = 'https://graph.facebook.com/';
  // Short windows keep each synchronous Insights call well under Meta's
  // "reduce the amount of data" limit on large accounts.
  const CHUNK_DAYS = 14;
  const MAX_DAYS = 400;
  const PAGE_LIMIT = 500;
  const MAX_PAGES = 400;
  const INSIGHT_FIELDS = ['ad_id', 'ad_name', 'adset_name', 'campaign_name', 'account_currency', 'spend', 'impressions',
    'reach', 'frequency', 'inline_link_clicks', 'clicks', 'inline_link_click_ctr', 'cpm', 'actions',
    'quality_ranking', 'engagement_rate_ranking', 'conversion_rate_ranking'];
  // Kept in the cloud as creative metrics (meta-capture.js); the CSV ignores
  // them. If Meta refuses one (code 100), the pull retries without them so
  // spend is never lost to a metric.
  const CREATIVE_FIELDS = ['campaign_id', 'adset_id', 'video_play_actions', 'video_thruplay_watched_actions',
    'video_p25_watched_actions', 'video_p50_watched_actions', 'video_p75_watched_actions', 'video_p95_watched_actions',
    'video_p100_watched_actions'];
  const PLACEMENT_FIELDS = ['ad_id', 'spend', 'impressions', 'reach', 'inline_link_clicks', 'clicks', 'actions'];
  const ACTIVITY_FIELDS = ['event_time', 'event_type', 'translated_event_type', 'object_id', 'object_name', 'object_type',
    'extra_data', 'actor_name'];
  const STRUCTURE_FIELDS = {
    ad: 'id,name,status,effective_status,adset_id,campaign_id,created_time,updated_time',
    creative: 'creative{id,object_story_spec,asset_feed_spec,link_url,object_url,template_url}',
    adset: 'id,name,campaign_id,status,effective_status,daily_budget,lifetime_budget,optimization_goal,bid_strategy,created_time,updated_time',
    campaign: 'id,name,status,effective_status,objective,daily_budget,lifetime_budget,bid_strategy,created_time,updated_time',
  };
  // Insights at level=ad leave out ARCHIVED and DELETED ads unless a status
  // filter names them (Meta: "Manage Your Ad Object's Status"). Losing ads are
  // exactly the ones people delete, so every status is requested explicitly.
  const ALL_STATUSES = ['ACTIVE', 'PAUSED', 'CAMPAIGN_PAUSED', 'ADSET_PAUSED', 'IN_PROCESS', 'WITH_ISSUES', 'PENDING_REVIEW',
    'DISAPPROVED', 'PREAPPROVED', 'PENDING_BILLING_INFO', 'ARCHIVED', 'DELETED'];
  const RANKING = {
    ABOVE_AVERAGE: 'Above average', AVERAGE: 'Average',
    BELOW_AVERAGE_35: 'Below average - Bottom 35% of ads', BELOW_AVERAGE_20: 'Below average - Bottom 20% of ads',
    BELOW_AVERAGE_10: 'Below average - Bottom 10% of ads',
  };

  /* Columns that describe the ad as it is now, not as it was that day: Insights
     reports the current name and status for every past date. The dashboard
     keeps them readable but out of each row's fingerprint (meta-connect.js),
     so a re-pulled day is recognized by its numbers, not by today's labels. */
  const VOLATILE_COLUMNS = ['Ad name', 'Ad set name', 'Campaign name', 'Ad delivery',
    'Quality ranking', 'Engagement rate ranking', 'Conversion rate ranking'];

  class MetaApiError extends Error {
    constructor(message, info) { super(message); this.name = 'MetaApiError'; Object.assign(this, info || {}); }
  }

  const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(s) && new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) === s;
  const shift = (d, n) => { const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
  const daysBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 864e5) + 1;

  function normalizeAccountId(id) {
    const digits = String(id == null ? '' : id).trim().replace(/^act_/i, '');
    if (!/^\d{3,20}$/.test(digits)) throw new MetaApiError('ID akun iklan tidak valid. Gunakan angka ID akun iklan (contoh: act_1234567890).', { kind: 'input' });
    return 'act_' + digits;
  }

  function splitRange(since, until, size) {
    if (!isDate(since) || !isDate(until)) throw new MetaApiError('Tanggal harus berformat YYYY-MM-DD.', { kind: 'input' });
    if (since > until) throw new MetaApiError('Tanggal mulai harus sebelum tanggal akhir.', { kind: 'input' });
    if (daysBetween(since, until) > MAX_DAYS) throw new MetaApiError(`Rentang maksimal ${MAX_DAYS} hari per tarikan. Pecah menjadi beberapa periode.`, { kind: 'input' });
    const out = [];
    for (let start = since; start <= until; start = shift(start, size || CHUNK_DAYS)) {
      const end = shift(start, (size || CHUNK_DAYS) - 1);
      out.push({ since: start, until: end < until ? end : until });
    }
    return out;
  }

  /* Graph API error codes → what the user can actually do about it. */
  function describeError(body, status) {
    const e = (body && body.error) || {};
    const code = Number(e.code), sub = Number(e.error_subcode);
    const info = { code, subcode: sub, status, metaMessage: e.message || '', traceId: e.fbtrace_id || '' };
    if (code === 190 || code === 102 || code === 2500) {
      info.kind = 'token';
      return new MetaApiError(sub === 463 || sub === 467
        ? 'Token Meta sudah kedaluwarsa. Buat token baru (disarankan token System User yang tidak kedaluwarsa), lalu tempel ulang.'
        : 'Token Meta tidak valid atau sudah dicabut. Buat token baru dengan izin ads_read, lalu tempel ulang.', info);
    }
    if (code === 10 || code === 200 || code === 272 || (code >= 200 && code < 300) || (code === 100 && sub === 33)) {
      info.kind = 'permission';
      return new MetaApiError('Akun iklan tidak ditemukan atau token tidak punya akses ke akun ini. Pastikan token memiliki izin ads_read dan pengguna/System User ditugaskan ke akun iklan tersebut.', info);
    }
    if ([4, 17, 32, 341, 613].includes(code) || (code >= 80000 && code <= 80014)) {
      info.kind = 'rate';
      return new MetaApiError('Batas permintaan Meta API tercapai. Tunggu beberapa menit lalu tarik lagi, atau persempit rentang tanggal.', info);
    }
    if (code === 1 || code === 2) {
      info.kind = 'transient';
      return new MetaApiError('Meta sedang tidak dapat memproses permintaan (sering terjadi pada data besar). Coba lagi atau persempit rentang tanggal.', info);
    }
    info.kind = 'api';
    return new MetaApiError('Meta menolak permintaan' + (e.message ? ': ' + e.message : ` (HTTP ${status}).`), info);
  }

  function create(options) {
    options = options || {};
    const fetchImpl = options.fetch || (typeof fetch === 'function' ? fetch.bind(typeof self !== 'undefined' ? self : globalThis) : null);
    const version = options.version || VERSION;
    if (!fetchImpl) throw new Error('fetch tidak tersedia');

    async function get(url, token, signal) {
      let response, body;
      try {
        // access_token as a query parameter keeps this a simple CORS GET with no
        // preflight, the way Meta's own JS SDK calls the Graph API. It is added
        // only here, so errors and paging state never carry it.
        const target = new URL(url);
        target.searchParams.set('access_token', token);
        response = await fetchImpl(target.toString(), { method: 'GET', signal, credentials: 'omit', referrerPolicy: 'no-referrer' });
      } catch (err) {
        if (err && err.name === 'AbortError') throw err;
        throw new MetaApiError('Tidak dapat menghubungi Meta. Periksa koneksi internet, lalu coba lagi.', { kind: 'network' });
      }
      // A cancel that lands while the body is read must stay a cancel, not
      // turn into an API error that callers may swallow.
      try { body = await response.json(); } catch (err) { if ((err && err.name === 'AbortError') || (signal && signal.aborted)) throw err; body = null; }
      if (!response.ok || !body || body.error) throw describeError(body, response.status);
      return body;
    }
    function url(path, params) {
      const u = new URL(BASE + version + '/' + path);
      Object.entries(params || {}).forEach(([k, v]) => u.searchParams.set(k, typeof v === 'string' ? v : JSON.stringify(v)));
      return u.toString();
    }
    // Paging links must stay on graph.facebook.com: the token is sent with
    // each follow-up request.
    function safeNext(next) {
      if (!next) return null;
      const u = new URL(next);
      if (u.protocol !== 'https:' || u.hostname !== 'graph.facebook.com') throw new MetaApiError('Link halaman berikutnya dari Meta tidak dikenali.', { kind: 'api' });
      u.searchParams.delete('access_token');
      return u.toString();
    }
    async function all(first, token, signal) {
      const out = [];
      let next = first, pages = 0;
      while (next) {
        if (++pages > MAX_PAGES) throw new MetaApiError('Data terlalu banyak untuk satu tarikan. Persempit rentang tanggal.', { kind: 'input' });
        const body = await get(next, token, signal);
        out.push(...(Array.isArray(body.data) ? body.data : []));
        next = safeNext(body.paging && body.paging.next);
      }
      return out;
    }
    function requireToken(token) {
      const t = String(token == null ? '' : token).trim();
      if (!t) throw new MetaApiError('Tempel token akses Meta terlebih dahulu.', { kind: 'input' });
      if (/\s/.test(t)) throw new MetaApiError('Token mengandung spasi. Salin ulang token tanpa spasi atau baris baru.', { kind: 'input' });
      return t;
    }

    async function listAdAccounts(token, signal) {
      token = requireToken(token);
      const rows = await all(url('me/adaccounts', { fields: 'name,account_id,currency,timezone_name,account_status', limit: '200' }), token, signal);
      return rows.map(a => ({
        id: 'act_' + String(a.account_id || String(a.id || '').replace(/^act_/, '')),
        name: String(a.name || a.account_id || a.id || ''), currency: String(a.currency || ''),
        timezone: String(a.timezone_name || ''), status: Number(a.account_status),
      })).filter(a => /^act_\d+$/.test(a.id)).sort((a, b) => a.name.localeCompare(b.name));
    }

    async function fetchDelivery(adIds, token, signal) {
      const out = new Map(), ids = [...new Set(adIds.filter(id => /^\d+$/.test(id)))];
      for (let i = 0; i < ids.length; i += 50) {
        const body = await get(url('', { ids: ids.slice(i, i + 50).join(','), fields: 'effective_status' }), token, signal);
        Object.entries(body || {}).forEach(([id, ad]) => { if (ad && ad.effective_status) out.set(id, String(ad.effective_status).toUpperCase()); });
      }
      return out;
    }

    /* Ad-level insights, one row per ad per day, in the ad account's timezone
       — the same grain as an Ads Manager export with breakdown Time → Day.
       Each window is checked against the account's own daily spend, so spend
       the ad rows miss (an ad status the filter did not cover, a filter Meta
       refused) is reported instead of silently lowering cost. */
    async function fetchDailyInsights(token, accountId, since, until, opts) {
      opts = opts || {};
      token = requireToken(token);
      const account = normalizeAccountId(accountId);
      const chunks = splitRange(since, until, opts.chunkDays);
      const rows = [], totals = new Map();
      let filtered = true, extras = opts.creative !== false;
      for (let i = 0; i < chunks.length; i++) {
        if (opts.onProgress) opts.onProgress({ step: i, total: chunks.length, range: chunks[i] });
        const range = { since: chunks[i].since, until: chunks[i].until };
        let part;
        for (;;) {
          const fields = extras ? INSIGHT_FIELDS.concat(CREATIVE_FIELDS) : INSIGHT_FIELDS;
          const params = { level: 'ad', time_increment: '1', fields: fields.join(','), time_range: range, limit: String(PAGE_LIMIT) };
          try {
            part = await all(url(account + '/insights', filtered ? Object.assign({ filtering: [{ field: 'ad.effective_status', operator: 'IN', value: ALL_STATUSES }] }, params) : params), token, opts.signal);
            break;
          } catch (err) {
            // An invalid-parameter answer to the extra metrics or the status
            // filter must not block the pull; the daily totals below then
            // show what went missing.
            if (!(err instanceof MetaApiError && err.code === 100 && (extras || filtered))) throw err;
            if (extras) extras = false; else filtered = false;
          }
        }
        rows.push(...part);
        const daily = await all(url(account + '/insights', { time_increment: '1', fields: 'spend', time_range: range, limit: String(PAGE_LIMIT) }), token, opts.signal);
        daily.forEach(d => { if (isDate(d.date_start)) totals.set(d.date_start, (totals.get(d.date_start) || 0) + (Number(d.spend) || 0)); });
      }
      if (opts.onProgress) opts.onProgress({ step: chunks.length, total: chunks.length });
      const byDay = new Map();
      rows.forEach(r => byDay.set(r.date_start, (byDay.get(r.date_start) || 0) + (Number(r.spend) || 0)));
      // Meta rounds spend per row; allow one rupiah per ad row before calling it a gap.
      const rowCount = new Map();
      rows.forEach(r => rowCount.set(r.date_start, (rowCount.get(r.date_start) || 0) + 1));
      const gaps = [...totals].map(([date, total]) => ({ date, total, ads: byDay.get(date) || 0 }))
        .filter(g => g.total - g.ads > Math.max(1, rowCount.get(g.date) || 0))
        .map(g => Object.assign(g, { missing: g.total - g.ads }))
        .sort((a, b) => a.date.localeCompare(b.date));
      let delivery = new Map();
      if (opts.delivery !== false && rows.length) {
        // Delivery status is a nice-to-have (it drives the "active" label);
        // failing to read it must not discard the spend that was fetched.
        try { delivery = await fetchDelivery(rows.map(r => String(r.ad_id || '')), token, opts.signal); }
        catch (err) { if (err && err.name === 'AbortError') throw err; }
      }
      return { account, since, until, rows, delivery, gaps, filtered, creative: extras };
    }

    /* Per ad, day, platform and position. Same status filter and fallback as
       the daily pull. Only for the cloud history (meta-capture.js). */
    async function fetchPlacements(token, accountId, since, until, opts) {
      opts = opts || {};
      token = requireToken(token);
      const account = normalizeAccountId(accountId), rows = [];
      let filtered = true;
      for (const chunk of splitRange(since, until, opts.chunkDays)) {
        const params = { level: 'ad', time_increment: '1', breakdowns: 'publisher_platform,platform_position',
          fields: PLACEMENT_FIELDS.join(','), time_range: { since: chunk.since, until: chunk.until }, limit: String(PAGE_LIMIT) };
        try {
          rows.push(...await all(url(account + '/insights', filtered ? Object.assign({ filtering: [{ field: 'ad.effective_status', operator: 'IN', value: ALL_STATUSES }] }, params) : params), token, opts.signal));
        } catch (err) {
          if (!(err instanceof MetaApiError && err.code === 100 && filtered)) throw err;
          filtered = false;
          rows.push(...await all(url(account + '/insights', params), token, opts.signal));
        }
      }
      return rows;
    }

    /* Current campaign / ad set / ad settings for the ads that delivered.
       Ads first (they name their ad set and campaign), then those parents.
       The creative (for the link) is optional: some tokens may not read it. */
    async function fetchStructure(token, adIds, opts) {
      opts = opts || {};
      token = requireToken(token);
      async function byIds(list, fields) {
        const out = [], ids = [...new Set(list.map(String).filter(id => /^\d+$/.test(id)))];
        for (let i = 0; i < ids.length; i += 50) {
          const body = await get(url('', { ids: ids.slice(i, i + 50).join(','), fields }), token, opts.signal);
          Object.values(body || {}).forEach(o => { if (o && o.id) out.push(o); });
        }
        return out;
      }
      let ads, creative = true;
      try { ads = await byIds(adIds, STRUCTURE_FIELDS.ad + ',' + STRUCTURE_FIELDS.creative); }
      catch (err) {
        if (!(err instanceof MetaApiError) || err.kind === 'network') throw err;
        creative = false;
        ads = await byIds(adIds, STRUCTURE_FIELDS.ad);
      }
      const adsets = await byIds(ads.map(a => a.adset_id), STRUCTURE_FIELDS.adset);
      const campaigns = await byIds(ads.map(a => a.campaign_id).concat(adsets.map(a => a.campaign_id)), STRUCTURE_FIELDS.campaign);
      return { ads, adsets, campaigns, creative };
    }

    /* Meta's own change log for the ad account (Ads Manager → history):
       status, budget, bid, targeting and creative edits, with time and actor.
       Times are unix seconds; one day of margin on each side covers the
       account's timezone, and stored entries are deduplicated anyway. */
    async function fetchActivities(token, accountId, since, until, opts) {
      opts = opts || {};
      token = requireToken(token);
      const account = normalizeAccountId(accountId);
      const from = Math.floor(Date.parse(shift(since, -1) + 'T00:00:00Z') / 1000);
      const to = Math.min(Math.floor(Date.parse(shift(until, 2) + 'T00:00:00Z') / 1000), Math.floor((opts.now || Date.now()) / 1000));
      return all(url(account + '/activities', { since: String(from), until: String(to), fields: ACTIVITY_FIELDS.join(','), limit: String(PAGE_LIMIT) }), token, opts.signal);
    }

    return { version, listAdAccounts, fetchDailyInsights, fetchPlacements, fetchStructure, fetchActivities };
  }

  const action = (row, type) => {
    const hit = (Array.isArray(row.actions) ? row.actions : []).find(a => a && a.action_type === type);
    return hit ? hit.value : '';
  };
  // UNKNOWN ("not yet available") becomes empty, not the export's "-": the
  // CSV formula guard would turn "-" into "'-", which engine.js would count
  // as a real ranking.
  const ranking = v => RANKING[String(v || '').toUpperCase()] || '';
  // effective_status → the "Ad delivery" words an Ads Manager export uses
  // (active / inactive / rejected / ...); engine.js treats only "active" as live.
  const DELIVERY = { ACTIVE: 'active', DISAPPROVED: 'rejected', PENDING_REVIEW: 'in_review', IN_PROCESS: 'in_review', WITH_ISSUES: 'with_issues', PENDING_BILLING_INFO: 'not_delivering' };
  const deliveryLabel = status => status ? (DELIVERY[status] || 'inactive') : '';

  /* Insights rows → CSV text with Ads Manager export headers. Non-IDR accounts
     keep their currency column so the import pipeline refuses them visibly
     instead of mixing currencies. */
  function toCsv(result, currencyHint) {
    const rows = (result && result.rows) || [];
    const currency = String((rows[0] && rows[0].account_currency) || currencyHint || '').toUpperCase();
    const spendHeader = currency === 'IDR' ? 'Amount spent (IDR)' : 'Amount spent';
    // Current status on every row, as in an Ads Manager export, so a narrower
    // dashboard date range still knows whether an ad is running.
    const delivery = (result && result.delivery) || new Map();
    // A placeholder row with no ad ID and no delivery carries nothing the
    // dashboard can use, and an empty name would make the importer reject the
    // whole pull. Days an ad did not deliver are simply absent and count as 0.
    const data = rows.filter(r => r.ad_id || Number(r.spend) > 0 || Number(r.impressions) > 0).map(r => ({
      'Reporting starts': r.date_start, 'Reporting ends': r.date_stop,
      'Ad ID': r.ad_id || '', 'Ad name': r.ad_name || '', 'Ad set name': r.adset_name || '', 'Campaign name': r.campaign_name || '',
      'Account currency': r.account_currency || currency,
      [spendHeader]: r.spend == null || r.spend === '' ? '0' : r.spend,
      'Impressions': r.impressions || '0', 'Reach': r.reach || '', 'Frequency': r.frequency || '',
      // The export's "Link clicks" is actions:link_click (it equals Results
      // when the result indicator is actions:link_click in a real export);
      // inline_link_clicks is only a fallback when the action is absent.
      'Link clicks': action(r, 'link_click') || r.inline_link_clicks || '0', 'Clicks (all)': r.clicks || '0',
      'CTR (link click-through rate)': r.inline_link_click_ctr || '',
      'CPM (cost per 1,000 impressions) (IDR)': currency === 'IDR' ? (r.cpm || '') : '',
      'Landing page views': action(r, 'landing_page_view'),
      'Ad delivery': deliveryLabel(delivery.get(String(r.ad_id || ''))),
      'Quality ranking': ranking(r.quality_ranking), 'Engagement rate ranking': ranking(r.engagement_rate_ranking),
      'Conversion rate ranking': ranking(r.conversion_rate_ranking),
    }));
    const fields = ['Reporting starts', 'Reporting ends', 'Ad ID', 'Ad name', 'Ad set name', 'Campaign name', 'Account currency', spendHeader,
      'Impressions', 'Reach', 'Frequency', 'Link clicks', 'Clicks (all)', 'CTR (link click-through rate)',
      'CPM (cost per 1,000 impressions) (IDR)', 'Landing page views', 'Ad delivery', 'Quality ranking', 'Engagement rate ranking', 'Conversion rate ranking'];
    return Papa.unparse({ fields, data }, { escapeFormulae: true, newline: '\r\n' });
  }

  function fileName(result) {
    return `meta-api_${result.account}_${result.since}_${result.until}.csv`;
  }

  /* Yesterday in the ad account's timezone: insights dates follow the
     account, so "kemarin" in the browser can still be the account's running
     day. Falls back to the browser date when the zone is unknown. */
  function accountYesterday(timezone, now) {
    now = now || new Date();
    let day;
    try { day = new Intl.DateTimeFormat('en-CA', { timeZone: timezone || undefined, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now); }
    catch (err) { day = null; }
    if (!isDate(day)) day = new Date(now.getTime() - now.getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
    return shift(day, -1);
  }

  return { VERSION, CREATIVE_FIELDS, CHUNK_DAYS, MAX_DAYS, ALL_STATUSES, VOLATILE_COLUMNS, MetaApiError, accountYesterday, create, splitRange, normalizeAccountId, describeError, toCsv, fileName, shift, isDate };
});
