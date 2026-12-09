/* ── Stored products, order status and payouts ──────────────────────────────
   Three cards in Data Tersimpan, fed by the shared database only:

     - status per tag: Selesai / Tertunda / Batal / Belum Dibayar orders, the
       cancellation rate among settled orders, and a projection of the final
       commission, so scaling is not decided on pending commission alone;
     - products: every product of the saved commission reports, with shop,
       commission %, orders, commission and cancellation, across any range;
     - payouts: commission Shopee actually paid, entered by hand or pasted
       from a sheet, next to the dashboard's completed commission.

   daily-layer.js calls render() whenever the stored range or account changes.
   Signed out, the cards say what they need instead of showing zeros. */
'use strict';
(() => {
  const A = window.DailyAgg;
  const $ = id => document.getElementById(id);
  const esc = window.Engine.escapeHtml;
  const rp = window.rp, full = window.full, nf = n => Math.round(n || 0).toLocaleString('id-ID');
  const toast = window.toast;
  const pct = v => v == null ? '—' : window.dec ? window.dec(v, 1) + '%' : v.toFixed(1) + '%';
  const MIN_SETTLED = 20, PRODUCT_ROWS = 100;
  let REV = 0, LAST = null, ITEMS = null, SHOW_ALL = false, PAYOUTS = [], CTX = null;

  const cloudReady = store => !!(store && store.enabled && typeof store.items === 'function');

  function setEmpty(message) {
    ['tblStoredStatus', 'tblStoredProducts'].forEach(id => {
      const t = $(id);
      if (!t) return;
      t.querySelector('thead').innerHTML = '';
      t.querySelector('tbody').innerHTML = `<tr><td class="tbl-empty">${esc(message)}</td></tr>`;
      const foot = t.querySelector('tfoot');
      if (foot) foot.innerHTML = '';
    });
    $('storedStatusStrip').innerHTML = '';
    $('storedStatusNote').textContent = '';
    $('storedProductsNote').textContent = '';
    $('storedProductCount').textContent = '';
    $('btnStoredProductsAll').classList.add('hidden');
  }

  /* ── Status per tag ─────────────────────────────────────────────────── */
  function renderStatus(orders) {
    const byTag = A.summarizeItems(orders, o => o.tag);
    const [all] = A.summarizeItems(orders, () => '*');
    if (!all) return setEmpty('Belum ada rincian produk tersimpan pada rentang ini.');
    const accountRate = all.cancel_rate;
    const project = g => {
      const own = g.settled >= MIN_SETTLED && g.cancel_rate != null;
      const rate = own ? g.cancel_rate : accountRate;
      return { rate, own, value: g.comm_done + g.comm_pending * (1 - (rate || 0) / 100) };
    };
    const options = window.Engine.normalizeOptions(window.opts ? window.opts() : {});
    const pAll = project(all);
    $('storedStatusStrip').innerHTML = [
      ['Pesanan', nf(all.orders)],
      ['Selesai', nf(all.done)],
      ['Tertunda', nf(all.pending)],
      ['Batal', nf(all.cancelled)],
      ['% Batal (dari yang final)', pct(accountRate)],
      ['Komisi Tertunda', rp(all.comm_pending)],
      ['Proyeksi komisi final', rp(pAll.value)],
      ['Komisi batal (perkiraan)', rp(all.cancelled_comm_est)],
    ].map(x => `<div class="s"><div class="l">${x[0]}</div><div class="v">${x[1]}</div></div>`).join('');
    const implied = accountRate == null ? null : (1 - accountRate / 100) * 100;
    $('storedStatusNote').textContent = implied == null ? `${nf(byTag.length)} tag`
      : `${nf(byTag.length)} tag · faktor tertunda di Setelan ${Math.round(options.pendingFactor * 100)}%, riwayat batal menunjukkan ±${Math.round(implied)}%`;
    const rows = byTag.sort((a, b) => b.comm - a.comm || String(a.key).localeCompare(String(b.key)));
    const head = ['Tag', 'Pesanan', 'Selesai', 'Tertunda', 'Batal', 'Belum dibayar', '% Batal', 'Komisi Selesai', 'Komisi Tertunda', 'Komisi batal (perk.)', 'Proyeksi komisi final'];
    const cells = g => {
      const p = project(g);
      return `<td class="num">${nf(g.orders)}</td><td class="num">${nf(g.done)}</td><td class="num">${nf(g.pending)}</td>`
        + `<td class="num">${nf(g.cancelled)}</td><td class="num">${nf(g.unpaid)}</td>`
        + `<td class="num ${g.cancel_rate != null && g.settled >= MIN_SETTLED && g.cancel_rate >= 15 ? 'neg' : ''}">${pct(g.cancel_rate)}${p.own || g === all ? '' : '*'}</td>`
        + `<td class="num">${full(g.comm_done)}</td><td class="num">${full(g.comm_pending)}</td>`
        + `<td class="num">${full(g.cancelled_comm_est)}</td><td class="num">${full(p.value)}</td>`;
    };
    const t = $('tblStoredStatus');
    t.querySelector('thead').innerHTML = '<tr>' + head.map((h, i) => `<th class="${i ? 'num' : ''}">${h}</th>`).join('') + '</tr>';
    t.querySelector('tbody').innerHTML = rows.map(g => `<tr><td>${esc(g.key)}</td>${cells(g)}</tr>`).join('');
    t.querySelector('tfoot').innerHTML = `<tr><td>Total akun</td>${cells(all)}</tr>`;
  }

  /* ── Products ───────────────────────────────────────────────────────── */
  function renderProducts() {
    const t = $('tblStoredProducts');
    if (!ITEMS) return;
    const q = ($('storedProductSearch').value || '').trim().toLowerCase();
    let rows = ITEMS.products;
    if (q) rows = rows.filter(g => (g.name + ' ' + g.shop + ' ' + g.tags.map(x => x.tag).join(' ')).toLowerCase().includes(q));
    const shown = SHOW_ALL ? rows : rows.slice(0, PRODUCT_ROWS);
    const head = ['Produk', 'Toko', '% Komisi', 'Harga', 'Pesanan', 'Langsung / Tidak', 'Qty', 'Nilai pembelian', 'Komisi', 'Komisi Selesai', 'Komisi Tertunda', 'Batal', '% Batal', 'Tag teratas'];
    t.querySelector('thead').innerHTML = '<tr>' + head.map((h, i) => `<th class="${i > 1 && i < 13 ? 'num' : ''}">${h}</th>`).join('') + '</tr>';
    t.querySelector('tbody').innerHTML = shown.length ? shown.map(g => `<tr>
      <td>${esc(g.name || '(tanpa nama)')}</td><td>${esc(g.shop || '—')}</td>
      <td class="num">${g.pct == null ? '—' : pct(g.pct)}</td><td class="num">${g.price ? full(g.price) : '—'}</td>
      <td class="num">${nf(g.kept)}</td><td class="num">${nf(g.direct)} / ${nf(g.indirect)}</td>
      <td class="num">${nf(g.qty)}</td><td class="num">${full(g.gmv)}</td><td class="num"><b>${full(g.comm)}</b></td>
      <td class="num">${full(g.comm_done)}</td><td class="num">${full(g.comm_pending)}</td>
      <td class="num">${nf(g.cancelled)}</td><td class="num">${pct(g.cancel_rate)}</td>
      <td>${esc(g.tags.slice(0, 3).map(x => x.tag).join(', ') || '—')}</td></tr>`).join('')
      : '<tr><td class="tbl-empty">Tidak ada produk yang cocok.</td></tr>';
    $('storedProductCount').textContent = q ? `${nf(rows.length)} dari ${nf(ITEMS.products.length)} produk` : '';
    const more = rows.length > PRODUCT_ROWS && !SHOW_ALL;
    $('btnStoredProductsAll').classList.toggle('hidden', !more);
    $('btnStoredProductsAll').textContent = `Tampilkan semua (${nf(rows.length)})`;
    $('storedProductsNote').textContent = `${nf(ITEMS.products.length)} produk · ${nf(ITEMS.orders)} pesanan`
      + (ITEMS.missing ? ` · ${nf(ITEMS.missing)} pesanan tersimpan belum punya rincian produk` : '');
  }

  /* ── Payouts ────────────────────────────────────────────────────────── */
  function parseAmount(v) {
    const s = String(v == null ? '' : v).trim().replace(/^rp\.?\s*/i, '');
    if (!s) return NaN;
    // Indonesian sheets: dots group thousands, comma is the decimal mark.
    if (/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(s) || /^-?\d+,\d{1,2}$/.test(s)) return Number(s.replace(/\./g, '').replace(',', '.'));
    if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) return Number(s.replace(/,/g, ''));
    return /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : NaN;
  }
  function parseDate(v) {
    const s = String(v == null ? '' : v).trim();
    let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    let y, mo, d;
    if (m) { y = m[1]; mo = m[2]; d = m[3]; }
    else if ((m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/))) { d = m[1]; mo = m[2]; y = m[3]; }
    else return '';
    const iso = `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    return A.isDate(iso) ? iso : '';
  }
  // Rows of "date<TAB>amount[<TAB>note]" (or ; or several spaces) from a sheet.
  function parsePaste(text) {
    const ok = [], bad = [];
    String(text || '').split(/\r?\n/).forEach((line, i) => {
      if (!line.trim()) return;
      const cols = line.split(/\t|;|\s{2,}/).map(x => x.trim());
      const date = parseDate(cols[0]), amount = parseAmount(cols[1]);
      if (date && Number.isFinite(amount)) ok.push({ paid_on: date, amount, note: (cols[2] || '').slice(0, 500) });
      else if (i > 0 || (cols[0] && !/tanggal|date/i.test(cols[0]))) bad.push(i + 1);
    });
    return { ok, bad };
  }
  const newId = () => (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID()
    : Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10));

  function renderPayouts() {
    const t = $('tblPayouts');
    const ctx = CTX;
    if (!ctx || !cloudReady(ctx.store)) {
      $('payoutStrip').innerHTML = '';
      t.querySelector('thead').innerHTML = '';
      t.querySelector('tbody').innerHTML = '<tr><td class="tbl-empty">Masuk ke Database bersama untuk mencatat pencairan.</td></tr>';
      $('payoutNote').textContent = '';
      return;
    }
    const inRange = p => (!ctx.start || p.paid_on >= ctx.start) && (!ctx.end || p.paid_on <= ctx.end);
    const list = PAYOUTS.filter(inRange);
    const paid = list.reduce((s, p) => s + Number(p.amount || 0), 0);
    const done = ctx.aff.reduce((s, r) => s + (r.comm_done || 0), 0);
    $('payoutStrip').innerHTML = [
      ['Pencairan di rentang ini', full(paid)],
      ['Komisi Selesai (tanggal pesanan)', full(done)],
      ['Selisih', full(paid - done)],
      ['Jumlah pencairan', nf(list.length)],
    ].map(x => `<div class="s"><div class="l">${x[0]}</div><div class="v">${x[1]}</div></div>`).join('');
    $('payoutNote').textContent = `${nf(PAYOUTS.length)} pencairan tercatat` + (ctx.start || ctx.end ? ` · ${nf(list.length)} di rentang ini` : '');
    t.querySelector('thead').innerHTML = '<tr><th>Tanggal cair</th><th class="num">Jumlah</th><th>Periode</th><th>Catatan</th><th></th></tr>';
    t.querySelector('tbody').innerHTML = list.length ? list.slice().reverse().map(p => `<tr>
      <td><b>${esc(p.paid_on)}</b></td><td class="num">${full(Number(p.amount))}</td>
      <td>${p.period_start || p.period_end ? esc((p.period_start || '…') + ' — ' + (p.period_end || '…')) : '—'}</td>
      <td>${esc(p.note || '')}</td>
      <td><button class="btn sm" type="button" data-payout-remove="${esc(p.id)}">Hapus</button></td></tr>`).join('')
      : '<tr><td class="tbl-empty">Belum ada pencairan pada rentang ini.</td></tr>';
  }

  async function loadPayouts(ctx) {
    PAYOUTS = (await ctx.store.payouts(ctx.account.id)) || [];
  }
  async function savePayouts(list) {
    const ctx = CTX;
    if (!ctx || !cloudReady(ctx.store)) { toast('Masuk ke Database bersama dulu untuk mencatat pencairan'); return false; }
    for (const p of list) PAYOUTS = await ctx.store.putPayout(ctx.account.id, { id: newId(), ...p });
    if (CTX === ctx) renderPayouts();
    return true;
  }

  async function render({ store, account, start, end, aff }) {
    const revision = ++REV;
    CTX = { store, account, start, end, aff: aff || [] };
    if (!account) { setEmpty('Belum ada akun dipilih.'); renderPayouts(); return; }
    if (!cloudReady(store)) {
      setEmpty('Rincian produk dan status pesanan disimpan di database bersama. Masuk lewat kartu Database bersama, lalu unggah laporan komisi.');
      renderPayouts();
      return;
    }
    const key = [account.id, start || '', end || '', (aff || []).length, (aff || []).reduce((s, r) => s + (r.comm || 0) + (r.rows || 0), 0)].join('|');
    try {
      const [orders] = await Promise.all([
        LAST && LAST.key === key ? LAST.orders : store.items(account.id, start, end),
        loadPayouts(CTX),
      ]);
      if (revision !== REV) return;
      LAST = { key, orders: orders || [] };
      const list = LAST.orders;
      // Saved orders whose products are not in the database yet (saved before this feature).
      const saved = new Set();
      (aff || []).forEach(r => { if (r.order_parts) Object.entries(r.order_parts).forEach(([k, part]) => { if (part[7] > 0) saved.add(r.date + '|' + r.tag + '|' + k); }); });
      list.forEach(o => saved.delete(o.date + '|' + o.tag + '|' + o.order_key));
      const products = A.summarizeItems(list, (o, it) => it.p).filter(g => g.orders > 0)
        .sort((a, b) => b.comm - a.comm || b.kept - a.kept || String(a.name).localeCompare(String(b.name)));
      ITEMS = { products, orders: new Set(list.map(o => o.date + '|' + o.tag + '|' + o.order_key)).size, missing: saved.size };
      SHOW_ALL = false;
      if (!list.length) {
        setEmpty(saved.size ? 'Laporan komisi di rentang ini disimpan sebelum rincian produk dicatat. Unggah ulang laporan komisinya untuk mengisi produk dan status (angka total tidak berubah).'
          : 'Belum ada rincian produk tersimpan pada rentang ini.');
      } else { renderStatus(list); renderProducts(); }
    } catch (e) {
      if (revision !== REV) return;
      setEmpty('Rincian produk belum bisa dimuat: ' + e.message);
    }
    renderPayouts();
  }

  /* ── Wiring ─────────────────────────────────────────────────────────── */
  if ($('storedProductSearch')) $('storedProductSearch').addEventListener('input', () => { SHOW_ALL = false; renderProducts(); });
  if ($('btnStoredProductsAll')) $('btnStoredProductsAll').addEventListener('click', () => { SHOW_ALL = true; renderProducts(); });
  if ($('btnAddPayout')) $('btnAddPayout').addEventListener('click', async () => {
    const date = $('payDate').value, amount = parseAmount($('payAmount').value);
    if (!A.isDate(date)) return toast('Isi tanggal cair');
    if (!Number.isFinite(amount)) return toast('Jumlah tidak terbaca. Contoh: 1.250.000');
    const p = { paid_on: date, amount, note: $('payNoteInput').value.trim().slice(0, 500) };
    if ($('payStart').value) p.period_start = $('payStart').value;
    if ($('payEnd').value) p.period_end = $('payEnd').value;
    if (p.period_start && p.period_end && p.period_start > p.period_end) return toast('Periode: tanggal mulai harus sebelum tanggal akhir');
    const btn = $('btnAddPayout');
    btn.disabled = true;
    try {
      if (await savePayouts([p])) {
        ['payAmount', 'payNoteInput', 'payStart', 'payEnd'].forEach(id => { $(id).value = ''; });
        toast('Pencairan ' + rp(amount) + ' tersimpan');
      }
    } catch (e) { toast('Pencairan belum tersimpan: ' + e.message); }
    finally { btn.disabled = false; }
  });
  if ($('btnPastePayouts')) $('btnPastePayouts').addEventListener('click', async () => {
    const { ok, bad } = parsePaste($('payPaste').value);
    if (!ok.length) return toast('Tidak ada baris yang terbaca. Format: tanggal, jumlah');
    const btn = $('btnPastePayouts');
    btn.disabled = true;
    try {
      if (await savePayouts(ok)) {
        $('payPaste').value = '';
        toast(`${nf(ok.length)} pencairan tersimpan` + (bad.length ? `; baris ${bad.slice(0, 5).join(', ')} dilewati` : ''));
      }
    } catch (e) { toast('Sebagian pencairan belum tersimpan: ' + e.message); }
    finally { btn.disabled = false; }
  });
  if ($('tblPayouts')) $('tblPayouts').addEventListener('click', async event => {
    const button = event.target.closest('[data-payout-remove]');
    const ctx = CTX;
    if (!button || !ctx || !cloudReady(ctx.store)) return;
    button.disabled = true;
    try {
      PAYOUTS = await ctx.store.putPayout(ctx.account.id, { id: button.dataset.payoutRemove, removed: true });
      if (CTX === ctx) renderPayouts();
      toast('Pencairan dihapus');
    } catch (e) { button.disabled = false; toast('Belum terhapus: ' + e.message); }
  });

  window.StoredProducts = { render, parsePaste, parseAmount, parseDate, invalidate: () => { LAST = null; } };
})();
