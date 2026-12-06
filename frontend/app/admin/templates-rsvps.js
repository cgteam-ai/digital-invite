// admin — templates-rsvps. Part of admin.html; the files load in order as classic scripts and share
// one global scope (inline onclick handlers call these functions by name).
// ════════════════════════════════════════════════════════
// TEMPLATES
// ════════════════════════════════════════════════════════
async function refreshTemplates() {
  try { templates = await api('GET', '/api/admin/templates'); renderTemplates(); }
  catch (e) { toast(e.message, 'error'); }
}

// Event categories offered in the filter. Any category present on a template is picked up
// automatically, so adding a new event type server-side needs no change here.
const EVENT_TYPES = ['Wedding', 'Engagement', 'Birthday', 'Baby Shower', 'Graduation', 'Corporate'];
let templateFilter = 'all';

function eventTypeOf(t) { return t.eventType || 'Wedding'; }

function setTemplateFilter(type) {
  templateFilter = type;
  renderTemplates();
}

function renderEventFilter() {
  const c = document.getElementById('eventFilter');
  if (!c) return;
  // Union of the known list and whatever the API actually returned, so custom categories show up.
  const present = new Set(templates.map(eventTypeOf));
  const types = [...new Set([...EVENT_TYPES.filter(t => present.has(t)), ...present])];
  const count = t => templates.filter(x => eventTypeOf(x) === t).length;
  c.innerHTML = [
    `<button class="chip ${templateFilter === 'all' ? 'active' : ''}" onclick="setTemplateFilter('all')">All <span>${templates.length}</span></button>`,
    ...types.map(t => `<button class="chip ${templateFilter === t ? 'active' : ''}" onclick="setTemplateFilter('${esc(t)}')">${esc(t)} <span>${count(t)}</span></button>`)
  ].join('');
}

function renderTemplates() {
  const c = document.getElementById('templateGrid');
  if (!c) return;
  renderEventFilter();
  const list = templates.filter(t => templateFilter === 'all' || eventTypeOf(t) === templateFilter);
  c.innerHTML = list.map(t => `
    <div class="template-card">
      <h3>${esc(t.name)}</h3>
      <div class="badges">
        <span class="badge badge-event">${esc(eventTypeOf(t))}</span>
        ${t.isBuiltin ? '<span class="badge">Built-in</span>' : '<span class="badge">Custom</span>'}
        <span class="badge">${countSections(t.data)} sections</span>
      </div>
      <p class="desc">${esc(t.description || '')}</p>
      <div class="row">
        <button class="btn btn-primary" onclick="newFromTemplate('${esc(t.id)}')">Use template</button>
        ${t.isBuiltin ? '' : `<button class="btn btn-danger" onclick="deleteTemplate('${esc(t.id)}')">Delete</button>`}
      </div>
    </div>`).join('') || `<div class="empty-state" style="grid-column:1/-1;">${templates.length ? 'No templates for this event type.' : 'No templates yet.'}</div>`;
}

// Display-only wording for an RSVP answer ("No" reads as "Declined"); stored values are unchanged.
function responseLabel(v) {
  const s = (v || '').toLowerCase();
  return s === 'yes' ? 'Accepted' : s === 'no' ? 'Declined' : (v || '—');
}

function countSections(d) {
  let n = 0;
  ['cover','countdown','locations','gifts','rsvp'].forEach(k => { if (d?.[k] && d[k].enabled !== false) n++; });
  n += (d?.customSections || []).filter(s => s.enabled !== false).length;
  return n;
}

async function newFromTemplate(id) {
  const tpl = templates.find(t => t.id === id);
  if (!tpl) return;
  const v = await UI.form({
    title: 'New invitation from ' + tpl.name,
    fields: [{ name: 'title', label: 'Title', required: true, placeholder: 'e.g. Charbel & Marianne', maxLength: 200 }],
    ok: 'Create invitation'
  });
  if (!v) return;
  const title = v.title;
  try {
    const data = clone(tpl.data);
    data.title = title;
    if (data.cover) data.cover.names = title;
    const res = await api('POST', '/api/admin/invitations', {
      title, slug: slugify(title), templateId: tpl.id,
      eventDate: data.countdown?.date || null, data
    });
    switchTab('invitations');
    await refreshInvitations();
    selectInvitation(res.id);
  } catch (e) { toast(e.message, 'error'); }
}

async function deleteTemplate(id) {
  if (!await UI.confirm({ title: 'Delete this template?', message: 'This cannot be undone.', ok: 'Delete template', danger: true })) return;
  try { await api('DELETE', `/api/admin/templates/${id}`); refreshTemplates(); toast('Deleted', 'success'); }
  catch (e) { toast(e.message, 'error'); }
}

// ════════════════════════════════════════════════════════
// RSVP TAB
// ════════════════════════════════════════════════════════
function populateRsvpSelect() {
  const sel = document.getElementById('rsvp-invitation-select');
  if (!sel) return;
  sel.innerHTML = '<option value="">— Select an invitation —</option>' +
    invitations.map(i => `<option value="${esc(i.id)}">${esc(i.title)} (${i.rsvpCount})</option>`).join('');
}

async function loadRsvps() {
  const id = document.getElementById('rsvp-invitation-select').value;
  const stats = document.getElementById('rsvp-stats');
  const list  = document.getElementById('rsvp-list');
  const exportBtn = document.getElementById('exportBtn');
  if (!id) { stats.innerHTML = ''; list.innerHTML = ''; exportBtn.style.display = 'none'; currentRsvps = []; return; }
  try {
    const rsvps = await api('GET', `/api/admin/invitations/${id}/rsvps`);
    currentRsvps = rsvps;
    exportBtn.style.display = rsvps.length ? '' : 'none';
    const yes = rsvps.filter(r => r.response === 'Yes');
    const no  = rsvps.filter(r => r.response === 'No');
    const seats = yes.reduce((s, r) => s + r.partySize, 0);

    stats.innerHTML = `
      <div class="stat-grid">
        <div class="stat-card"><div class="stat-num">${rsvps.length}</div><div class="stat-label">Total responses</div></div>
        <div class="stat-card"><div class="stat-num">${yes.length}</div><div class="stat-label">Attending</div></div>
        <div class="stat-card"><div class="stat-num">${no.length}</div><div class="stat-label">Declined</div></div>
        <div class="stat-card"><div class="stat-num">${seats}</div><div class="stat-label">Confirmed seats</div></div>
      </div>`;
    if (!rsvps.length) { list.innerHTML = '<div class="empty-state">No RSVPs yet.</div>'; return; }
    list.innerHTML = `
      <div class="table-wrap">
      <table class="rsvp-table">
        <thead><tr><th>When</th><th>Response</th><th>Party</th><th>Guests</th><th>Phone</th></tr></thead>
        <tbody>
          ${rsvps.map(r => `
            <tr>
              <td>${new Date(r.createdAt).toLocaleString()}</td>
              <td><span class="badge">${esc(responseLabel(r.response))}</span></td>
              <td>${r.partySize}</td>
              <td>${(r.guests || []).map(g => esc(g.fullName)).join(', ') || (r.contactName ? esc(r.contactName) : '—')}</td>
              <td>${esc(r.contactPhone || '—')}</td>
            </tr>`).join('')}
        </tbody>
      </table>
      </div>`;
  } catch (e) { toast(e.message, 'error'); }
}

function exportRsvpExcel() {
  if (!currentRsvps.length) return;
  const invTitle = document.getElementById('rsvp-invitation-select').selectedOptions[0]?.text || 'guests';
  const rows = [['Response', 'Party Size', 'Guests', 'Phone', 'Date']];
  currentRsvps.forEach(r => {
    rows.push([
      responseLabel(r.response),
      r.partySize,
      (r.guests || []).map(g => g.fullName).join(', ') || r.contactName || '',
      r.contactPhone || '',
      r.createdAt ? new Date(r.createdAt).toLocaleDateString() : ''
    ]);
  });
  const ws = XLSX.utils.aoa_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Guests');
  XLSX.writeFile(wb, `${invTitle.replace(/[^a-z0-9]/gi, '-')}-guests.xlsx`);
}

async function changeAdminPassword() {
  const cur  = document.getElementById('admin-cur-pw').value;
  const np   = document.getElementById('admin-new-pw').value;
  const conf = document.getElementById('admin-conf-pw').value;
  if (!cur)          { toast('Current password is required', 'error'); return; }
  if (np.length < 8) { toast('New password must be at least 8 characters', 'error'); return; }
  if (np !== conf)   { toast('Passwords do not match', 'error'); return; }
  try {
    const res = await api('POST', '/api/auth/admin/change-password', { currentPassword: cur, newPassword: np });
    // Changing the password ends every earlier session; the server sets a fresh session cookie.
    toast('Password updated', 'success');
    document.getElementById('admin-cur-pw').value = '';
    document.getElementById('admin-new-pw').value = '';
    document.getElementById('admin-conf-pw').value = '';
  } catch (e) { toast(e.message, 'error'); }
}

async function changeAdminEmail() {
  const pw    = document.getElementById('admin-email-pw').value;
  const email = document.getElementById('admin-new-email').value.trim();
  if (!pw)    { toast('Current password is required', 'error'); return; }
  if (!email) { toast('New email is required', 'error'); return; }
  try {
    const res = await api('POST', '/api/auth/admin/change-email', { currentPassword: pw, newEmail: email });
    // Nothing changes until the new address confirms it from the link we just emailed.
    toast(`We sent a confirmation link to ${res && res.sentTo || email}. Your email changes when you open it.`, 'success');
    document.getElementById('admin-email-pw').value = '';
    document.getElementById('admin-new-email').value = '';
  } catch (e) { toast(e.message, 'error'); }
}

