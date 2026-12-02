// admin — activity. The team change log (GET /api/admin/audit): who did what, when, from where.
// Kept for 12 months by the server, as the privacy policy says.

const ACTIVITY_LABELS = {
  'admin.login': 'Signed in',
  'admin.login_failed': 'Failed sign-in',
  'admin.password_change': 'Changed own password',
  'admin.email_change_requested': 'Asked to change own email',
  'admin.email_change': 'Changed own email (confirmed)',
  'invitation.create': 'Created invitation',
  'invitation.update': 'Edited invitation',
  'invitation.publish': 'Published invitation',
  'invitation.unpublish': 'Unpublished invitation',
  'invitation.delete': 'Deleted invitation',
  'client.create': 'Created couple login',
  'client.credentials': 'Changed couple login',
  'template.create': 'Created template',
  'template.update': 'Edited template',
  'template.delete': 'Deleted template',
  'landing.update': 'Edited landing page contacts',
  'media.upload': 'Uploaded media',
  'media.delete': 'Deleted media'
};

// A short, readable version of the stored details: "slug: x · title: y".
function activityDetails(json) {
  if (!json) return '';
  try {
    return Object.entries(JSON.parse(json))
      .filter(([, v]) => v !== null && v !== '' && v !== false)
      .map(([k, v]) => v === true ? k : `${k}: ${v}`)
      .join(' · ');
  } catch { return json; }
}

async function loadActivity() {
  const box = document.getElementById('activityList');
  const sel = document.getElementById('activityFilter');
  // Offer the invitations already loaded for the Invitations tab as filters.
  if (sel && sel.options.length <= 1) {
    sel.innerHTML = '<option value="">All activity</option>' +
      invitations.map(i => `<option value="${esc(i.id)}">${esc(i.title)}</option>`).join('');
  }
  box.innerHTML = '<p style="color:var(--muted)">Loading…</p>';
  try {
    const q = sel && sel.value ? `?invitationId=${encodeURIComponent(sel.value)}` : '';
    const rows = await api('GET', `/api/admin/audit${q}`);
    if (!rows || !rows.length) { box.innerHTML = '<div class="empty-state">No activity yet.</div>'; return; }
    box.innerHTML = `<table class="activity-table">
      <thead><tr><th>When</th><th>Who</th><th>What</th><th>Invitation</th><th>Details</th><th>IP</th></tr></thead>
      <tbody>${rows.map(r => `<tr${r.action === 'admin.login_failed' ? ' class="activity-warn"' : ''}>
        <td>${esc(new Date(r.createdAt).toLocaleString())}</td>
        <td>${esc(r.adminName || r.adminEmail || '—')}</td>
        <td>${esc(ACTIVITY_LABELS[r.action] || r.action)}</td>
        <td>${esc(r.invitationTitle || '')}</td>
        <td class="activity-details">${esc(activityDetails(r.details))}</td>
        <td>${esc(r.ipAddress || '')}</td>
      </tr>`).join('')}</tbody></table>`;
  } catch (e) {
    box.innerHTML = `<p style="color:var(--danger, #c0392b)">${esc(e.message)}</p>`;
  }
}
