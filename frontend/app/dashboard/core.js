// dashboard — core. Part of dashboard.html; the files load in order as classic scripts and share
// one global scope (inline onclick handlers call these functions by name).
'use strict';

// ── Config ──────────────────────────────────────────────────────
const API_BASE = (typeof window !== 'undefined' && window.API_BASE)
  ? window.API_BASE.replace(/\/$/, '') : '';

const TOKEN_KEY  = 'db_client_token';
const USER_KEY   = 'db_client_user';

// ── State ────────────────────────────────────────────────────────
let allRsvps = [];
let currentFilter = 'all';

// ── Boot ─────────────────────────────────────────────────────────
window.addEventListener('DOMContentLoaded', () => {

  const token = sessionStorage.getItem(TOKEN_KEY);
  if (token) {
    document.getElementById('loginOverlay').classList.add('hidden');
    const user = JSON.parse(sessionStorage.getItem(USER_KEY) || '{}');
    if (user.mustChangePassword) { showChangePw(); return; }
    showApp(user);
    loadDashboard();
  } else {
    document.getElementById('loginEmail').focus();
  }

  // Enter key on login
  document.getElementById('loginPassword').addEventListener('keydown', e => {
    if (e.key === 'Enter') doLogin();
  });
  document.getElementById('loginEmail').addEventListener('keydown', e => {
    if (e.key === 'Enter') document.getElementById('loginPassword').focus();
  });
});

// ── API helper ───────────────────────────────────────────────────
async function api(method, path, body) {
  // The session cookie is sent automatically (same origin). X-CSRF proves the request comes from
  // this page: the server refuses cookie-authenticated changes without it.
  const headers = { 'Accept': 'application/json', 'X-CSRF': '1' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  const res = await fetch(API_BASE + path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });

  if (res.status === 401) { doLogout(); throw new Error('Session expired. Please sign in again.'); }
  if (res.status === 204) return null;

  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error((data && (data.error || data.title)) || `HTTP ${res.status}`);
  return data;
}

// ── Auth ─────────────────────────────────────────────────────────
async function doLogin() {
  const email    = document.getElementById('loginEmail').value.trim();
  const password = document.getElementById('loginPassword').value;
  const errEl    = document.getElementById('loginErr');
  const btn      = document.getElementById('loginBtn');

  errEl.textContent = '';
  if (!email || !password) { errEl.textContent = 'Email and password are required.'; return; }

  btn.disabled = true;
  btn.textContent = 'Signing in…';

  try {
    const res = await fetch(API_BASE + '/api/auth/client/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF': '1' },
      body: JSON.stringify({ email, password })
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) { errEl.textContent = (data && (data.error || data.title)) || 'Invalid credentials.'; return; }

    // The session itself is an HttpOnly cookie the page cannot read; this only remembers, per tab,
    // that this tab signed in, so a reload goes straight back to the app.
    sessionStorage.setItem(TOKEN_KEY, 'cookie');
    sessionStorage.setItem(USER_KEY, JSON.stringify(data));

    if (data.mustChangePassword) {
      document.getElementById('loginOverlay').classList.add('hidden');
      showChangePw();
    } else {
      document.getElementById('loginOverlay').classList.add('hidden');
      showApp(data);
      loadDashboard();
    }
  } catch (e) {
    errEl.textContent = e.message || 'Connection error.';
  } finally {
    btn.disabled = false;
    btn.textContent = 'Sign In';
  }
}

function doLogout() {
  // The session cookie is HttpOnly, so only the server can remove it.
  fetch(API_BASE + '/api/auth/client/logout', { method: 'POST', headers: { 'X-CSRF': '1' } }).catch(() => {});
  sessionStorage.removeItem(TOKEN_KEY);
  sessionStorage.removeItem(USER_KEY);
  allRsvps = [];
  allGuests = [];
  guestListLoaded = false;
  document.getElementById('app').classList.remove('visible');
  document.getElementById('loginOverlay').classList.remove('hidden');
  document.getElementById('loginPassword').value = '';
  document.getElementById('loginErr').textContent = '';
}

// ── Change password ──────────────────────────────────────────────
function showChangePw() {
  document.getElementById('changePwOverlay').classList.remove('hidden');
  document.getElementById('cpNew').focus();
}

async function doChangePassword() {
  const np   = document.getElementById('cpNew').value;
  const cp   = document.getElementById('cpConfirm').value;
  const errEl = document.getElementById('cpErr');
  const btn  = document.getElementById('cpBtn');

  errEl.textContent = '';
  if (np.length < 8) { errEl.textContent = 'Password must be at least 8 characters.'; return; }
  if (np !== cp)     { errEl.textContent = 'Passwords do not match.'; return; }

  btn.disabled = true;
  btn.textContent = 'Saving…';

  try {
    const res = await api('POST', '/api/auth/client/change-password', { newPassword: np });
    // Changing the password ends every earlier session; the server sets a fresh session cookie.
    const user = JSON.parse(sessionStorage.getItem(USER_KEY) || '{}');
    user.mustChangePassword = false;
    sessionStorage.setItem(USER_KEY, JSON.stringify(user));
    document.getElementById('changePwOverlay').classList.add('hidden');
    showApp(user);
    loadDashboard();
    toast('Password updated.', 'ok');
  } catch (e) {
    errEl.textContent = e.message;
  } finally {
    btn.disabled = false;
    btn.textContent = 'Set Password';
  }
}

// ── App ──────────────────────────────────────────────────────────
function showApp(user) {
  document.getElementById('app').classList.add('visible');
  document.getElementById('userLabel').textContent = user.fullName || user.email || 'You';
}

async function loadDashboard() {
  try {
    const [summary, rsvps] = await Promise.all([
      api('GET', '/api/client/dashboard/summary'),
      api('GET', '/api/client/dashboard/attendees')
    ]);

    // Banner
    document.getElementById('invTitle').textContent   = summary.title || '';
    document.getElementById('bannerTitle').textContent = summary.title || 'Your Invitation';
    const eventDate = summary.eventDate
      ? new Date(summary.eventDate).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' })
      : null;
    document.getElementById('bannerMeta').textContent =
      [eventDate, summary.slug ? `/${summary.slug}` : null].filter(Boolean).join(' · ');

    const viewLink = document.getElementById('viewInvLink');
    if (summary.slug) {
      viewLink.href = `${window.location.origin}/invitation?id=${encodeURIComponent(summary.slug)}`;
    } else {
      viewLink.style.display = 'none';
    }

    // Stats
    document.getElementById('statTotal').textContent = summary.totalRsvps ?? '—';
    document.getElementById('statYes').textContent   = summary.attending  ?? '—';
    document.getElementById('statNo').textContent    = summary.declined   ?? '—';
    document.getElementById('statSeats').textContent = summary.totalSeats ?? '—';
    document.getElementById('statRate').textContent  = summary.totalRsvps
      ? summary.acceptRate + '%' : '—';

    // The Seating tab exists only when a Super Admin switched the feature on for this invitation.
    seatingEnabledForInvitation = !!summary.seatingEnabled;
    document.getElementById('seatingTabBtn').classList.toggle('hidden', !seatingEnabledForInvitation);

    // The per-guest allowance can never exceed the invitation's own cap — the server enforces
    // this, and mirroring it here stops the couple typing a number that will be rejected.
    invMaxAttendees = summary.maxAttendees || 0;

    // Invite links — one generic URL only. Per-guest personalized links (with the
    // guest's name in the URL) live in the Guest List tab.
    const linksEl = document.getElementById('inviteLinks');
    if (summary.slug) {
      currentSlug = summary.slug;
      const url = `${window.location.origin}/invitation?id=${encodeURIComponent(summary.slug)}`;
      linksEl.innerHTML = `
        <p style="font-size:.75rem;color:var(--muted);margin-bottom:.6rem;">
          Share this generic link with anyone. For named guests with a fixed seat count,
          use the personalized links in the <strong>Guest List</strong> tab.
        </p>
        <div class="url-row" style="max-width:520px;">
          <input readonly value="${escHtml(url)}" onclick="this.select()">
          <button class="copy-btn" onclick="copyLink(this,'${escHtml(url)}')">Copy</button>
        </div>`;
    } else {
      linksEl.innerHTML = '<p style="font-size:.78rem;color:var(--muted);">No link available yet.</p>';
    }

    // RSVPs
    allRsvps = rsvps || [];
    document.getElementById('dbExportBtn').style.display = allRsvps.length ? '' : 'none';
    renderTable();

  } catch (e) {
    toast(e.message, 'err');
  }
}

