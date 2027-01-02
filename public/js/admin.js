import { installerFor, fileSize } from './releases.js';

const $app = document.getElementById('admin-app');
const $modal = document.getElementById('admin-modal');

const state = { authed: false, needsSetup: false, csrf: localStorage.getItem('admin_csrf') || '', username: '', tenants: [], featureDefs: [], onlineDefs: [] };
function onlineCheckboxes(selected) {
  const cur = selected || Object.fromEntries(state.onlineDefs.map((o) => [o.key, !o.defaultOff]));
  return state.onlineDefs.map((o) => `<label><input type="checkbox" name="online" value="${esc(o.key)}" ${cur[o.key] ? 'checked' : ''}> ${esc(o.label)}</label>`).join('');
}
const BUSINESS_TYPES = [
  ['cafe', 'Café'], ['restaurant', 'Restaurant'], ['grocery', 'Grocery store'],
  ['supermarket', 'Supermarket'], ['pharmacy', 'Pharmacy'], ['wholesale', 'Wholesale'],
  ['other', 'Other small business'],
];
const DESKTOP_TYPES = ['grocery', 'supermarket', 'pharmacy', 'wholesale'];
const needsDesktop = (category) => DESKTOP_TYPES.includes(String(category || '').toLowerCase());
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtDate = (ts) => ts ? new Date(ts).toLocaleDateString('en-GB') : 'No expiry';
const fmtDateTime = (ts) => ts ? new Date(ts).toLocaleString('en-GB', {
  day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true,
}) : 'No expiry';
const sar = (h) => `${(Math.abs(Number(h) || 0) / 100).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} SAR`;
const defaultEnd = () => new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);

async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: { 'content-type': 'application/json', ...(state.csrf ? { 'x-csrf-token': state.csrf } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = {};
  try { data = await res.json(); } catch { /* empty */ }
  if (!res.ok) throw new Error(data.error?.message || `HTTP ${res.status}`);
  return data;
}

async function boot() {
  try {
    const s = await api('GET', '/api/admin/state');
    state.needsSetup = s.needsSetup;
    state.featureDefs = s.featureDefs || [];
    state.onlineDefs = s.onlineOptionDefs || [];
    state.username = s.username || '';
    state.authed = s.authed && !!state.csrf;
  } catch { state.authed = false; }
  if (state.authed) await loadTenants();
  render();
}

async function loadTenants() {
  const data = await api('GET', '/api/admin/tenants');
  state.tenants = data.tenants || [];
  try { state.requests = (await api('GET', '/api/admin/requests')).requests || []; } catch { state.requests = []; }
  if (data.featureDefs) state.featureDefs = data.featureDefs;
  if (data.onlineOptionDefs) state.onlineDefs = data.onlineOptionDefs;
}

function tenantBadge(tenant) {
  if (tenant.expired) return '<span class="badge off">Expired</span>';
  if (!tenant.active) return '<span class="badge off">Suspended</span>';
  return '<span class="badge on">Active</span>';
}

function render() {
  if (!state.authed) { renderAuth(); return; }
  const live = state.tenants.filter((x) => x.active && !x.expired).length;
  const expired = state.tenants.filter((x) => x.expired).length;
  const activeTenants = state.tenants.filter((x) => x.active && !x.expired);
  const subscriptionValue = activeTenants.reduce((sum, x) => sum + (Number(x.amount) || 0), 0);
  const endingSoon = activeTenants.filter((x) => x.subscription_ends_at
    && x.subscription_ends_at > Date.now() && x.subscription_ends_at - Date.now() < 30 * 86400000).length;
  const rows = state.tenants.map((tenant) => {
    const url = `${location.origin}/s/${tenant.slug}/`;
    const plan = tenant.plan || 'Standard';
    return `<tr>
      <td><b>${esc(tenant.name)}</b>${tenant.category ? ` <span class="badge">${esc((BUSINESS_TYPES.find(([k]) => k === tenant.category) || [tenant.category, tenant.category])[1])}</span>` : ''}${needsDesktop(tenant.category) ? ' <span class="badge off">Windows app</span>' : ''}<div class="store-link">${esc(tenant.owner || 'No owner set')}</div><div class="store-link">${esc(tenant.email || 'No owner email')}</div>${tenant.phone ? `<div class="store-link" dir="ltr">${esc(tenant.phone)}</div>` : ''}<div class="store-link">${tenant.features.length} of ${state.featureDefs.length} modules</div><div class="store-link">Online dashboard: ${Object.values(tenant.online || {}).filter(Boolean).length} of ${state.onlineDefs.length} sections</div></td>
      <td><a class="store-link" href="${esc(url)}" target="_blank" rel="noopener">s/${esc(tenant.slug)}</a><div class="store-link">${esc(location.host)}</div></td>
      <td><b>${esc(plan)}</b><div class="store-link">${esc(tenant.sub_number || 'No number')}</div><div class="store-link">${tenant.amount ? sar(tenant.amount) : 'No amount set'}</div><div class="store-link">${tenant.subscription_ends_at ? `Until ${esc(fmtDateTime(tenant.subscription_ends_at))}` : 'No expiry date'}</div>${Number.isFinite(tenant.days_left) ? `<div class="store-link">${tenant.days_left > 0 ? `${tenant.days_left} day${tenant.days_left === 1 ? '' : 's'} left` : 'Elapsed'}</div>` : ''}</td>
      <td>${tenantBadge(tenant)}</td>
      <td><div class="actions">
        <a class="btn line sm" href="${esc(url)}" target="_blank" rel="noopener">Open</a>
        <button class="btn line sm" data-edit-account="${tenant.id}">Edit account</button>
        <button class="btn line sm" data-subscription="${tenant.id}">Subscription</button>
        <button class="btn line sm" data-access="${tenant.id}">Access</button>
        <button class="btn line sm" data-reset="${tenant.id}">Password</button>
        <button class="btn ${tenant.active ? 'danger' : ''} sm" data-toggle="${tenant.id}">${tenant.active ? 'Suspend' : 'Activate'}</button>
        <a class="btn line sm" href="/api/admin/tenants/${tenant.id}/backup">Backup</a>
        <button class="btn line sm danger-text" data-clear-products="${tenant.id}">Clear products</button>
        <button class="btn line sm danger-text" data-reset-data="${tenant.id}">Reset data</button>
        <button class="btn danger sm" data-delete-account="${tenant.id}">Delete account</button>
      </div></td>
    </tr>`;
  }).join('');

  $app.innerHTML = `
    <div class="admin-top">
      <div class="brand"><img src="/brand/app-icon.svg" alt="" width="24" height="24">SnS <span>POS</span> <small>Platform</small></div>
      <div class="spacer"></div>
      <a class="ghost" href="/download" target="_blank" rel="noopener" style="color:var(--cream-50)">Download page</a>
      <span class="admin-note">${esc(state.username || 'Admin')}</span>
      <button class="ghost" id="admin-account">Account</button>
      <button class="ghost" id="admin-logout">Sign out</button>
    </div>
    <div class="admin-wrap">
      <div class="admin-head">
        <div class="grow">
          <h1>Subscriptions</h1>
          <p class="muted">Create customer stores with an owner email and password, assign a plan and end date, and control access. An expired subscription stops working automatically.</p>
        </div>
      </div>
      <div class="stats">
        <div class="stat"><div class="v">${state.tenants.length}</div><div class="k">Stores</div></div>
        <div class="stat"><div class="v">${live}</div><div class="k">Active subscriptions</div></div>
        <div class="stat"><div class="v">${expired}</div><div class="k">Expired</div></div>
        <div class="stat"><div class="v">${state.tenants.length - live - expired}</div><div class="k">Suspended</div></div>
        <div class="stat"><div class="v">${sar(subscriptionValue)}</div><div class="k">Active subscription value</div></div>
        <div class="stat"><div class="v">${endingSoon}</div><div class="k">Ending in 30 days</div></div>
      </div>
      <div class="card" style="margin-bottom:14px">
        <div class="actions" style="justify-content:space-between;align-items:center">
          <h2 style="margin:0">Windows installers (GitHub Releases)</h2>
        </div>
        <p class="admin-note">Installer files live on GitHub Releases, not in Cloudflare storage. Downloading needs no GitHub account and no GitHub credentials. You can open the public download page or grab each installer directly.</p>
        <div class="actions" style="margin-top:10px">
          <button class="btn sm" data-installer="user">Download User Installer</button>
          <button class="btn line sm" data-installer="admin">Download Admin Installer</button>
          <a class="btn line sm" href="/download" target="_blank" rel="noopener">Open public download page</a>
        </div>
        <div class="admin-note" id="installer-status" style="margin-top:8px"></div>
      </div>
      <div class="card" style="margin-bottom:14px">
        <div class="actions" style="justify-content:space-between;align-items:center">
          <h2 style="margin:0">Approval requests (${(state.requests || []).length})</h2>
          <a class="btn line sm" href="/api/admin/backup-all">Download all stores backup</a>
        </div>
        <p class="muted">Stores cannot delete or reset their own data. A new Windows computer sends a request here and can open the store only after you approve it. Approving a request carries it out immediately.</p>
        <div style="overflow:auto"><table class="list">
          <thead><tr><th>Store</th><th>Request</th><th>Requested by</th><th>When</th><th></th></tr></thead>
          <tbody>${(state.requests || []).map((r) => `<tr>
            <td><b>${esc(r.tenant_name)}</b><div class="store-link">s/${esc(r.tenant_slug)}</div></td>
            <td>${r.kind === 'reset_account' ? '<b>Reset all account data</b>' : r.kind === 'restore' ? '<b>Restore backup</b>' : r.kind === 'device_add' ? '<b>Add a new computer</b>' : esc(r.kind.replace('_', ' '))}<div class="store-link">${esc(r.label)}</div>${r.kind === 'device_add' ? `<div class="store-link" dir="ltr">PC id: ${esc(String(r.requested_by || '').slice(0, 18))}...</div>` : ''}</td>
            <td>${esc(r.requested_by)}</td><td>${fmtDateTime(r.ts)}</td>
            <td><div class="actions"><button class="btn danger sm" data-approve="${r.tenant_id}:${r.id}">Approve</button>
              <button class="btn line sm" data-reject="${r.tenant_id}:${r.id}">Reject</button></div></td>
          </tr>`).join('') || '<tr><td colspan="5" class="muted">No pending requests.</td></tr>'}</tbody>
        </table></div>
      </div>
      <div class="admin-grid">
        <div class="card">
          <h2>All subscriptions</h2>
          <div style="overflow:auto"><table class="list">
            <thead><tr><th>Store</th><th>Link</th><th>Subscription</th><th>Access</th><th>Actions</th></tr></thead>
            <tbody>${rows || '<tr><td colspan="5" class="muted">No stores yet.</td></tr>'}</tbody>
          </table></div>
        </div>
        <div class="card">
          <h2>Create a subscription</h2>
          <form id="create-store">
            <label class="field"><span>Store name</span><input name="name" required maxlength="120" placeholder="Cafe name"></label>
            <label class="field"><span>Store link</span><input name="slug" required maxlength="41" pattern="[a-z0-9][a-z0-9-]{1,40}" placeholder="my-cafe"></label>
            <label class="field"><span>Owner</span><input name="owner" maxlength="120" placeholder="Owner name"></label>
            <label class="field"><span>Owner email</span><input name="email" type="email" required maxlength="120" placeholder="owner@example.com"></label>
            <label class="field"><span>Owner phone</span><input name="phone" type="tel" maxlength="30" dir="ltr" placeholder="+966 5X XXX XXXX"></label>
            <label class="field"><span>Business type</span><select name="category">${BUSINESS_TYPES.map(([k, label]) => `<option value="${k}">${label}</option>`).join('')}</select></label>
            <label class="field"><span>Plan</span><input name="plan" required maxlength="60" value="Standard" placeholder="Monthly"></label>
            <label class="field"><span>Subscription amount (SAR)</span><input name="amount" type="number" min="0" step="0.01" inputmode="decimal" placeholder="0.00"></label>
            <label class="field"><span>Subscription ends</span><input name="subscription_ends_at" type="date" required value="${defaultEnd()}"></label>
            <div class="field"><span>Modules this store can use</span><div class="modules">
              ${state.featureDefs.map((f) => `<label><input type="checkbox" name="features" value="${esc(f.key)}" ${f.defaultOff ? '' : 'checked'}> ${esc(f.label)}</label>`).join('')}
            </div></div>
            <div class="field"><span>What the owner sees on the online dashboard</span><div class="modules">
              ${onlineCheckboxes(null)}
            </div></div>
            <label class="field"><span>Store password</span><input name="password" minlength="8" autocomplete="new-password" placeholder="Leave blank to generate a secure password"></label>
            <div class="err" id="create-err" hidden></div>
            <button class="btn" style="width:100%">Create subscription</button>
          </form>
          <p class="admin-note">The customer signs in at the store link with this email and password. Access stops when the subscription end date passes. Accounts are created here only, never from the store page or the desktop app.</p>
          <p class="admin-note">Grocery, supermarket, pharmacy and wholesale stores get the Windows app prompt after sign-in. Cafés, restaurants and other small businesses can use the browser or the Windows app.</p>
        </div>
      </div>
    </div>`;

  document.getElementById('admin-logout').addEventListener('click', logout);
  $app.querySelectorAll('[data-installer]').forEach((b) => b.addEventListener('click', async () => {
    const status = document.getElementById('installer-status');
    const kind = b.dataset.installer;
    b.disabled = true;
    status.textContent = 'Finding the latest release on GitHub...';
    try {
      const item = await installerFor(kind);
      if (item.direct) {
        const details = [item.version, fileSize(item.size)].filter(Boolean).join(', ');
        status.textContent = `Starting the ${kind === 'admin' ? 'admin' : 'user'} installer download${details ? ` (${details})` : ''}.`;
      } else {
        status.textContent = 'No direct installer file is published yet. You can download it from the GitHub releases page.';
      }
      window.open(item.url, '_blank', 'noopener');
    } catch {
      status.textContent = "We're having trouble connecting. Please try again.";
    }
    b.disabled = false;
  }));
  document.getElementById('admin-account').addEventListener('click', changeAdminAccount);
  document.getElementById('create-store').addEventListener('submit', createStore);
  for (const [attr, verb] of [['approve', 'approve'], ['reject', 'reject']]) {
    $app.querySelectorAll(`[data-${attr}]`).forEach((b) => b.addEventListener('click', async () => {
      const [tid, rid] = b.dataset[attr].split(':');
      const row = (state.requests || []).find((x) => String(x.id) === String(rid));
      if (verb === 'approve') {
        const msg = row?.kind === 'restore'
          ? 'Approve this restore? Current products, sales and settings will be replaced by the backup, and the store opens with the restored data.'
          : row?.kind === 'device_add'
            ? 'Approve this computer? The new Windows computer can then sign in to the store.'
            : 'Approve this request? The data is deleted right away.';
        if (!confirm(msg)) return;
      }
      try { await api('POST', `/api/admin/tenants/${tid}/requests/${rid}/${verb}`, {}); await loadTenants(); render(); }
      catch (e) { alert(e.message); }
    }));
  }
  $app.querySelectorAll('[data-edit-account]').forEach((b) => b.addEventListener('click', () => editAccount(Number(b.dataset.editAccount))));
  $app.querySelectorAll('[data-reset]').forEach((b) => b.addEventListener('click', () => resetPassword(Number(b.dataset.reset))));
  $app.querySelectorAll('[data-toggle]').forEach((b) => b.addEventListener('click', () => toggleStore(Number(b.dataset.toggle))));
  $app.querySelectorAll('[data-access]').forEach((b) => b.addEventListener('click', () => editAccess(Number(b.dataset.access))));
  $app.querySelectorAll('[data-subscription]').forEach((b) => b.addEventListener('click', () => editSubscription(Number(b.dataset.subscription))));
  $app.querySelectorAll('[data-delete-account]').forEach((b) => b.addEventListener('click', async () => {
    const tenant = state.tenants.find((x) => x.id === Number(b.dataset.deleteAccount));
    if (!tenant) return;
    if (!confirm(`Delete ${tenant.name} permanently? This removes the owner account, products, sales, settings and backups. This cannot be undone.`)) return;
    b.disabled = true;
    try {
      await api('DELETE', `/api/admin/tenants/${tenant.id}`, {});
      alert(`${tenant.name} was deleted.`);
      await loadTenants();
      render();
    } catch (e) { alert(e.message); b.disabled = false; }
  }));
  $app.querySelectorAll('[data-clear-products]').forEach((b) => b.addEventListener('click', async () => {
    const tenant = state.tenants.find((x) => x.id === Number(b.dataset.clearProducts));
    if (!tenant) return;
    if (!confirm(`Remove every product, stock level and held cart for ${tenant.name}? Sales history is also removed from product links. This cannot be undone.`)) return;
    try { const res = await api('POST', `/api/admin/tenants/${tenant.id}/clear-products`, {}); alert(`Products cleared for ${tenant.name}. Removed: ${res.removed || 0}`); await loadTenants(); render(); }
    catch (e) { alert(e.message); }
  }));
  $app.querySelectorAll('[data-reset-data]').forEach((b) => b.addEventListener('click', async () => {
    const tenant = state.tenants.find((x) => x.id === Number(b.dataset.resetData));
    if (!tenant) return;
    if (!confirm(`Reset all data for ${tenant.name}? This removes every sale, refund, product, customer, supplier, purchase, expense, cash record, alert and synced daily summary. The login, store settings, employees and branches stay. This cannot be undone.`)) return;
    b.disabled = true;
    try {
      const res = await api('POST', `/api/admin/tenants/${tenant.id}/reset-data`, {});
      const total = Object.values(res.removed || {}).reduce((sum, n) => sum + (Number(n) || 0), 0);
      alert(`Data reset for ${tenant.name}. Removed ${total} records.`);
      await loadTenants();
      render();
    } catch (e) { alert(e.message); b.disabled = false; }
  }));
}

function renderAuth() {
  $app.innerHTML = `
    <div class="login-wrap"><div class="login-box">
      <img class="admin-logo" src="/brand/social/sns-pos-primary-horizontal-1700x780.png" alt="SnS POS" width="230" height="106">
      <h1>Platform sign in</h1>
      <p class="muted">Enter your platform admin username and password.</p>
      <div class="err" id="auth-err" hidden></div>
      <form id="auth-form">
        <input type="text" id="auth-user" minlength="3" maxlength="40" autocomplete="username" placeholder="Username" value="${esc(state.username)}" required>
        <input type="password" id="auth-pass" autocomplete="current-password" placeholder="Password" required>
        <button class="btn brass" style="width:100%">Sign in</button>
      </form>
    </div></div>`;
  document.getElementById('auth-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const username = document.getElementById('auth-user').value.trim();
    const password = document.getElementById('auth-pass').value;
    const err = document.getElementById('auth-err');
    try {
      const res = await api('POST', '/api/admin/login', { username, password });
      state.csrf = res.csrf;
      state.username = username;
      localStorage.setItem('admin_csrf', res.csrf);
      state.authed = true;
      await loadTenants();
      render();
    } catch (e) { err.textContent = e.message; err.hidden = false; }
  });
}

async function logout() {
  try { await api('POST', '/api/admin/logout'); } catch { /* ignore */ }
  state.authed = false;
  state.csrf = '';
  localStorage.removeItem('admin_csrf');
  location.reload();
}

async function createStore(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const err = document.getElementById('create-err');
  const values = new FormData(form);
  const body = {
    name: values.get('name'),
    slug: values.get('slug'),
    owner: values.get('owner'),
    email: values.get('email'),
    phone: values.get('phone'),
    amount: Math.round(Number(values.get('amount') || 0) * 100),
    plan: values.get('plan'),
    category: values.get('category'),
    subscription_ends_at: values.get('subscription_ends_at'),
    features: [...form.querySelectorAll('input[name="features"]:checked')].map((input) => input.value),
    online: Object.fromEntries(state.onlineDefs.map((o) => [o.key, !!form.querySelector(`input[name="online"][value="${o.key}"]`)?.checked])),
  };
  const password = String(values.get('password') || '');
  if (password) body.password = password;
  try {
    const res = await api('POST', '/api/admin/tenants', body);
    form.reset();
    await loadTenants();
    render();
    if (needsDesktop(body.category)) {
      const status = document.getElementById('installer-status');
      if (status) status.textContent = `${res.tenant.name} uses the Windows app. The owner will see the download prompt after sign-in.`;
    }
    showSecret('Subscription created', `${res.tenant.name} · ${res.tenant.email}`, res.password, `${location.origin}/s/${res.tenant.slug}/`);
  } catch (e) { err.textContent = e.message; err.hidden = false; }
}

function editAccount(id) {
  const tenant = state.tenants.find((x) => x.id === id);
  if (!tenant) return;
  $modal.innerHTML = `<div class="modal-back"><div class="modal">
    <h2>Edit account</h2>
    <p class="muted">Change the store name, owner name, owner email or phone. The store link s/${esc(tenant.slug)} stays the same.</p>
    <form id="account-edit-form">
      <label class="field"><span>Store name</span><input name="name" required maxlength="120" value="${esc(tenant.name || '')}"></label>
      <label class="field"><span>Owner name</span><input name="owner" maxlength="120" value="${esc(tenant.owner || '')}"></label>
      <label class="field"><span>Owner email (used to sign in)</span><input name="email" type="email" required maxlength="120" dir="ltr" value="${esc(tenant.email || '')}"></label>
      <label class="field"><span>Owner phone</span><input name="phone" type="tel" maxlength="30" dir="ltr" value="${esc(tenant.phone || '')}"></label>
      <p class="admin-note">The owner signs in with this email and the current password. The Windows app also accepts the new email on the next online sign-in.</p>
      <div class="err" id="account-edit-err" hidden></div>
      <div class="row" style="margin-top:12px">
        <button class="btn" type="submit">Save account</button>
        <button class="btn line" type="button" id="close-account-edit">Cancel</button>
      </div>
    </form>
  </div></div>`;
  document.getElementById('close-account-edit').addEventListener('click', () => { $modal.innerHTML = ''; });
  document.getElementById('account-edit-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    try {
      await api('POST', `/api/admin/tenants/${id}/account`, {
        name: values.get('name'), owner: values.get('owner'), email: values.get('email'), phone: values.get('phone'),
      });
      $modal.innerHTML = '';
      await loadTenants();
      render();
    } catch (e) {
      const err = document.getElementById('account-edit-err');
      err.textContent = e.message; err.hidden = false;
    }
  });
}

function resetPassword(id) {
  const tenant = state.tenants.find((x) => x.id === id);
  if (!tenant) return;
  $modal.innerHTML = `<div class="modal-back"><div class="modal">
    <h2>Change password</h2>
    <p class="muted">${esc(tenant.name)} · ${esc(tenant.email || 'No owner email')}</p>
    <p class="admin-note">The old password is not required. Leave this blank to generate a new password.</p>
    <form id="password-form">
      <label class="field"><span>New store password</span><input name="password" minlength="8" maxlength="200" autocomplete="new-password" placeholder="Leave blank to generate"></label>
      <div class="err" id="password-err" hidden></div>
      <div class="row" style="margin-top:12px">
        <button class="btn" type="submit">Change password</button>
        <button class="btn line" type="button" id="close-password">Cancel</button>
      </div>
    </form>
  </div></div>`;
  document.getElementById('close-password').addEventListener('click', () => { $modal.innerHTML = ''; });
  document.getElementById('password-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const password = String(new FormData(event.currentTarget).get('password') || '');
    try {
      const res = await api('POST', `/api/admin/tenants/${id}/password`, password ? { password } : {});
      $modal.innerHTML = '';
      showSecret('Password changed', tenant.name, res.password, `${location.origin}/s/${tenant.slug}/`);
    } catch (e) {
      const err = document.getElementById('password-err');
      err.textContent = e.message; err.hidden = false;
    }
  });
}

function editSubscription(id) {
  const tenant = state.tenants.find((x) => x.id === id);
  if (!tenant) return;
  const end = tenant.subscription_ends_at ? new Date(tenant.subscription_ends_at).toISOString().slice(0, 10) : defaultEnd();
  $modal.innerHTML = `<div class="modal-back"><div class="modal">
    <h2>Subscription</h2>
    <p class="muted">${esc(tenant.name)} · ${esc(tenant.email || 'No owner email')}</p>
    <form id="subscription-form">
      <label class="field"><span>Plan</span><input name="plan" required maxlength="60" value="${esc(tenant.plan || 'Standard')}"></label>
      <label class="field"><span>Owner phone</span><input name="phone" type="tel" maxlength="30" dir="ltr" value="${esc(tenant.phone || '')}" placeholder="+966 5X XXX XXXX"></label>
      <label class="field"><span>Subscription amount (SAR)</span><input name="amount" type="number" min="0" step="0.01" inputmode="decimal" value="${tenant.amount ? (tenant.amount / 100).toFixed(2) : ''}"></label>
      <label class="field"><span>Subscription ends</span><input name="subscription_ends_at" type="date" required value="${esc(end)}"></label>
      <p class="admin-note">Access stops automatically after this date. Set a future date to renew.</p>
      <div class="err" id="subscription-err" hidden></div>
      <div class="row" style="margin-top:12px">
        <button class="btn" type="submit">Save subscription</button>
        <button class="btn line" type="button" id="close-subscription">Cancel</button>
      </div>
    </form>
  </div></div>`;
  document.getElementById('close-subscription').addEventListener('click', () => { $modal.innerHTML = ''; });
  document.getElementById('subscription-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    try {
      await api('POST', `/api/admin/tenants/${id}/subscription`, {
        plan: values.get('plan'),
        phone: values.get('phone'),
        amount: Math.round(Number(values.get('amount') || 0) * 100),
        subscription_ends_at: values.get('subscription_ends_at'),
      });
      $modal.innerHTML = '';
      await loadTenants();
      render();
    } catch (e) {
      const err = document.getElementById('subscription-err');
      err.textContent = e.message; err.hidden = false;
    }
  });
}

function changeAdminAccount() {
  $modal.innerHTML = `<div class="modal-back"><div class="modal">
    <h2>Admin account</h2>
    <p class="muted">Change your username or password. The old password is not required.</p>
    <form id="admin-account-form">
      <label class="field"><span>Username</span><input name="username" required minlength="3" maxlength="40" autocomplete="username" value="${esc(state.username)}"></label>
      <label class="field"><span>New password</span><input name="password" type="password" minlength="8" maxlength="200" autocomplete="new-password" placeholder="Leave blank to keep the current password"></label>
      <p class="admin-note">Other signed-in admin sessions are signed out when the password changes.</p>
      <div class="err" id="account-err" hidden></div>
      <div class="row" style="margin-top:12px">
        <button class="btn" type="submit">Save account</button>
        <button class="btn line" type="button" id="close-account">Cancel</button>
      </div>
    </form>
  </div></div>`;
  document.getElementById('close-account').addEventListener('click', () => { $modal.innerHTML = ''; });
  document.getElementById('admin-account-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const body = { username: values.get('username') };
    const password = String(values.get('password') || '');
    if (password) body.password = password;
    try {
      const res = await api('POST', '/api/admin/account', body);
      state.username = res.username;
      $modal.innerHTML = '';
      render();
    } catch (e) {
      const err = document.getElementById('account-err');
      err.textContent = e.message; err.hidden = false;
    }
  });
}

async function toggleStore(id) {
  const tenant = state.tenants.find((x) => x.id === id);
  if (!tenant) return;
  const action = tenant.active ? 'Suspend' : 'Activate';
  if (!confirm(`${action} ${tenant.name}? ${tenant.active ? 'Its users will be signed out and blocked.' : 'Its users will be able to sign in again.'}`)) return;
  try {
    await api('POST', `/api/admin/tenants/${id}/active`, { active: !tenant.active });
    await loadTenants();
    render();
  } catch (e) { alert(e.message); }
}

function editAccess(id) {
  const tenant = state.tenants.find((x) => x.id === id);
  if (!tenant) return;
  $modal.innerHTML = `<div class="modal-back"><div class="modal">
    <h2>${esc(tenant.name)} access</h2>
    <p class="muted">Choose which modules this store can open. The server enforces the same list.</p>
    <form id="access-form">
      <div class="modules" style="margin:12px 0">
        ${state.featureDefs.map((f) => `<label><input type="checkbox" name="features" value="${esc(f.key)}" ${tenant.features.includes(f.key) ? 'checked' : ''}> ${esc(f.label)}</label>`).join('')}
      </div>
      <h3 style="margin:14px 0 4px">What the owner sees on the online dashboard</h3>
      <p class="muted">Choose which parts the owner sees on the online page. The server enforces the same list. The offline copy stores only the small daily summary rows on the device.</p>
      <div class="modules" style="margin:8px 0 12px">
        ${onlineCheckboxes(tenant.online)}
      </div>
      <div class="row">
        <button class="btn" type="submit">Save access</button>
        <button class="btn line" type="button" id="close-access">Cancel</button>
      </div>
    </form>
  </div></div>`;
  document.getElementById('close-access').addEventListener('click', () => { $modal.innerHTML = ''; });
  document.getElementById('access-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const features = [...event.currentTarget.querySelectorAll('input[name="features"]:checked')].map((input) => input.value);
    const online = Object.fromEntries(state.onlineDefs.map((o) => [o.key, !!event.currentTarget.querySelector(`input[name="online"][value="${o.key}"]`)?.checked]));
    try {
      await api('POST', `/api/admin/tenants/${id}/features`, { features });
      await api('POST', `/api/admin/tenants/${id}/online`, { online });
      $modal.innerHTML = '';
      await loadTenants();
      render();
    } catch (e) { alert(e.message); }
  });
}

function showSecret(title, name, password, url) {
  $modal.innerHTML = `<div class="modal-back"><div class="modal">
    <h2>${esc(title)}</h2>
    <p class="muted">${esc(name)}</p>
    <div class="secret"><div class="muted">Store link</div><div><a href="${esc(url)}" target="_blank" rel="noopener">${esc(url)}</a></div></div>
    <div class="secret"><div class="muted">New password</div><code>${esc(password)}</code></div>
    <p class="admin-note">Copy this password now. It is not shown again.</p>
    <div class="row" style="margin-top:12px">
      <button class="btn" id="copy-secret">Copy password</button>
      <button class="btn line" id="close-secret">Close</button>
    </div>
  </div></div>`;
  document.getElementById('copy-secret').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(password); } catch { /* clipboard unavailable */ }
  });
  document.getElementById('close-secret').addEventListener('click', () => { $modal.innerHTML = ''; });
}

boot();
