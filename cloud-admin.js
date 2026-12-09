/* ── Team access (admin only) ────────────────────────────────────────────────
   Each person sees only the Shopee accounts they own (created first in the
   shared database) plus the ones the admin granted them; the admin sees all.
   This panel, inside the Database bersama card, is where the admin approves
   sign-ups, revokes members, and ticks which accounts each person may see.
   Every change goes through the admin_* functions, which check the caller
   is an admin; hiding the panel is only convenience, not the guard. */
'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const esc = value => window.Engine.escapeHtml(value);
  const nf = n => Math.round(n || 0).toLocaleString('id-ID');
  const toast = message => window.toast && window.toast(message);
  const repaint = () => window.CloudPanel && window.CloudPanel.render();
  let WHO = null, WHO_FOR = null, ASKING = false, OPEN = false, DATA = null, BUSY = false, ERROR = '';

  async function whoami(client) {
    const user = client.user && client.user.id;
    if (WHO_FOR === user || ASKING) return;
    ASKING = true;
    try { WHO = await client.rpc('daily_whoami'); } catch (_) { WHO = null; }
    WHO_FOR = user; ASKING = false; DATA = null; OPEN = false;
    repaint();
  }
  async function load(client) {
    try { DATA = await client.rpc('admin_overview'); ERROR = ''; } catch (error) { ERROR = error.message; }
    repaint();
  }
  async function act(client, name, args, done) {
    if (BUSY) return;
    BUSY = true; repaint();
    try { await client.rpc(name, args); toast(done); DATA = await client.rpc('admin_overview'); ERROR = ''; }
    catch (error) { toast('Akses tim: ' + error.message); }
    finally { BUSY = false; repaint(); }
  }

  function members(client) {
    const self = client.user && client.user.id;
    const rows = DATA.users.map(u => {
      const status = !u.member ? (u.known ? 'Dicabut' : 'Menunggu persetujuan') : u.role === 'admin' ? 'Admin' : 'Anggota';
      const buttons = [];
      if (!u.member) buttons.push(`<button class="btn sm primary" data-adm="approve" data-user="${esc(u.id)}">Setujui</button>`);
      else if (u.id !== self) {
        buttons.push(u.role === 'admin'
          ? `<button class="btn sm" data-adm="member" data-user="${esc(u.id)}">Jadikan anggota biasa</button>`
          : `<button class="btn sm" data-adm="admin" data-user="${esc(u.id)}">Jadikan admin</button>`);
        buttons.push(`<button class="btn sm danger" data-adm="revoke" data-user="${esc(u.id)}">Cabut</button>`);
      }
      return `<tr><td>${esc(u.email || u.id)}${u.id === self ? ' <span class="sub">(Anda)</span>' : ''}</td>
        <td><span class="pill ${u.member ? 'ok-pill' : 'warn-pill'}">${status}</span></td><td>${buttons.join(' ')}</td></tr>`;
    }).join('');
    return `<h3>Anggota</h3><div class="tscroll"><table class="tbl" id="tblTeam"><thead><tr><th>Email</th><th>Status</th><th>Tindakan</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="3" class="tbl-empty">Belum ada pendaftar.</td></tr>'}</tbody></table></div>`;
  }

  function access() {
    const people = DATA.users.filter(u => u.member && u.role !== 'admin');
    const email = id => { const u = DATA.users.find(x => x.id === id); return u ? u.email : '—'; };
    const granted = new Set(DATA.access.map(x => x.account_id + '|' + x.user_id));
    if (!DATA.accounts.length) return '<h3>Akses akun</h3><p class="hint">Belum ada akun Shopee di database bersama.</p>';
    const head = people.map(p => `<th class="num">${esc(p.email)}</th>`).join('');
    const rows = DATA.accounts.map(a => {
      const cells = people.map(p => {
        const own = a.owner === p.id, on = own || granted.has(a.id + '|' + p.id);
        return `<td class="num"><input type="checkbox" data-acc="${a.id}" data-user="${esc(p.id)}" ${on ? 'checked' : ''} ${own ? 'disabled title="Pemilik akun"' : ''}
          aria-label="${esc(p.email)} boleh melihat ${esc(a.name)}"></td>`;
      }).join('');
      return `<tr><td><b>${esc(a.name)}</b></td><td>${esc(a.owner ? email(a.owner) : '—')}</td><td class="num">${nf(a.aggregates)}</td>${cells}</tr>`;
    }).join('');
    return `<h3>Akses akun</h3>
      <p class="hint">Centang akun yang boleh dilihat dan diisi tiap orang. Pemilik akun selalu punya akses; admin melihat semua akun.${people.length ? '' : ' Belum ada anggota biasa yang disetujui.'}</p>
      <div class="tscroll"><table class="tbl" id="tblAccess"><thead><tr><th>Akun Shopee</th><th>Pemilik</th><th class="num">Agregat</th>${head}</tr></thead>
      <tbody>${rows}</tbody></table></div>`;
  }

  function render(container, client) {
    if (!container) return;
    if (!client || !client.signedIn) { container.innerHTML = ''; return; }
    if (WHO_FOR !== (client.user && client.user.id)) { container.innerHTML = ''; whoami(client); return; }
    if (!WHO || !WHO.admin) { container.innerHTML = ''; return; }
    let body = '';
    if (OPEN) {
      if (ERROR) body = `<p class="hint"><b>Gagal memuat:</b> ${esc(ERROR)}</p>`;
      else if (!DATA) body = '<p class="hint">Memuat…</p>';
      else body = members(client) + access();
    }
    container.innerHTML = `<div class="cloud-admin">
      <div class="button-row"><button class="btn sm" id="btnTeamAccess" aria-expanded="${OPEN}">${OPEN ? 'Tutup kelola akses tim' : 'Kelola akses tim'}</button>
      <span class="sub">Anda admin: melihat semua akun.</span></div>${body}</div>`;
    $('btnTeamAccess').onclick = () => { OPEN = !OPEN; if (OPEN && !DATA) load(client); repaint(); };
    container.querySelectorAll('[data-adm]').forEach(button => {
      button.disabled = BUSY;
      button.onclick = () => {
        const user = DATA.users.find(u => u.id === button.dataset.user), mail = user ? user.email : '';
        const kind = button.dataset.adm;
        if (kind === 'revoke' && !confirm(`Cabut akses ${mail} ke database bersama?\n\nDatanya tetap tersimpan; ${mail} tidak bisa membaca atau menyimpan sampai disetujui lagi.`)) return;
        const args = { approve: [true, 'member', 'disetujui'], admin: [true, 'admin', 'sekarang admin'], member: [true, 'member', 'sekarang anggota biasa'], revoke: [false, 'member', 'dicabut'] }[kind];
        act(client, 'admin_set_member', { p_user_id: button.dataset.user, p_active: args[0], p_role: args[1] }, `${mail} ${args[2]}`);
      };
    });
    container.querySelectorAll('[data-acc]').forEach(box => {
      box.disabled = box.disabled || BUSY;
      box.onchange = () => {
        const account = DATA.accounts.find(a => String(a.id) === box.dataset.acc), user = DATA.users.find(u => u.id === box.dataset.user);
        act(client, 'admin_set_access', { p_account_id: Number(box.dataset.acc), p_user_id: box.dataset.user, p_granted: box.checked },
          `${user ? user.email : ''} ${box.checked ? 'sekarang bisa melihat' : 'tidak lagi melihat'} ${account ? account.name : ''}`);
      };
    });
  }

  window.CloudAdmin = { render };
})();
