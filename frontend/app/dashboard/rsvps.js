// dashboard — rsvps. Part of dashboard.html; the files load in order as classic scripts and share
// one global scope (inline onclick handlers call these functions by name).
'use strict';

// ── Table ────────────────────────────────────────────────────────
function setFilter(f, el) {
  currentFilter = f;
  document.querySelectorAll('.filter-tab').forEach(t => t.classList.remove('active'));
  el.classList.add('active');
  renderTable();
}

// Display name(s) for an RSVP row. Accepts bring per-attendee rows; declines bring none,
// so we fall back to the contact name the guest submitted (or their guest-list name).
// This is why a declined RSVP must never render as "—" when a name is on record.
function rsvpNames(r) {
  return (r.guests || []).map(g => g.fullName).filter(Boolean);
}
// Display-only wording for an RSVP answer ("No" reads as "Declined"); stored values are unchanged.
function responseLabel(v) {
  const s = (v || '').toLowerCase();
  return s === 'yes' ? 'Accepted' : s === 'no' ? 'Declined' : (v || '—');
}

function rsvpDisplayName(r) {
  const names = rsvpNames(r);
  if (names.length) return names.join(', ');
  return (r.contactName || '').trim();
}

function renderTable() {
  const q = (document.getElementById('searchInput').value || '').toLowerCase().trim();
  let rows = allRsvps;

  if (currentFilter !== 'all')
    rows = rows.filter(r => r.response?.toLowerCase() === currentFilter);

  if (q)
    rows = rows.filter(r => {
      const names = rsvpDisplayName(r);
      return names.toLowerCase().includes(q) ||
             (r.contactPhone || '').toLowerCase().includes(q);
    });

  const tbody = document.getElementById('rsvpBody');
  const empty = document.getElementById('emptyState');

  if (rows.length === 0) {
    tbody.innerHTML = '';
    empty.classList.remove('hidden');
    return;
  }
  empty.classList.add('hidden');

  tbody.innerHTML = rows.map(r => {
    const resp = (r.response || '').toLowerCase();
    const badgeCls = resp === 'yes' ? 'badge-yes' : 'badge-no';
    const date = r.createdAt ? new Date(r.createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '—';
    const names = rsvpNames(r);
    const guestNames = names.length
      ? names.map(n => `<div class="guest-row">• ${escHtml(n)}</div>`).join('')
      : (r.contactName ? `<div class="guest-row">${escHtml(r.contactName)}</div>` : '');

    return `<tr>
      <td data-label="Guests">
        ${guestNames || '<span style="color:var(--muted)">—</span>'}
      </td>
      <td data-label="Response"><span class="badge ${badgeCls}">${escHtml(responseLabel(r.response))}</span></td>
      <td data-label="Party" style="color:var(--muted)">${r.partySize ?? '—'}</td>
      <td data-label="Phone" style="font-size:.78rem;color:var(--muted)">${escHtml(r.contactPhone || '—')}</td>
      <td data-label="Date" style="white-space:nowrap;color:var(--muted);font-size:.75rem">${date}</td>
    </tr>`;
  }).join('');
}

// ── Tab switching ────────────────────────────────────────────────
function switchTab(tab, el) {
  document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
  el.classList.add('active');
  // Data-driven rather than one hardcoded line per panel, so adding a tab is one list entry.
  ['guests', 'guestlist', 'seating', 'edit', 'account'].forEach(t => {
    const panel = document.getElementById('tab-' + t);
    if (panel) panel.style.display = t === tab ? '' : 'none';
  });
  // Replies arrive while the dashboard is open: refetch them each time the couple comes back here.
  if (tab === 'guests') loadDashboard();
  if (tab === 'edit' && !invEditData) loadEditForm();
  if (tab === 'guestlist' && !guestListLoaded) loadGuestList();
  if (tab === 'seating') loadSeating();
}


// Coming back to the browser tab (e.g. after sharing a link on WhatsApp) shows the latest replies.
document.addEventListener('visibilitychange', () => {
  const panel = document.getElementById('tab-guests');
  if (document.visibilityState === 'visible' && panel && panel.style.display !== 'none'
      && document.getElementById('app').classList.contains('visible')) loadDashboard();
});
