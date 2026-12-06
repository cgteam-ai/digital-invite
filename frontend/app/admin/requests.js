// admin — requests. Part of admin.html; the files load in order as classic scripts and share
// one global scope (inline onclick handlers call these functions by name).
// ════════════════════════════════════════════════════════
// DEMO REQUESTS  (in-app notifications for landing-page leads)
// ════════════════════════════════════════════════════════
// This is the primary way new enquiries reach the admin: they show up here regardless of whether
// email is configured, so nothing has to be published in the public contact settings.
let demoRequests = [];

async function refreshRequestBadge() {
  try {
    const res = await api('GET', '/api/admin/demo-requests');
    demoRequests = res.items || [];
    const badge = document.getElementById('reqBadge');
    if (badge) {
      badge.textContent = res.unread;
      badge.hidden = !res.unread;
    }
  } catch { /* badge is best-effort; never block the admin UI */ }
}

async function loadDemoRequests() {
  await refreshRequestBadge();
  renderDemoRequests();
}

function renderDemoRequests() {
  const c = document.getElementById('requestsList');
  if (!c) return;
  if (!demoRequests.length) {
    c.innerHTML = '<div class="empty-state">No demo requests yet.</div>';
    return;
  }
  c.innerHTML = demoRequests.map(r => {
    const unread = !r.readAt;
    const when = r.createdAt ? new Date(r.createdAt).toLocaleString() : '';
    const contact = [
      r.email ? `<a href="mailto:${esc(r.email)}">${esc(r.email)}</a>` : '',
      r.phone ? `<a href="tel:${esc(r.phone.replace(/[^\d+]/g, ''))}">${esc(r.phone)}</a>` : '',
      r.company ? esc(r.company) : ''
    ].filter(Boolean).join('');
    return `<div class="req-card ${unread ? 'unread' : ''}">
      <div class="req-head">
        <span class="req-name">${esc(r.name)}</span>
        ${r.eventType ? `<span class="badge">${esc(r.eventType)}</span>` : ''}
        ${unread ? '<span class="badge-status badge-published">New</span>' : ''}
        <span class="req-when">${esc(when)}</span>
      </div>
      <div class="req-meta">${contact || '<span style="color:var(--muted)">No contact details</span>'}</div>
      ${r.message ? `<div class="req-msg">${esc(r.message)}</div>` : ''}
      ${r.emailError ? `<div class="req-warn">⚠ Email notification not sent: ${esc(r.emailError)}</div>` : ''}
      ${unread ? `<div style="margin-top:.7rem;"><button class="btn btn-sm" onclick="markRequestRead('${esc(r.id)}')">Mark as read</button></div>` : ''}
    </div>`;
  }).join('');
}

async function markRequestRead(id) {
  try { await api('POST', `/api/admin/demo-requests/${id}/read`); await loadDemoRequests(); }
  catch (e) { toast(e.message, 'error'); }
}

// Verifies the SMTP configuration end-to-end without waiting for a real enquiry. The server
// returns the provider's own error text, which is what makes an auth problem diagnosable.
async function sendTestEmail(btn) {
  const original = btn.textContent;
  btn.disabled = true; btn.textContent = 'Sending…';
  try {
    const res = await api('POST', '/api/admin/demo-requests/test-email');
    toast(`Test email sent to ${res.sentTo}`, 'success');
  } catch (e) {
    toast(e.message, 'error');
    await UI.alert({ title: 'Test email failed', message: e.message });
  } finally {
    btn.disabled = false; btn.textContent = original;
  }
}

async function markAllRequestsRead() {
  try { await api('POST', '/api/admin/demo-requests/read-all'); await loadDemoRequests(); }
  catch (e) { toast(e.message, 'error'); }
}

// ════════════════════════════════════════════════════════
// LANDING PAGE CONTACT DETAILS
// ════════════════════════════════════════════════════════
// Field id ↔ DTO property. Keeping one map means adding a field only needs one entry here.
const LANDING_FIELDS = {
  'ls-email': 'companyEmail', 'ls-phone': 'phoneNumber', 'ls-whatsapp': 'whatsAppNumber',
  'ls-address': 'companyAddress', 'ls-instagram': 'instagramUrl', 'ls-facebook': 'facebookUrl',
  'ls-tiktok': 'tikTokUrl', 'ls-pinterest': 'pinterestUrl', 'ls-map': 'mapEmbedUrl'
};

async function loadLandingSettings() {
  try {
    const s = await api('GET', '/api/admin/landing-settings') || {};
    for (const [id, key] of Object.entries(LANDING_FIELDS)) {
      const el = document.getElementById(id);
      if (el) el.value = s[key] || '';
    }
  } catch (e) { toast(e.message, 'error'); }
}

async function saveLandingSettings() {
  const body = {};
  for (const [id, key] of Object.entries(LANDING_FIELDS)) {
    body[key] = document.getElementById(id)?.value.trim() || null;
  }
  try {
    await api('PUT', '/api/admin/landing-settings', body);
    toast('Contact details saved', 'success');
  } catch (e) { toast(e.message, 'error'); }
}

