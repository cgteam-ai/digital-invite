// admin — core. Part of admin.html; the files load in order as classic scripts and share
// one global scope (inline onclick handlers call these functions by name).
// ════════════════════════════════════════════════════════
// CONFIG
// ════════════════════════════════════════════════════════
const API_BASE = (window.API_BASE || '').replace(/\/$/, '');
// Marks a signed-in tab. The session is an HttpOnly cookie set by the server, never stored here.
const TOKEN_KEY = 'ic_admin_token';
const USER_KEY  = 'ic_admin_user';
// Wedding-date pickers accept any day from 2000 to the end of 2035. The templates themselves put
// no limit on the year: every countdown runs off the full date, however far away it is.
const DATE_MIN = '2000-01-01';
const DATE_MAX = '2035-12-31';

// ════════════════════════════════════════════════════════
// STATE
// ════════════════════════════════════════════════════════
let invitations  = [];
let templates    = [];
let currentId    = null;
let currentInv   = null;
let currentTab   = 'invitations';
let dirty        = false;
let currentRsvps = [];

// ════════════════════════════════════════════════════════
// HELPERS
// ════════════════════════════════════════════════════════
const esc = s => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

function slugify(s) {
  return String(s).toLowerCase()
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60)
    || 'inv-' + Date.now().toString(36);
}

function clone(obj) { return JSON.parse(JSON.stringify(obj)); }

function toast(msg, kind = '') {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.className = 'show ' + kind;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.className = '', 2000);
}

function copy(text) {
  navigator.clipboard?.writeText(text).then(() => toast('Copied', 'success'));
}

function publicBase() {
  // The dispatcher resolves the invitation and forwards to its template folder.
  // (Legacy "/index?id=..." links still work — index.html forwards them here.)
  return location.origin + '/invitation';
}

// The id/token used to preview an invitation. Drafts are NOT served by slug, so unpublished
// invitations must be previewed through the secret public token — identical to the header button
// (this is why the old bottom button returned "Invitation not found" for drafts).
function previewKey(inv) {
  return (inv.status === 'Published' || !inv.publicToken) ? inv.slug : inv.publicToken;
}

// Single shared Preview implementation for BOTH buttons. `includeUnsaved` hands the current
// editor state to the preview through localStorage (InviteSafety.writePreview) and names it with
// ?preview=<key>; every template gives it precedence over the saved copy. It used to travel in
// the URL as ?d=, which let any crafted link show arbitrary content on our domain. Opens in a
// reused tab so the admin never loses their scroll position.
function openPreview(includeUnsaved) {
  if (!currentInv) return;
  const key = previewKey(currentInv);
  if (!key) { toast('Save once to enable preview.', 'error'); return; }
  let url = `${publicBase()}?id=${encodeURIComponent(key)}`;
  if (includeUnsaved) {
    const pk = window.InviteSafety && InviteSafety.writePreview(currentInv.data);
    if (pk) url += `&preview=${encodeURIComponent(pk)}`;
    else toast('Preview of unsaved edits is unavailable in this browser; showing the saved version.', 'error');
  }
  window.open(url, 'invitationPreview');
}

// ════════════════════════════════════════════════════════
// API CLIENT
// ════════════════════════════════════════════════════════
async function api(method, path, body) {
  // The session cookie is sent automatically (same origin). X-CSRF proves the request comes from
  // this page: the server refuses cookie-authenticated changes without it.
  const headers = { 'Accept': 'application/json', 'X-CSRF': '1' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  let res;
  try {
    res = await fetch(API_BASE + path, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
  } catch (e) {
    throw new Error('Network error: cannot reach the API at ' + (API_BASE || location.origin));
  }

  if (res.status === 401) {
    sessionStorage.removeItem(TOKEN_KEY);
    sessionStorage.removeItem(USER_KEY);
    showLogin();
    throw new Error('Session expired. Please sign in again.');
  }
  if (res.status === 403) {
    // Authenticated but not the Super Admin — the server refused. Never leave the app shell up.
    showAccessDenied();
    throw new Error('Access denied. This area is restricted to the Super Administrator.');
  }
  if (res.status === 204) return null;

  let data = null;
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('application/json')) data = await res.json().catch(() => null);

  if (!res.ok) {
    const msg = (data && (data.error || data.title)) || `HTTP ${res.status}`;
    throw new Error(msg);
  }
  return data;
}

// ════════════════════════════════════════════════════════
// LOGIN
// ════════════════════════════════════════════════════════
function showLogin() {
  document.getElementById('login').classList.remove('hidden');
  document.getElementById('app').classList.add('hidden');
  document.getElementById('access-denied').classList.add('hidden');
  document.getElementById('api-endpoint').textContent = API_BASE || location.origin;
  document.getElementById('login-password').value = '';
}

// Shown when the server returns 403: authenticated, but not the Super Admin.
function showAccessDenied() {
  document.getElementById('login').classList.add('hidden');
  document.getElementById('app').classList.add('hidden');
  document.getElementById('access-denied').classList.remove('hidden');
}

// Clear the (non-privileged) session and return to the sign-in screen.
function backToLogin() {
  endServerSession();
  sessionStorage.removeItem(TOKEN_KEY);
  sessionStorage.removeItem(USER_KEY);
  showLogin();
}

function showApp() {
  document.getElementById('login').classList.add('hidden');
  document.getElementById('app').classList.remove('hidden');
  const u = JSON.parse(sessionStorage.getItem(USER_KEY) || '{}');
  document.getElementById('user-name').textContent = u.fullName || u.email || '—';
  bootApp();
}

async function login() {
  const email    = document.getElementById('login-email').value.trim();
  const password = document.getElementById('login-password').value;
  const btn = document.getElementById('login-btn');
  const err = document.getElementById('login-err');
  err.textContent = '';
  if (!email || !password) { err.textContent = 'Email and password are required.'; return; }
  btn.disabled = true; btn.textContent = 'Signing in…';
  try {
    const res = await api('POST', '/api/auth/admin/login', { email, password });
    // The session itself is an HttpOnly cookie the page cannot read; this only remembers, per tab,
    // that this tab signed in, so a reload goes straight back to the app.
    sessionStorage.setItem(TOKEN_KEY, 'cookie');
    sessionStorage.setItem(USER_KEY, JSON.stringify({ email, fullName: res.fullName, role: res.role }));
    // Server-side authorization is the real gate (every /admin call is role-checked); this is
    // just UX so a non-Super-Admin lands on the Access Denied screen instead of a broken shell.
    if (res.role !== 'SuperAdmin') { showAccessDenied(); return; }
    showApp();
  } catch (e) {
    err.textContent = e.message;
  } finally {
    btn.disabled = false; btn.textContent = 'Sign in';
  }
}

// The session cookie is HttpOnly, so only the server can remove it.
function endServerSession() {
  fetch(API_BASE + '/api/auth/admin/logout', { method: 'POST', headers: { 'X-CSRF': '1' } }).catch(() => {});
}

async function logout() {
  if (dirty && !await UI.confirm({ title: 'Log out?', message: 'Your unsaved changes will be lost.', ok: 'Discard and log out', danger: true })) return;
  endServerSession();
  sessionStorage.removeItem(TOKEN_KEY);
  sessionStorage.removeItem(USER_KEY);
  currentId = null; currentInv = null; dirty = false;
  showLogin();
}

document.addEventListener('keydown', e => {
  if (e.key === 'Enter' && !document.getElementById('login').classList.contains('hidden')) login();
});

// ════════════════════════════════════════════════════════
// BOOT
// ════════════════════════════════════════════════════════
async function bootApp() {
  document.querySelectorAll('.tab').forEach(t => t.addEventListener('click', () => switchTab(t.dataset.tab)));
  document.getElementById('settings-api').textContent = API_BASE || location.origin;
  await refreshInvitations();
  await refreshTemplates();
  populateRsvpSelect();
  refreshRequestBadge();   // show the unread lead count as soon as the admin signs in
  window.addEventListener('beforeunload', e => { if (dirty) { e.preventDefault(); e.returnValue = ''; } });
}

function switchTab(tab) {
  currentTab = tab;
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.dataset.tab === tab));
  ['invitations', 'templates', 'rsvps', 'requests', 'settings', 'activity'].forEach(t =>
    document.getElementById('tab-' + t).classList.toggle('hidden', t !== tab));
  if (tab === 'templates') renderTemplates();
  if (tab === 'rsvps') populateRsvpSelect();
  if (tab === 'requests') loadDemoRequests();
  if (tab === 'settings') loadLandingSettings();
  if (tab === 'activity') loadActivity();
}

