/* ── Shared account settings ─────────────────────────────────────────────────
   Daily history already lives in the shared database (cloud-store.js). What
   did not: the choices that make an upload read correctly, all kept in one
   browser's localStorage:

     tag_map      manual ad -> tag pairings from Kelola Tag
     ad_id_map    Ad ID -> tag learned from exact names
     opts         analysis settings (Setelan)
     ads_account  the optional ads account label
     meta         chosen Meta ad account (never the token)

   While signed in, each is kept in dashboard.account_settings per Shopee
   account. localStorage stays the working copy, so app.js reads exactly what
   it read before; this file keeps it equal to the database.

   Sync is three-way per entry. The browser remembers the value it last agreed
   on with the database ("base"); what changed locally since then is sent as a
   patch (entries set, entries removed) and the database answers with the
   merged whole, which becomes both the working copy and the new base. Two
   people pairing different ads never overwrite each other; the same entry
   changed twice keeps the later write. A browser that never synced an
   account only adds what the team does not have yet: it never overrides. */
'use strict';
const CloudSettings = (() => {
  const KEYS = ['tag_map', 'ad_id_map', 'opts', 'ads_account', 'meta'];
  const flat = (value, accept) => {
    const out = {};
    if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
    for (const [k, v] of Object.entries(value)) if (k && accept(k, v)) out[k] = v;
    return out;
  };
  const isText = v => typeof v === 'string' && v !== '';
  const isScalar = v => typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v));
  const parse = raw => { try { return raw ? JSON.parse(raw) : null; } catch (_) { return null; } };

  // Where each setting lives in localStorage for one dashboard account, and
  // how to read/write it there. Readers drop what the database would refuse.
  const ADAPTERS = {
    tag_map: { item: a => 'adash_map_v3_' + a, read: raw => flat(parse(raw), (k, v) => isText(v)) },
    ad_id_map: { item: a => 'adash_admap_v1_' + a, read: raw => flat(parse(raw), (k, v) => /^\d{1,30}$/.test(k) && isText(v)) },
    opts: { item: a => 'adash_opts_v3_' + a, read: raw => flat(parse(raw), (k, v) => isScalar(v)) },
    ads_account: {
      item: a => 'adash_adsacct_' + a,
      read: raw => (raw && raw.trim() ? { name: raw } : {}),
      write: (storage, item, value) => { value.name ? storage.setItem(item, value.name) : storage.removeItem(item); },
    },
    meta: {
      item: a => 'adash_meta_v1_' + a,
      // The token never leaves the browser; it is kept aside on write.
      read: raw => flat(parse(raw), (k, v) => k !== 'token' && isScalar(v)),
      write: (storage, item, value) => {
        const old = parse(storage.getItem(item)) || {};
        const next = { ...value };
        if (typeof old.token === 'string' && old.token) next.token = old.token;
        Object.keys(next).length ? storage.setItem(item, JSON.stringify(next)) : storage.removeItem(item);
      },
    },
  };
  const write = (storage, key, item, value) => {
    const adapter = ADAPTERS[key];
    if (adapter.write) return adapter.write(storage, item, value);
    Object.keys(value).length ? storage.setItem(item, JSON.stringify(value)) : storage.removeItem(item);
  };
  // A database value as the reader would see it once written to localStorage.
  const normalize = (key, value) => ADAPTERS[key].read(key === 'ads_account'
    ? (value && typeof value.name === 'string' ? value.name : '') : JSON.stringify(value || {}));
  const same = (a, b) => {
    const ka = Object.keys(a), kb = Object.keys(b);
    return ka.length === kb.length && ka.every(k => Object.prototype.hasOwnProperty.call(b, k) && a[k] === b[k]);
  };

  class Settings {
    constructor({ client, storage }) {
      this.client = client; this.storage = storage;
      this.chain = Promise.resolve();
      this.state = { state: 'idle' };
    }
    baseItem(name, key) { return 'adash_settings_base_v1|' + this.client.url + '|' + name + '|' + key; }
    get enabled() { return !!(this.client && this.client.configured && this.client.signedIn && this.storage); }

    // Every Shopee account in the shared database, by name.
    async accounts() {
      if (!this.enabled) return [];
      return ((await this.client.rpc('daily_list_accounts')) || []).map(a => a.name);
    }

    // Serialized: a local edit made during a sync is picked up by the next one.
    sync(name) {
      const next = this.chain.catch(() => {}).then(() => this.run(name));
      this.chain = next;
      return next;
    }

    async run(name) {
      if (!this.enabled || !name) return { changed: [], errors: [] };
      const local = {}, base = {};
      for (const key of KEYS) {
        local[key] = ADAPTERS[key].read(this.storage.getItem(ADAPTERS[key].item(name)));
        base[key] = parse(this.storage.getItem(this.baseItem(name, key)));
      }
      let remoteAccount = ((await this.client.rpc('daily_list_accounts')) || []).find(a => a.name === name);
      if (!remoteAccount) {
        // Nothing to share yet: do not create empty team accounts.
        if (!KEYS.some(key => Object.keys(local[key]).length)) return { changed: [], errors: [] };
        remoteAccount = await this.client.rpc('daily_ensure_account', { p_name: name });
      }
      const remote = await this.client.rpc('daily_get_settings', { p_account_id: remoteAccount.id }) || {};
      const changed = [], errors = [];
      for (const key of KEYS) {
        const mine = local[key], theirs = (remote[key] && remote[key].value) || {}, was = base[key];
        const set = {}, remove = [];
        if (was && typeof was === 'object') {
          for (const [k, v] of Object.entries(mine)) if (was[k] !== v && theirs[k] !== v) set[k] = v;
          for (const k of Object.keys(was)) if (!(k in mine) && k in theirs) remove.push(k);
        } else {
          for (const [k, v] of Object.entries(mine)) if (!(k in theirs)) set[k] = v;
        }
        let value = theirs;
        if (Object.keys(set).length || remove.length) {
          try {
            value = await this.client.rpc('daily_put_setting', { p_account_id: remoteAccount.id, p_key: key, p_set: set, p_remove: remove });
          } catch (error) {
            if (error.code === 'PT403') throw error;
            // One refused setting does not stop the others; its base stays, so it is retried.
            errors.push({ key, message: error.message });
            continue;
          }
        }
        value = normalize(key, value);
        if (!same(value, mine)) { write(this.storage, key, ADAPTERS[key].item(name), value); changed.push(key); }
        this.storage.setItem(this.baseItem(name, key), JSON.stringify(value));
      }
      return { changed, errors };
    }
  }

  /* ── Browser glue ───────────────────────────────────────────────────────── */
  function browser() {
    let SETTINGS = null, TIMER = null, LAST = 0, STATUS = { state: 'idle' };
    const active = () => (window.active && window.active()) || '';
    const panel = () => window.CloudPanel && window.CloudPanel.render();
    function instance() {
      const store = window.__cloudStore;
      if (!store) return null;
      if (!SETTINGS || SETTINGS.client !== store.client) SETTINGS = new Settings({ client: store.client, storage: localStorage });
      return SETTINGS;
    }
    // Repaint what depends on the settings that just arrived.
    function apply(changed) {
      if (!changed.length) return;
      if (changed.includes('opts') && window.loadOpts) window.loadOpts();
      if (['opts', 'tag_map', 'ad_id_map'].some(k => changed.includes(k)) && window.recalc) {
        try { window.recalc(); } catch (_) { /* no data loaded yet */ }
      }
      if (changed.includes('ads_account') && window.DailyLayer) window.DailyLayer.refresh();
    }
    async function mergeAccounts(settings) {
      const names = await settings.accounts();
      if (!names.length || !window.accounts) return;
      // The current list (or the implicit "default") stays first, so the
      // selected account does not change under the user.
      const mine = window.accounts();
      const next = [...new Set([...mine, ...names])];
      if (next.length !== mine.length) {
        localStorage.setItem('adash_accounts_v3', JSON.stringify(next));
        if (window.renderAccounts) window.renderAccounts();
      }
    }
    async function syncNow({ accounts = false } = {}) {
      const settings = instance(), name = active();
      if (!settings || !settings.enabled || !name) { STATUS = { state: 'idle' }; return panel(); }
      LAST = Date.now();
      STATUS = { ...STATUS, state: 'syncing' }; panel();
      try {
        if (accounts) await mergeAccounts(settings);
        const result = await settings.sync(name);
        if (name !== active()) return;
        apply(result.changed);
        STATUS = result.errors.length
          ? { state: 'error', message: result.errors.map(e => e.key + ': ' + e.message).join('; ') }
          : { state: 'synced', at: new Date() };
      } catch (error) {
        STATUS = error.code === 'PT403' ? { state: 'idle' } : { state: 'error', message: error.message };
      }
      panel();
    }
    // A local edit: send it shortly, batched with the edits right after it.
    function changed() {
      clearTimeout(TIMER);
      TIMER = setTimeout(() => syncNow(), 800);
    }
    window.addEventListener('focus', () => { if (Date.now() - LAST > 60000) syncNow(); });
    return { changed, syncNow, status: () => STATUS };
  }

  const api = { Settings, ADAPTERS, KEYS };
  if (typeof window !== 'undefined' && typeof document !== 'undefined') Object.assign(api, browser());
  return api;
})();
if (typeof window !== 'undefined') window.CloudSettings = CloudSettings;
if (typeof module !== 'undefined' && module.exports) module.exports = CloudSettings;
