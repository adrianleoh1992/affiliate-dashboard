/* ── Daily layer ────────────────────────────────────────────────────────────
   Loads AFTER app.js and wraps it. The dashboard keeps every metric, tab, and
   chart it already has; this file only adds what the daily edition needs:

     - account context (Shopee + ads), because the CSVs carry no account identity
     - dedup + an approval step before anything is written
     - two extra tabs: stored daily history and the upload log

   Nothing in app.js, engine.js, or styles.css is modified. The dashboard's own
   finish() and reset() are wrapped, not replaced, so any future change there
   flows through here automatically instead of needing a second implementation.
*/
'use strict';
(() => {
  const A = window.DailyAgg;
  const $ = id => document.getElementById(id);
  let STORE = null, ACCT = null, PLAN = null;
  let ACCOUNT_REV = 0, PLAN_REV = 0, STORED_REV = 0, SAVING = false;
  let BACKUP_REV = 0, BACKUP = null, RESTORING = false;
  /* Auto-save: a new upload arms one automatic save of its plan. One try per
     upload, so a refused save (offline, conflict) waits for the user instead
     of retrying in a loop. Off switch per browser, default on. */
  let AUTO_ARMED = false;
  const AUTO_KEY = 'adash_autosave_v1';
  const autoOn = () => { try { return localStorage.getItem(AUTO_KEY) !== '0'; } catch (e) { return true; } };
  const AUTO_PUSHED = new Set();
  const DCHARTS = {};

  /* app.js declares these as top-level `function`, which does land on window.
     Its state (`FILES`, `RESULT`) is declared with `let`, which does NOT, so a
     window lookup would be permanently undefined. The wrapped finish() below
     captures what this layer needs at the moment app.js has it. */
  const rp = window.rp, nf = n => Math.round(n || 0).toLocaleString('id-ID');
  const rx = window.rx, esc = window.Engine.escapeHtml;
  const toast = window.toast;
  const run = fn => Promise.resolve().then(fn).catch(e => toast('Penyimpanan: ' + e.message));
  let FILES_SNAP = [];

  /* ── Accounts ───────────────────────────────────────────────────────────── */
  /* The main dashboard already owns one account selector in the header, and a
     second one here would be two doors to the same thing. So this follows that
     selector instead of owning its own: the chosen name becomes the IndexedDB
     account. The ads account stays a per-account label — the user runs one ads
     account per Shopee account today, but the schema keeps it separate so a
     second one later needs no migration. */
  function adsKey(name) { return 'adash_adsacct_' + name; }
  function shopeeName() { return (window.active && window.active()) || 'default'; }

  async function refreshAccounts() {
    if (!STORE) return;
    const revision = ++ACCOUNT_REV, name = shopeeName();
    const account = await STORE.ensureAccount('shopee', name);
    if (revision !== ACCOUNT_REV || name !== shopeeName()) return;
    const changed = !ACCT || ACCT.id !== account.id;
    // Preserve the account reference when only the optional ads label changes;
    // pending previews and ingestion plans are bound to this identity.
    if (changed) ACCT = account;
    if (changed) {
      PLAN = null; ++PLAN_REV; ++STORED_REV;
      cancelBackup();
      $('dsStart').value = ''; $('dsEnd').value = '';
      Object.values(DCHARTS).forEach(chart => chart.destroy());
      Object.keys(DCHARTS).forEach(key => delete DCHARTS[key]);
    }
    let adsName = '';
    try { adsName = localStorage.getItem(adsKey(name)) || ''; } catch (e) {}
    const f = $('adsAcctName'); if (f) f.value = adsName;
    const b = $('adsAcctNote');
    if (b) b.textContent = adsName ? `Spend dicap "${adsName}"` : 'Belum diberi nama — opsional';
    await refreshCoverage();
  }

  async function refreshCoverage() {
    if (!ACCT) { $('covStrip').innerHTML = '<span class="chip empty">Belum ada akun dipilih</span>'; return; }
    const account = ACCT;
    const c = await STORE.coverage(account.id);
    if (ACCT !== account || account.name !== shopeeName()) return;
    const label = { affiliate: 'Affiliate', ads: 'Iklan', clicks: 'Klik' };
    $('covStrip').innerHTML = Object.keys(label).map(k => {
      const v = c[k];
      return v.rows
        ? `<span class="chip"><b>${label[k]}</b> · ${v.days} hari · ${v.start} — ${v.end}</span>`
        : `<span class="chip empty">${label[k]}: belum ada data</span>`;
    }).join('');
  }

  /* ── Ingest plan: computed after the dashboard has parsed the files ─────── */
  async function buildPlan() {
    const revision = ++PLAN_REV, account = ACCT, files = FILES_SNAP.slice();
    PLAN = null;
    $('ingestPlan').classList.add('hidden');
    if (!STORE || !account || account.name !== shopeeName() || !files.length) return;
    const plan = { acct: account, items: [], total: { added: 0, updated: 0, dup: 0 } };
    // The same steps saveDaily takes (DailyAgg.prepare/checkDays/changes), run
    // against saved history plus the earlier files of this batch.
    const cache = new Map(), batchFiles = new Map();
    for (const f of files) {
      if (!['affiliate', 'ads', 'clicks'].includes(f.type)) continue;
      const rows = f.rowsData || [];
      if (!rows.length) continue;
      if (!cache.has(f.type)) {
        const [known, saved] = await Promise.all([STORE.knownRowHashes(account.id, f.type), STORE.range(account.id, f.type)]);
        cache.set(f.type, { known, stored: new Map(saved.map(r => [A.recordKey(f.type, r), r])) });
      }
      const { known, stored } = cache.get(f.type);
      const fileHash = A.hashRows(rows), batchKey = f.type + '|' + fileHash;
      const seen = batchFiles.get(batchKey) || await STORE.seenFile(account.id, fileHash, f.type);
      const prep = A.prepare(f.type, rows, known);
      const days = new Map();
      for (const date of new Set(prep.records.map(r => r.date))) days.set(date, [...stored.values()].filter(r => r.date === date));
      let error = '', diff = { write: [], duplicates: 0 };
      try { A.checkDays(f.type, prep.records, days); diff = A.changes(f.type, prep.records, stored); }
      catch (e) { error = e.message; }
      const added = diff.write.filter(r => !stored.has(A.recordKey(f.type, r))).length;
      const updated = diff.write.length - added;
      const dates = new Set([...stored.values()].map(r => r.date));
      plan.items.push({
        file: f.name, kind: f.type, fileHash, seenBefore: seen, error,
        sourceRows: rows.length, duplicates: prep.duplicates + diff.duplicates, invalid: prep.invalid,
        overlapsDate: prep.records.some(record => dates.has(record.date)),
        adds: f.type === 'clicks' || (f.type === 'ads' && prep.records.some(r => !r.ad_id)),
        rawRows: rows, records: prep.records, added: error ? 0 : added, updated: error ? 0 : updated,
        period: prep.period, days: new Set(prep.records.map(r => r.date)).size,
      });
      if (!seen && !error) {
        for (const r of diff.write) {
          const key = A.recordKey(f.type, r), found = stored.get(key);
          try { stored.set(key, found ? { ...A.mergeDaily(f.type, found, r), merge_version: A.mergeVersion(f.type, r) } : { ...r, merge_version: A.mergeVersion(f.type, r) }); }
          catch (_) { /* reported by saveDaily */ }
        }
        prep.hashes.forEach(h => known.add(h.hash));
        batchFiles.set(batchKey, { uploaded_at: new Date().toISOString() });
        plan.total.added += added;
        plan.total.updated += updated;
        plan.total.dup += prep.duplicates + diff.duplicates;
      }
    }
    if (revision !== PLAN_REV || ACCT !== account || account.name !== shopeeName()) return;
    PLAN = plan;
    renderPlan();
  }

  function renderPlan() {
    if (!PLAN || !PLAN.items.length) { $('ingestPlan').classList.add('hidden'); return; }
    $('planAcct').textContent = PLAN.acct.name;
    const writable = PLAN.items.some(it => !it.seenBefore && !it.error && (it.added || it.updated));
    const allSeen = PLAN.items.length && PLAN.items.every(it => it.seenBefore);

    if (allSeen) {
      // A no-op plan repeated three times is noise. Collapse it to one line.
      const when = new Date(PLAN.items[0].seenBefore.uploaded_at)
        .toLocaleDateString('id-ID', { day: '2-digit', month: '2-digit', year: 'numeric' });
      $('planRows').innerHTML = `<div class="plan-row single"><div class="plan-nums">
        <span class="plan-pill seen">Semua file sudah diunggah ${when} — tidak ada perubahan</span></div></div>`;
    } else {
      const label = { affiliate: 'Affiliate', ads: 'Iklan', clicks: 'Klik' };
      $('planRows').innerHTML = PLAN.items.map(it => {
        const pills = it.seenBefore
          ? `<span class="plan-pill seen">sudah diunggah ${new Date(it.seenBefore.uploaded_at)
              .toLocaleDateString('id-ID', { day: '2-digit', month: '2-digit', year: 'numeric' })} — dilewati</span>`
          : it.error ? `<span class="plan-pill dup">tidak disimpan: ${esc(it.error)}</span>`
          : [
              it.added ? `<span class="plan-pill new">${nf(it.added)} baru</span>` : '',
              it.updated ? `<span class="plan-pill upd">${nf(it.updated)} diperbarui</span>` : '',
              it.duplicates ? `<span class="plan-pill dup">${nf(it.duplicates)} baris duplikat dilewati</span>` : '',
              it.invalid ? `<span class="plan-pill dup">${nf(it.invalid)} tanggal tidak valid dilewati</span>` : '',
              (!it.added && !it.updated) ? '<span class="plan-pill dup">tidak ada perubahan</span>' : '',
            ].join('');
        const per = it.period
          ? `<span class="plan-period">${it.days} hari · ${it.period.start} — ${it.period.end}</span>` : '';
        return `<div class="plan-row"><div class="plan-kind">${label[it.kind] || it.kind}</div>
          <div class="plan-nums">${pills}${per}</div></div>`;
      }).join('');
    }
    const overlapping = PLAN.items.filter(it => !it.seenBefore && !it.error && it.overlapsDate);
    if (overlapping.some(it => it.kind === 'ads' && it.adds)) {
      $('planRows').insertAdjacentHTML('afterbegin', '<p class="hint"><b>Periode bertumpuk:</b> ekspor iklan tanpa kolom Ad ID hanya dikenali duplikat bila isi barisnya sama. Jika Meta merevisi angkanya, hapus tanggal terkait dari Riwayat Harian lalu unggah ulang laporan lengkap tanggal tersebut, atau pakai tarikan dari Ads Manager (dengan Ad ID) yang mengganti angka lama.</p>');
    }
    if (overlapping.some(it => it.kind === 'affiliate' || (it.kind === 'ads' && !it.adds))) {
      $('planRows').insertAdjacentHTML('afterbegin', '<p class="hint"><b>Periode bertumpuk:</b> pesanan dan iklan ber-Ad ID di file ini menggantikan angka tersimpannya (misalnya Tertunda menjadi Selesai), tidak dijumlahkan dua kali. Pesanan dan iklan lain pada tanggal itu tetap.</p>');
    }

    $('ingestPlan').querySelector('.ingest-head').classList.toggle('hidden', allSeen);
    const btn = $('btnSaveAll');
    // Stays clickable either way: a disabled button cannot dismiss the panel,
    // and "nothing to save" is a status, not an action.
    btn.disabled = SAVING;
    btn.dataset.mode = writable ? 'save' : 'close';
    btn.textContent = writable
      ? `Simpan ${nf(PLAN.total.added)} baru · ${nf(PLAN.total.updated)} perbarui`
      : 'Tutup';
    btn.classList.toggle('primary', writable);
    btn.classList.toggle('ghost', !writable);
    $('btnSkipSave').classList.toggle('hidden', !writable);
    $('ingestPlan').classList.remove('hidden');
    $('savedNote').classList.add('hidden');
    if (AUTO_ARMED && writable && autoOn() && !SAVING && !RESTORING) {
      AUTO_ARMED = false;
      setTimeout(() => { if (PLAN && !SAVING) btn.click(); }, 0);
    }
  }

  /* ── Stored history ─────────────────────────────────────────────────────── */
  function cv(v) { return getComputedStyle(document.documentElement).getPropertyValue(v).trim(); }
  function mk(id, cfg) {
    const el = $(id); if (!el || typeof Chart === 'undefined') return;
    if (!el.offsetParent && !(el.offsetWidth && el.offsetHeight)) return;
    if (DCHARTS[id]) DCHARTS[id].destroy();
    DCHARTS[id] = window.ChartTheme.create(Chart, el, cfg);
  }

  async function renderStored() {
    const revision = ++STORED_REV, account = ACCT;
    if (!STORE || !account || account.name !== shopeeName()) return;
    const start = $('dsStart').value || null, end = $('dsEnd').value || null;
    if (start && end && start > end) { toast('Tanggal mulai harus sebelum tanggal akhir'); return; }
    const [aff, ads, clk] = await Promise.all(['affiliate', 'ads', 'clicks'].map(kind => STORE.range(account.id, kind, start, end)));
    if (revision !== STORED_REV || ACCT !== account || account.name !== shopeeName()) return;
    if (!aff.length && !ads.length && !clk.length) {
      Object.values(DCHARTS).forEach(chart => chart.destroy());
      Object.keys(DCHARTS).forEach(key => delete DCHARTS[key]);
      $('storedNote').textContent = start || end ? 'Tidak ada data pada rentang ini' : 'Belum ada data tersimpan';
      $('storedStrip').innerHTML = '';
      renderStoredAttr([]);
      renderProducts(account, start, end, []);
      $('tblStored').querySelector('thead').innerHTML = '';
      $('tblStored').querySelector('tbody').innerHTML =
        '<tr><td style="text-align:center;color:var(--text-mute);padding:26px">Unggah CSV lalu tekan Simpan ke Riwayat.</td></tr>';
      return;
    }

    const byDay = new Map();
    const touch = d => {
      if (!byDay.has(d)) byDay.set(d, { date: d, comm: 0, pending: 0, orders: 0, gmv: 0,
        spend: 0, clicks: 0, impr: 0, shopeeClicks: 0, orderKeys: new Set() });
      return byDay.get(d);
    };
    aff.forEach(r => { const b = touch(r.date); b.comm += r.comm || 0; b.pending += r.comm_pending || 0;
      // One order can sit under two tags; count it once per day.
      if (r.order_parts) Object.entries(r.order_parts).forEach(([key, part]) => { if (A.ORDER_KEY.test(key) && part[7] > part[6]) b.orderKeys.add(key); });
      else if (Array.isArray(r.order_keys)) r.order_keys.forEach(key => b.orderKeys.add(key));
      else b.orders += r.orders || 0;
      b.gmv += r.gmv || 0; });
    ads.forEach(r => { const b = touch(r.date); b.spend += r.spend || 0; b.clicks += r.clicks || 0;
      b.impr += r.impressions || 0; });
    clk.forEach(r => { const b = touch(r.date); b.shopeeClicks += r.clicks || 0; });

    const days = [...byDay.values()].sort((a, b) => a.date.localeCompare(b.date));
    // Same two adjustments engine.js makes, or the tabs disagree: Meta reports
    // spend without VAT, and pending commission is discounted.
    const options = window.Engine.normalizeOptions(window.opts ? window.opts() : {});
    const ppn = 1 + options.ppn / 100;
    const pf = options.pendingFactor;
    days.forEach(d => {
      d.orders += d.orderKeys.size;
      d.spendPpn = d.spend * ppn;
      d.commEff = (d.comm - d.pending) + d.pending * pf;
      d.net = d.commEff - d.spendPpn;
      d.roas = d.spendPpn > 0 ? d.commEff / d.spendPpn : 0;
      d.cpc = d.clicks > 0 ? d.spendPpn / d.clicks : 0;
      d.leak = d.clicks > 0 ? d.shopeeClicks / d.clicks * 100 : null;
    });

    const sum = f => days.reduce((s, d) => s + (d[f] || 0), 0);
    const totComm = sum('commEff'), totSpend = sum('spendPpn'), totReported = sum('comm');
    $('storedNote').textContent = `${days.length} hari · ${days[0].date} — ${days[days.length - 1].date}`;
    // Empty range inputs mean all history, including later uploads.

    const paidDays = days.filter(d => d.spendPpn > 0);
    $('storedStrip').innerHTML = [
      ['Hari Tersimpan', nf(days.length)],
      // The headline is effective, as on the main screen; the total sits beside it.
      ['Komisi Efektif', rp(totComm)],
      ['Komisi Total', rp(totReported)],
      [options.ppn ? 'Biaya + PPN ' + options.ppn + '%' : 'Biaya (PPN 0%)', rp(totSpend)],
      ['Laba Efektif', rp(totComm - totSpend)],
      ['ROAS Efektif', rx(totSpend > 0 ? totComm / totSpend : 0)],
      ['Hari ROAS < 1', nf(paidDays.filter(d => d.roas < 1).length) + ' / ' + nf(paidDays.length)],
    ].map(x => `<div class="s"><div class="l">${x[0]}</div><div class="v">${x[1]}</div></div>`).join('');

    const lbl = days.map(d => d.date.slice(5));
    const CT = window.ChartTheme, mute = cv('--text-mute');
    const thScale = window.Engine.normalizeOptions(window.opts ? window.opts() : {}).thScale;
    mk('chStored', { type: 'line', data: { labels: lbl, datasets: [
      { label: 'Komisi Efektif', data: days.map(d => d.commEff), borderColor: cv('--ok'), backgroundColor: cv('--ok'),
        fill: { target: 1, above: cv('--ok') + '2e', below: cv('--bad') + '2e' }, fmt: 'money' },
      { label: 'Biaya + PPN', data: days.map(d => d.spendPpn), borderColor: cv('--accent'),
        backgroundColor: cv('--accent'), fill: false, fmt: 'money' },
    ]}, options: { scales: { y: CT.axis('money', { beginAtZero: true }) } } });
    mk('chStoredRoas', { type: 'bar', data: { labels: lbl, datasets: [
      { label: 'ROAS', data: days.map(d => d.roas), fmt: 'ratio', order: 1,
        backgroundColor: days.map(d => d.roas >= thScale ? cv('--ok') : d.roas >= 1 ? cv('--warn') : cv('--bad')) },
      CT.reference('Impas 1x', 1, days.length, mute),
      CT.reference('Target scale ' + CT.ratio(thScale), thScale, days.length, cv('--ok')),
    ]}, options: { scales: { y: CT.axis('ratio', { beginAtZero: true }) } } });
    mk('chStoredClk', { type: 'line', data: { labels: lbl, datasets: [
      { label: 'Klik Meta', data: days.map(d => d.clicks), borderColor: cv('--info'), backgroundColor: cv('--info'), fmt: 'count' },
      { label: 'Klik Shopee', data: days.map(d => d.shopeeClicks), borderColor: cv('--warn'), backgroundColor: cv('--warn'), fmt: 'count' },
    ]}, options: { scales: { y: CT.axis('count', { beginAtZero: true }) } } });

    renderStoredAttr(aff);
    renderProducts(account, start, end, aff);

    const cols = ['Tanggal', 'Komisi Efektif', 'Biaya+PPN', 'Laba', 'ROAS', 'Order', 'Klik Meta', 'Klik Shopee', '% Masuk', 'CPC'];
    $('tblStored').querySelector('thead').innerHTML = '<tr>' +
      cols.map((h, i) => `<th class="${i ? 'num' : ''}">${h}</th>`).join('') + '</tr>';
    $('tblStored').querySelector('tbody').innerHTML = days.slice().reverse().map(d => `<tr>
      <td><b>${d.date}</b></td><td class="num">${rp(d.commEff)}</td><td class="num">${rp(d.spendPpn)}</td>
      <td class="num ${d.net >= 0 ? 'pos' : 'neg'}">${rp(d.net)}</td>
      <td class="num">${d.spendPpn > 0 ? window.dec(d.roas, 2) : '—'}</td>
      <td class="num">${nf(d.orders)}</td><td class="num">${nf(d.clicks)}</td>
      <td class="num">${d.shopeeClicks ? nf(d.shopeeClicks) : '—'}</td>
      <td class="num ${d.leak != null && d.leak < 70 ? 'neg' : ''}">${d.leak != null ? d.leak.toFixed(0) + '%' : '—'}</td>
      <td class="num">${d.clicks ? window.full(d.cpc) : '—'}</td></tr>`).join('');
  }

  /* Direct vs indirect orders per tag from the saved order parts. A part
     saved without Shopee's column, or a legacy record without parts, is
     unknown: it is counted as such and never split by guess. */
  function renderStoredAttr(aff) {
    const tb = $('tblStoredAttr');
    if (!tb) return;
    const blank = () => ({ d: new Set(), i: new Set(), u: new Set(), dc: 0, ic: 0, uc: 0, uo: 0 });
    const by = new Map(), all = blank();
    const add = (b, key, part) => {
      const pa = A.partAttr(part), order = A.ORDER_KEY.test(key);
      if (!pa) { b.uc += part[0]; if (order) b.u.add(key); return; }
      b.dc += pa.direct; b.ic += pa.indirect; b.uc += pa.unknown;
      if (order) {
        if (pa.bits & A.ATTR.DIRECT) b.d.add(key);
        if (pa.bits & A.ATTR.INDIRECT) b.i.add(key);
        if (pa.bits & A.ATTR.UNKNOWN) b.u.add(key);
      }
    };
    aff.forEach(r => {
      if (!by.has(r.tag)) by.set(r.tag, blank());
      const b = by.get(r.tag);
      if (r.order_parts) Object.entries(r.order_parts).forEach(([key, part]) => {
        if (part[7] <= part[6]) return;
        add(b, key, part); add(all, key, part);
      });
      else { b.uc += r.comm || 0; b.uo += r.orders || 0; all.uc += r.comm || 0; all.uo += r.orders || 0; }
    });
    const rows = [...by.entries()].map(([tag, b]) => ({ tag, ...b, comm: b.dc + b.ic + b.uc }))
      .filter(r => r.d.size || r.i.size || r.u.size || r.uo || r.comm).sort((a, b) => b.comm - a.comm || a.tag.localeCompare(b.tag));
    const unk = all.u.size + all.uo > 0 || Math.abs(all.uc) > 0.005;
    const share = b => b.dc + b.ic > 0 ? (b.ic / (b.dc + b.ic) * 100).toFixed(0) + '%' : '—';
    const cells = b => `<td class="num">${nf(b.d.size)}</td><td class="num">${rp(b.dc)}</td><td class="num">${nf(b.i.size)}</td><td class="num">${rp(b.ic)}</td><td class="num">${share(b)}</td>`
      + (unk ? `<td class="num">${nf(b.u.size + b.uo)} · ${rp(b.uc)}</td>` : '');
    const head = ['Tag', 'Pesanan langsung', 'Komisi langsung', 'Pesanan tidak langsung', 'Komisi tidak langsung', 'Porsi komisi tidak langsung'].concat(unk ? ['Tidak diketahui'] : []);
    tb.querySelector('thead').innerHTML = rows.length ? '<tr>' + head.map((h, i) => `<th class="${i ? 'num' : ''}">${h}</th>`).join('') + '</tr>' : '';
    tb.querySelector('tbody').innerHTML = rows.length ? rows.map(r => `<tr><td>${esc(r.tag)}</td>${cells(r)}</tr>`).join('')
      : '<tr><td class="tbl-empty">Belum ada laporan komisi tersimpan pada rentang ini.</td></tr>';
    tb.querySelector('tfoot').innerHTML = rows.length ? `<tr><td>Total akun</td>${cells(all)}</tr>` : '';
    $('storedAttrNote').textContent = rows.length ? `${nf(rows.length)} tag` + (unk ? ' · sebagian belum punya tipe pesanan' : '') : '';
  }

  /* Products, order status and payouts (stored-products.js), from the
     shared database. Not awaited: the cards fill in when the fetch returns. */
  function renderProducts(account, start, end, aff) {
    if (window.StoredProducts) run(() => window.StoredProducts.render({ store: STORE, account, start, end, aff }));
  }

  async function renderUploads() {
    if (!ACCT) return;
    const account = ACCT;
    const ups = await STORE.uploadHistory(account.id, 80);
    if (ACCT !== account || account.name !== shopeeName()) return;
    const cols = ['Waktu', 'File', 'Jenis', 'Baris Sumber', 'Baru', 'Diperbarui', 'Duplikat', 'Periode'];
    $('tblUploads').querySelector('thead').innerHTML = '<tr>' +
      cols.map((h, i) => `<th class="${i > 2 && i < 7 ? 'num' : ''}">${h}</th>`).join('') + '</tr>';
    const label = { affiliate: 'Affiliate', ads: 'Iklan', clicks: 'Klik' };
    $('tblUploads').querySelector('tbody').innerHTML = ups.length ? ups.map(u => `<tr>
      <td>${new Date(u.uploaded_at).toLocaleString('id-ID', { dateStyle: 'short', timeStyle: 'short' })}</td>
      <td style="max-width:250px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(u.file_name)}">${esc(u.file_name)}</td>
      <td><span class="pill">${esc(label[u.kind] || u.kind)}</span></td>
      <td class="num">${nf(u.rows)}</td><td class="num pos">${nf(u.added)}</td>
      <td class="num">${nf(u.updated)}</td><td class="num">${u.duplicates ? nf(u.duplicates) : '—'}</td>
      <td>${u.period_start ? esc(u.period_start) + ' — ' + esc(u.period_end) : '—'}</td></tr>`).join('')
      : '<tr><td colspan="8" style="text-align:center;color:var(--text-mute);padding:26px">Belum ada unggahan tersimpan.</td></tr>';
  }

  /* One row per date, one column per report. Three separate tables made you
     compare three date lists by eye; side by side on one row, a missing cell
     is the thing you notice first. */
  const KIND=[['affiliate','Laporan Komisi'],['ads','Meta Ads'],['clicks','Laporan Klik']];
  async function renderDayIndex(){
    const tb=$('tblDayIdx');
    if(!ACCT){tb.querySelector('tbody').innerHTML='';$('dayIdxNote').textContent='';return}
    const account=ACCT, idx={};
    await Promise.all(KIND.map(async ([k])=>{idx[k]=await STORE.dailyIndex(account.id,k)}));
    if(ACCT!==account || account.name!==shopeeName())return;
    const map={};
    KIND.forEach(([k])=>{map[k]={};idx[k].forEach(r=>map[k][r.date]=r)});
    const all=new Set(); KIND.forEach(([k])=>idx[k].forEach(r=>all.add(r.date)));
    const days=[...all].sort().reverse();

    tb.querySelector('thead').innerHTML='<tr><th>Tanggal</th>'+
      KIND.map(([,l])=>`<th class="num">${l}</th>`).join('')+'<th class="num">Status</th></tr>';

    if(!days.length){
      tb.querySelector('tbody').innerHTML='<tr><td colspan="5" class="tbl-empty">Belum ada data tersimpan untuk akun ini.</td></tr>';
      $('dayIdxNote').textContent='belum ada data tersimpan';
      return;
    }
    let full=0;
    tb.querySelector('tbody').innerHTML=days.map(d=>{
      const have=KIND.filter(([k])=>map[k][d]).length;
      if(have===KIND.length)full++;
      const cells=KIND.map(([k,l])=>{
        const r=map[k][d];
        return r
          ? `<td class="num"><span class="cellhas">${nf(r.rows)} baris
               <button class="cellx" data-del-day="${k}|${d}" title="Hapus ${l} ${d}" aria-label="Hapus ${l} ${d}">×</button></span></td>`
          : `<td class="num"><span class="cellno">belum ada</span></td>`;
      }).join('');
      return `<tr class="${have===KIND.length?'':'partial'}"><td><b>${d}</b></td>${cells}
        <td class="num">${have===KIND.length
          ? '<span class="pill ok-pill">Lengkap</span>'
          : `<span class="pill warn-pill">${KIND.length-have} kurang</span>`}</td></tr>`;
    }).join('');
    $('dayIdxNote').textContent=`${days.length} tanggal · ${full} lengkap · ${days.length-full} belum lengkap`;

    tb.querySelectorAll('[data-del-day]').forEach(b=>b.onclick=async()=>{
      const [k,d]=b.dataset.delDay.split('|');
      const label=KIND.find(x=>x[0]===k)[1];
      if(!confirm(`Hapus data ${label} tanggal ${d}?\n\nAngka di dashboard tidak berubah — yang dihapus hanya yang tersimpan. Unggah ulang filenya untuk mengembalikan.`))return;
      try{
        const n=await STORE.deleteDay(account.id,k,d);
        if(ACCT!==account)return;
        await refreshCoverage(); await renderDayIndex(); await renderStored(); await buildPlan();
        toast(`${nf(n)} baris ${label} ${d} dihapus`);
      }catch(e){toast('Gagal menghapus: '+e.message)}
    });
  }

  /* ── Wire into the dashboard ────────────────────────────────────────────── */
  // app.js calls this once it has parsed and analysed the CSVs — the right
  // moment to compute the ingest plan, because rowsData is available then.
  window.onDashboardData = ({ files }) => {
    FILES_SNAP = files || [];
    AUTO_ARMED = FILES_SNAP.length > 0;
    run(async () => { await buildPlan(); await renderStored(); });
  };
  const origReset = window.reset;
  window.reset = function () {
    origReset.apply(this, arguments);
    PLAN = null; FILES_SNAP = []; ++PLAN_REV; ++STORED_REV; AUTO_ARMED = false;
    cancelBackup();
    $('ingestPlan').classList.add('hidden');
    $('savedNote').classList.add('hidden');
  };

  document.querySelectorAll('.tab').forEach(t => t.addEventListener('click', () => {
    // Charts need a real layout box, so render once the panel is visible.
    requestAnimationFrame(() => {
      if (t.dataset.tab === 'tersimpan') run(renderStored);
      else if (t.dataset.tab === 'unggahan') run(renderUploads);
    });
  }));

  if ($('autoSave')) {
    $('autoSave').checked = autoOn();
    $('autoSave').addEventListener('change', () => {
      try { localStorage.setItem(AUTO_KEY, $('autoSave').checked ? '1' : '0'); } catch (e) {}
      toast($('autoSave').checked ? 'Simpan otomatis aktif: upload berikutnya langsung disimpan' : 'Simpan otomatis mati: tekan Simpan setelah upload');
    });
  }

  $('btnSkipSave').onclick = () => {
    $('ingestPlan').classList.add('hidden');
    toast('Dilewati — tidak disimpan ke riwayat');
  };

  $('btnSaveAll').onclick = async () => {
    const btn = $('btnSaveAll');
    if (btn.dataset.mode === 'close') { $('ingestPlan').classList.add('hidden'); return; }
    if (SAVING || RESTORING || !PLAN || !ACCT || PLAN.acct !== ACCT || PLAN.acct.name !== shopeeName()) return;
    const plan = PLAN, account = plan.acct;
    SAVING = true;
    btn.disabled = true; btn.textContent = 'Menyimpan...';
    let added = 0, updated = 0, skipped = 0, refused = [], itemOrders = 0;
    const itemErrors = [];
    try {
      for (const it of plan.items) {
        if (it.seenBefore) { skipped++; continue; }
        if (it.error) { refused.push(it); continue; }
        // A refusal the plan did not foresee (another tab saved meanwhile)
        // still lets the other files of the batch save.
        let res;
        try {
          res = await STORE.saveDaily(account.id, it.kind, it.records, {
            rawRows: it.rawRows, fileHash: it.fileHash, fileName: it.file,
            sourceRows: it.sourceRows, duplicates: it.duplicates, period: it.period,
          });
        } catch (e) { refused.push({ file: it.file, error: e.message }); continue; }
        added += res.added; updated += res.updated;
        if (res.skipped) skipped++;
        if (res.items) { if (res.items.error) itemErrors.push(res.items.error); else itemOrders += res.items.orders; }
      }
      if (ACCT !== account || account.name !== shopeeName()) return;
      if (window.StoredProducts) window.StoredProducts.invalidate();
      await refreshCoverage(); await renderStored(); await renderUploads(); await renderDayIndex(); await buildPlan();
      $('ingestPlan').classList.add('hidden');
      $('savedNote').innerHTML = `<b>Tersimpan ke ${esc(account.name)}</b> — ${nf(added)} baris baru, ${nf(updated)} diperbarui`
        + (skipped ? `, ${skipped} file dilewati karena sudah pernah diunggah` : '')
        + (refused.length ? `. <b>${refused.length} file tidak disimpan</b> (${esc(refused[0].file)}): ${esc(refused[0].error)}` : '')
        + (itemOrders ? `. Produk dan status ${nf(itemOrders)} pesanan tercatat di database bersama` : '')
        + (itemErrors.length ? `. <b>Rincian produk belum tersimpan</b> (angka total sudah aman): ${esc(itemErrors[0])}. Unggah ulang laporan komisinya untuk mencoba lagi` : '')
        + `. Buka tab <b>Data Tersimpan</b> untuk melihat trennya.`
        + (window.__cloudStore ? (STORE.enabled
          ? (refused.length && !added && !updated ? ' <b>Belum tersimpan di database bersama.</b> Perbaiki penyebabnya lalu tekan Simpan lagi.' : ' Tercatat juga di database bersama (cloud) untuk seluruh tim.')
          : ' <b>Hanya tersimpan di browser ini, belum di cloud</b>: masuk ke Database bersama di tab Tersimpan. Bila akun ini belum ada di database bersama, riwayatnya langsung terkirim begitu Anda masuk.') : '')
        + ' Salah akun? Hapus tanggalnya di tab Tersimpan.';
      $('savedNote').classList.remove('hidden');
      toast('Tersimpan: ' + nf(added) + ' baris baru');
    } catch (e) {
      toast('Gagal menyimpan: ' + e.message);
      if (ACCT === account && account.name === shopeeName()) await run(buildPlan);
    } finally {
      SAVING = false;
      btn.disabled = false;
    }
  };

  $('btnRange').onclick = () => run(renderStored);
  // thScale colours the stored ROAS bars and draws their target line.
  ['ppn', 'pendingFactor', 'thScale'].forEach(id => $(id).addEventListener('change', () => run(renderStored)));
  // Presets write the same fields without a change event.
  document.querySelectorAll('[data-preset]').forEach(b => b.addEventListener('click', () => run(renderStored)));

  // app.js assigns .onchange directly; addEventListener stacks after it, so its
  // reset() runs first and this re-syncs against the account it switched to.
  const syncSettings = options => window.CloudSettings && window.CloudSettings.syncNow && window.CloudSettings.syncNow(options);
  $('account').addEventListener('change', () => run(async () => {
    syncSettings();
    await refreshAccounts(); await buildPlan(); await renderStored(); await renderUploads(); await renderDayIndex();
  }));
  $('btnNewAcct').addEventListener('click', () => {
    setTimeout(() => run(async () => {
      await refreshAccounts(); await buildPlan(); await renderStored(); await renderUploads(); await renderDayIndex();
    }), 0);
  });
  const adsField = $('adsAcctName');
  if (adsField) adsField.addEventListener('change', () => run(async () => {
    const v = adsField.value.trim();
    try { v ? localStorage.setItem(adsKey(shopeeName()), v) : localStorage.removeItem(adsKey(shopeeName())); } catch (e) {}
    if (window.CloudSettings && window.CloudSettings.changed) window.CloudSettings.changed();
    await refreshAccounts();
    toast(v ? 'Akun iklan: ' + v : 'Nama akun iklan dikosongkan');
  }));
  $('btnExportAcct').onclick = () => run(async () => {
    if (!STORE || !ACCT || ACCT.name !== shopeeName()) return toast('Pilih akun dulu');
    const account = ACCT, revision = BACKUP_REV;
    const parameters = window.Engine.normalizeOptions(window.opts ? window.opts() : {});
    const data = await STORE.exportAccount(account.id, parameters);
    if (ACCT !== account || account.name !== shopeeName() || revision !== BACKUP_REV) return;
    // Refuse to advertise a backup that the same app cannot restore.
    const blob = new Blob([DailyStore.serializeBackup(data)], { type: 'application/json' });
    window.downloadBlob(blob, `harian-${account.name.replace(/[^\p{L}\p{N}_-]+/gu, '-')}-${new Date().toISOString().slice(0, 10)}.json`);
    toast('Cadangan lengkap akun diunduh');
  });

  function cancelBackup() {
    ++BACKUP_REV;
    BACKUP = null;
    if ($('backupPreview')) $('backupPreview').classList.add('hidden');
    if ($('backupPreviewSummary')) $('backupPreviewSummary').textContent = '';
    if ($('importAcctFile')) $('importAcctFile').value = '';
  }
  if ($('btnImportAcct')) $('btnImportAcct').onclick = () => {
    if (!STORE || !ACCT || ACCT.name !== shopeeName()) return toast('Penyimpanan akun belum siap');
    if (RESTORING || SAVING) return toast('Tunggu penyimpanan selesai');
    cancelBackup();
    $('importAcctFile').click();
  };
  if ($('btnCancelRestore')) $('btnCancelRestore').onclick = cancelBackup;
  if ($('importAcctFile')) $('importAcctFile').onchange = async event => {
    const file = event.target.files[0];
    cancelBackup();
    if (!file) return;
    const account = ACCT, revision = BACKUP_REV;
    const current = () => revision === BACKUP_REV && ACCT === account && account && account.name === shopeeName();
    try {
      if (!STORE || !account || RESTORING || SAVING) throw new Error('Tunggu penyimpanan akun siap');
      if (!/\.json$/i.test(file.name)) throw new Error('Pilih berkas cadangan .json');
      if (file.size > DailyStore.MAX_BACKUP_BYTES) throw new Error('Ukuran cadangan maksimal 50 MiB');
      const text = await file.text();
      if (!current()) return;
      let parsed;
      try { parsed = JSON.parse(text); } catch (_) { throw new Error('Isi berkas bukan JSON yang valid'); }
      const validated = DailyStore.validateBackup(parsed);
      const coverage = await STORE.coverage(account.id);
      if (!current()) return;
      BACKUP = { account, revision, shared: !!STORE.enabled, ...validated };
      const s = validated.summary;
      const existing = Object.values(coverage).reduce((sum, value) => sum + value.rows, 0);
      $('backupPreviewSummary').textContent = `Cadangan dari akun “${s.source}” akan dipulihkan ke akun aktif “${account.name}”. `
        + `${nf(s.days)} tanggal${s.start ? ` (${s.start} — ${s.end})` : ''}; ${nf(s.counts.affiliate)} agregat komisi, `
        + `${nf(s.counts.ads)} agregat iklan, ${nf(s.counts.clicks)} agregat klik, ${nf(s.counts.uploads)} unggahan. `
        + `Seluruh ${nf(existing)} agregat harian, fingerprint, dan riwayat unggahan akun ini akan diganti. `
        + 'Akun lain tetap aman. Parameter dalam cadangan hanya referensi; pengaturan analisis saat ini tetap digunakan. '
        + 'Unduh cadangan akun ini terlebih dahulu jika riwayat lama masih diperlukan.'
        + (STORE.enabled ? ' Anda masuk ke database bersama: pemulihan juga mengganti data akun ini untuk seluruh tim.' : '');
      $('backupPreview').classList.remove('hidden');
      $('btnRestoreAcct').focus();
    } catch (error) {
      if (current()) toast('Gagal membaca cadangan: ' + error.message);
    }
  };
  if ($('btnRestoreAcct')) $('btnRestoreAcct').onclick = async () => {
    const backup = BACKUP;
    if (RESTORING || SAVING || !backup || backup.account !== ACCT ||
        backup.revision !== BACKUP_REV || backup.account.name !== shopeeName()) return;
    // The preview was written before signing in: say once that this now replaces the team's copy.
    if (STORE.enabled && !backup.shared && !confirm(`Anda sekarang masuk ke database bersama. Pemulihan akan mengganti riwayat "${backup.account.name}" untuk seluruh tim, bukan hanya browser ini. Lanjutkan?`)) return;
    const button = $('btnRestoreAcct'), oldText = button.textContent;
    RESTORING = true;
    let committed = false;
    button.disabled = true;
    button.textContent = 'Memulihkan...';
    try {
      await STORE.importAccount(backup.account.id, backup.data, { replace: true });
      committed = true;
      if (ACCT !== backup.account || backup.account.name !== shopeeName()) return;
      cancelBackup();
      ++STORED_REV; ++PLAN_REV;
      await refreshCoverage(); await renderStored(); await renderUploads(); await renderDayIndex(); await buildPlan();
      toast('Cadangan dipulihkan ke ' + backup.account.name);
    } catch (error) {
      toast((committed ? 'Cadangan tersimpan, tetapi tampilan gagal diperbarui: ' :
        'Pemulihan gagal; riwayat sebelumnya tetap utuh: ') + error.message);
    } finally {
      RESTORING = false;
      button.disabled = false;
      button.textContent = oldText;
    }
  };

  /* History saved in this browser while signed out goes to the shared
     database on its own once the account there is empty ("unlinked"): there
     is nothing to overwrite. When both sides hold data ("conflict") the
     user still decides in the Database bersama card. */
  function autoPush(change) {
    const status = change.status;
    if (!status || status.state !== 'unlinked' || !status.localRows || change.name !== shopeeName()) return;
    if (AUTO_PUSHED.has(change.name) || SAVING || RESTORING) return;
    AUTO_PUSHED.add(change.name);
    const name = change.name, expected = status.remote ? status.remote.revision : 0;
    SAVING = true;
    Promise.resolve().then(() => STORE.push(name, expected))
      .then(() => { toast(`Riwayat "${name}" di browser ini terkirim ke database bersama`); },
        e => {
          // The name belongs to someone else: say so on the card instead of "will be sent".
          if (e && e.code === 'PT423' && STORE.setStatus) STORE.setStatus(name, { state: 'error', message: e.message, access: true });
          toast('Riwayat lokal belum terkirim ke database bersama: ' + e.message);
        })
      .finally(() => { SAVING = false; if (name === shopeeName()) run(refreshViews); if (window.CloudPanel) window.CloudPanel.render(); });
  }

  async function refreshViews() {
    ++STORED_REV; ++PLAN_REV;
    await refreshCoverage(); await renderStored(); await renderUploads(); await renderDayIndex(); await buildPlan();
  }
  window.DailyLayer = { refresh: () => run(refreshViews), account: shopeeName, busy: () => SAVING || RESTORING };

  (async () => {
    try {
      STORE = await DailyStore.open();
      // Optional shared database (cloud-store.js). Unconfigured, this is the
      // same IndexedDB store; signed in, writes go to Supabase first.
      if (window.CloudStore) STORE = window.CloudStore.attach(STORE, { onChange: change => {
        if (window.CloudPanel) window.CloudPanel.render();
        if (change.data && !SAVING && !RESTORING && change.name === shopeeName()) run(refreshViews);
        // Signed in or out: fetch this account's pairings and settings, and the team's account list.
        if (change.name === null) syncSettings({ accounts: true });
        autoPush(change);
      } });
      window.__dailyStore = STORE;
      await refreshAccounts();
      await buildPlan();
      await renderStored();
      await renderUploads();
      await renderDayIndex();
      if (window.CloudPanel) window.CloudPanel.render();
      syncSettings({ accounts: true });
    } catch (e) {
      toast('Gagal membuka penyimpanan: ' + e.message);
    }
  })();
})();
