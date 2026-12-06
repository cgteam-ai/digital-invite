// dashboard — guests. Part of dashboard.html; the files load in order as classic scripts and share
// one global scope (inline onclick handlers call these functions by name).
'use strict';

// ══════════════════════════════════════════════════════════════════
// GUEST LIST MANAGEMENT
// ══════════════════════════════════════════════════════════════════
let allGuests = [];
let guestListLoaded = false;
let glSort = { key: 'name', dir: 1 };
/** From the dashboard summary — whether a Super Admin turned seating on for this invitation. */
let seatingEnabledForInvitation = false;
/** The invitation's own "max attendees per RSVP", which caps every guest's allowance. */
let invMaxAttendees = 0;

// Personal link now carries the guest's NAME as a slug: /invite/charbel-nahhas
// (falls back to the legacy token only if a slug hasn't been assigned yet).
const guestLink = g => `${window.location.origin}/invite/${g.slug || g.token}`;
// Display-only wording: the stored value stays "NotAccepted" (used internally and by the API).
const statusLabel = s => s === 'NotAccepted' ? 'Declined' : s;

async function loadGuestList() {
  try {
    // The seating plan is fetched alongside the guests because the Table column and the
    // per-person editor live on this row now — the couple should never change tab to seat someone.
    const [guests, plan] = await Promise.all([
      api('GET', '/api/client/guests'),
      seatingEnabledForInvitation ? api('GET', '/api/client/seating').catch(() => null) : Promise.resolve(null)
    ]);
    allGuests = guests || [];
    if (plan) seatPlan = plan;
    guestListLoaded = true;
    renderGuestList();
  } catch (e) { toast(e.message, 'err'); }
}

function sortGuestList(key) {
  if (glSort.key === key) glSort.dir = -glSort.dir;
  else glSort = { key, dir: 1 };
  renderGuestList();
}

function renderGuestList() {
  const q = (document.getElementById('glSearch').value || '').toLowerCase();
  const rows = allGuests
    .filter(g => !q || g.name.toLowerCase().includes(q))
    .sort((a, b) => {
      const va = a[glSort.key], vb = b[glSort.key];
      const cmp = typeof va === 'number' ? va - vb : String(va).localeCompare(String(vb));
      return cmp * glSort.dir;
    });

  const body = document.getElementById('glBody');
  document.getElementById('glEmpty').classList.toggle('hidden', allGuests.length > 0);

  const seating = seatingOn();
  document.getElementById('glTableHead').classList.toggle('hidden', !seating);
  // The expanded seat editor is a full-width row beneath its guest, so its colspan has to track
  // whether the Table column is present.
  const colCount = seating ? 7 : 6;
  const maxCap = invMaxAttendees || 100;

  body.innerHTML = rows.map(g => {
    const link = guestLink(g);
    const badge = g.status === 'Accepted' ? 'badge-yes' : g.status === 'NotAccepted' ? 'badge-no' : 'badge-pending';
    const seats = seating ? seatsFor(g.id) : [];
    // The caret belongs beside the NAME, not in the Table column: it discloses this guest's
    // party, and a disclosure control floating mid-row reads as unrelated to either neighbour.
    const canExpand = seating && seats.length > 1;
    return `<tr data-gid="${escHtml(g.id)}">
      <td data-label="Name">
        <div class="gl-namecell">
          ${canExpand
            ? `<button class="seat-caret ${seatOpen.has(g.id) ? 'open' : ''}" data-act="toggle"
                       aria-expanded="${seatOpen.has(g.id) ? 'true' : 'false'}"
                       title="Name each person in this party and seat them separately">&#9656;</button>`
            : '<span class="seat-caret-spacer"></span>'}
          <input class="gl-input gl-name" value="${escHtml(g.name)}" aria-label="Guest name" oninput="markGuestDirty('${g.id}')">
        </div>
      </td>
      <!-- Rows created before the invitation cap was enforced can still hold a larger number.
           The server now refuses to save them, so flag it here rather than letting the couple
           hit an error with no idea which row caused it. -->
      <td data-label="Max"><input class="gl-input gl-max ${g.maxAttendees > maxCap ? 'over-cap' : ''}" type="number"
                 min="1" max="${maxCap}" value="${g.maxAttendees}" aria-label="Maximum attendees"
                 ${g.maxAttendees > maxCap ? `title="Over the invitation limit of ${maxCap} — lower it to save this guest"` : ''}
                 oninput="markGuestDirty('${g.id}')"></td>
      <td class="gl-selected" data-label="Selected">${g.selectedAttendees}</td>
      <td data-label="RSVP"><span class="badge ${badge}">${escHtml(statusLabel(g.status))}</span></td>
      ${seating ? `<td class="gl-tablecell" data-label="Table">${tableCellHtml(g, seats)}</td>` : ''}
      <td class="gl-linkcell" data-label="Link"><input class="gl-link" readonly value="${escHtml(link)}" aria-label="Invitation link" onclick="this.select()"></td>
      <!-- Five buttons at .64rem wrapped into a cramped 2x2 block. They are now one row of
           equal-sized targets (36px minimum, so they are tappable), with Save appearing inline
           only when the row is dirty. -->
      <td data-label="Actions">
        <div class="gl-actions">
          <button class="gl-act save gl-save" style="display:none" onclick="saveGuest('${g.id}')" title="Save changes">Save</button>
          <button class="gl-act" onclick="copyLink(this,'${escHtml(link)}')" title="Copy invitation link">Copy</button>
          <button class="gl-act" onclick="window.open('${escHtml(link)}','_blank')" title="Open invitation">Open</button>
          <button class="gl-act icon" onclick="regenGuestLink('${g.id}')" title="Issue a new link; the old one stops working" aria-label="Regenerate link">&#8635;</button>
          <button class="gl-act icon danger" onclick="deleteGuest('${g.id}')" title="Delete guest" aria-label="Delete guest">&#10005;</button>
        </div>
      </td>
    </tr>${seating && seats.length > 1 ? seatEditorRowHtml(g, seats, colCount) : ''}`;
  }).join('');
}

/** Seats for one guest from the cached plan; empty when seating is off or they have not accepted. */
function seatsFor(guestId) {
  if (!seatPlan || !seatPlan.enabled) return [];
  const g = (seatPlan.guests || []).find(x => x.guestId === guestId);
  return g ? g.seats : [];
}

function seatingOn() {
  return !!(seatPlan && seatPlan.enabled);
}

/** The Table cell: just the party-wide dropdown. The caret lives beside the name. */
function tableCellHtml(g, seats) {
  if (!seats.length) {
    return '<span class="gl-table-na" title="Only guests who accepted can be seated">—</span>';
  }
  if (!seatPlan.tableCount) {
    return '<span class="gl-table-na">Set tables first</span>';
  }
  // Normalise to null first: the API omits a null tableNumber entirely (WhenWritingNull), so an
  // unseated seat arrives as undefined — which is also the value used to mean "mixed".
  const distinct = [...new Set(seats.map(s => s.tableNumber == null ? null : s.tableNumber))];
  const common = distinct.length === 1 ? distinct[0] : undefined;

  return `<select class="seat-select ${common === null ? 'unseated' : ''}" data-act="party"
            aria-label="Table for ${escHtml(g.name)}">
      ${common === undefined ? '<option value="__mixed" selected>Mixed</option>' : ''}
      ${tableOptions(common === undefined ? -1 : common)}
    </select>`;
}

/** The expandable row: one line per person, with an editable name and its own table. */
function seatEditorRowHtml(g, seats, colCount) {
  const rows = seats.map(s => {
    const nameCell = s.seatIndex === 1
      ? `<span class="seat-locked">${escHtml(g.name)} <span style="opacity:.5">(from the guest list)</span></span>`
      : `<input class="seat-label" data-act="label" placeholder="Guest ${s.seatIndex} (optional)"
                value="${escHtml(s.label || '')}" maxlength="256" aria-label="Name of guest ${s.seatIndex}">`;
    return `<div class="seat-row" data-seat="${s.seatIndex}">
      <span class="seat-row-idx">Person ${s.seatIndex}</span>
      ${nameCell}
      <select class="seat-select ${s.tableNumber == null ? 'unseated' : ''}" data-act="seat"
              aria-label="Table for person ${s.seatIndex}">${tableOptions(s.tableNumber)}</select>
    </div>`;
  }).join('');

  return `<tr class="gl-seats-row" data-gid="${escHtml(g.id)}" ${seatOpen.has(g.id) ? '' : 'hidden'}>
    <td colspan="${colCount}">
      <div class="seat-body">
        ${rows}
        <p class="seat-hint">Leave a name blank and guests see &ldquo;Guest of ${escHtml(g.name)}&rdquo;.
           Give people different tables to split the party.</p>
      </div>
    </td>
  </tr>`;
}

function markGuestDirty(id) {
  const tr = document.querySelector(`tr[data-gid="${id}"]`);
  if (tr) tr.querySelector('.gl-save').style.display = '';
}

async function saveGuest(id) {
  const tr = document.querySelector(`tr[data-gid="${id}"]`);
  const name = tr.querySelector('.gl-name').value.trim();
  const max  = parseInt(tr.querySelector('.gl-max').value);
  if (!name) return toast('Name is required', 'error');
  if (!max || max < 1) return toast('Max attendees must be at least 1', 'error');
  try {
    const updated = await api('PUT', `/api/client/guests/${id}`, { name, maxAttendees: max });
    const i = allGuests.findIndex(g => g.id === id);
    if (i >= 0) allGuests[i] = updated;
    renderGuestList();
    toast('Guest saved', 'success');
  } catch (e) { toast(e.message, 'error'); }
}

async function deleteGuest(id) {
  const g = allGuests.find(x => x.id === id);
  if (!await UI.confirm({
    title: 'Delete guest?',
    message: `${g ? g.name : 'This guest'} will be removed and their invitation link will stop working.`,
    ok: 'Delete guest', danger: true
  })) return;
  try {
    await api('DELETE', `/api/client/guests/${id}`);
    allGuests = allGuests.filter(x => x.id !== id);
    renderGuestList();
    toast('Guest deleted', 'success');
  } catch (e) { toast(e.message, 'error'); }
}

async function regenGuestLink(id) {
  if (!await UI.confirm({
    title: 'Generate a new link?',
    message: 'The link you already shared with this guest will stop working.',
    ok: 'Generate new link'
  })) return;
  try {
    const updated = await api('POST', `/api/client/guests/${id}/regenerate-link`);
    const i = allGuests.findIndex(g => g.id === id);
    if (i >= 0) allGuests[i] = updated;
    renderGuestList();
    toast('New link generated', 'success');
  } catch (e) { toast(e.message, 'error'); }
}

async function addGuestPrompt() {
  // The per-guest allowance can never exceed the invitation's own cap (the server enforces it too).
  const cap = invMaxAttendees > 0 ? invMaxAttendees : 50;
  const v = await UI.form({
    title: 'Add a guest',
    message: 'They get their own invitation link, greeting them by name.',
    fields: [
      { name: 'name', label: 'Guest name', required: true, placeholder: 'e.g. Maya & Karim Haddad', maxLength: 200 },
      { name: 'max', label: 'Maximum attendees', type: 'number', min: 1, max: cap, value: String(Math.min(2, cap)), required: true }
    ],
    ok: 'Add guest'
  });
  if (!v) return;
  try {
    const created = await api('POST', '/api/client/guests', { name: v.name, maxAttendees: v.max });
    allGuests.push(created);
    renderGuestList();
    toast('Guest added', 'success');
  } catch (e) { toast(e.message, 'error'); }
}

// ── Excel import ─────────────────────────────────────────────────
function importGuestsFile(input) {
  const file = input.files && input.files[0];
  input.value = '';           // allow re-selecting the same file
  if (!file) return;

  const reader = new FileReader();
  reader.onload = async e => {
    let rows;
    try {
      const wb = XLSX.read(e.target.result, { type: 'array' });
      const sheet = wb.Sheets[wb.SheetNames[0]];
      // header:1 → array-of-arrays, keeps original row numbers for error reporting
      rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: null });
    } catch {
      return toast('Could not read the file. Use .xlsx or .csv.', 'error');
    }
    if (!rows.length) return toast('The file is empty.', 'error');

    // Detect a header row ("name" + "max…" style headings) and skip it
    const first = (rows[0] || []).map(c => String(c == null ? '' : c).toLowerCase());
    const hasHeader = first.some(c => c.includes('name')) &&
                      first.some(c => c.includes('max') || c.includes('attend'));
    const start = hasHeader ? 1 : 0;

    const payload = [];
    for (let i = start; i < rows.length; i++) {
      const r = rows[i] || [];
      if (r.every(c => c == null || String(c).trim() === '')) continue;   // skip blank rows
      const name = r[0] == null ? null : String(r[0]).trim();
      const rawMax = r[1];
      const max = (rawMax == null || String(rawMax).trim() === '' || isNaN(Number(rawMax)))
        ? null : Math.floor(Number(rawMax));
      payload.push({ row: i + 1, name, maxAttendees: max });
    }
    if (!payload.length) return toast('No data rows found in the file.', 'error');

    try {
      const result = await api('POST', '/api/client/guests/import', { rows: payload });
      showImportSummary(result);
      await loadGuestList();
    } catch (err) { toast(err.message, 'error'); }
  };
  reader.readAsArrayBuffer(file);
}

function showImportSummary(res) {
  const el = document.getElementById('glImportSummary');
  const failures = (res.failed || []).map(f =>
    `<li>Row ${f.row}: ${escHtml(f.reason)}</li>`).join('');
  el.innerHTML = `
    <div style="border:1px solid var(--border);border-radius:8px;padding:1rem 1.2rem;background:rgba(255,255,255,.02);">
      <strong style="font-size:.85rem;">Import summary</strong>
      <p style="font-size:.8rem;margin-top:.4rem;">
        <span style="color:var(--success)">${res.created} imported</span> ·
        <span style="color:var(--gold-light,#e8d5b0)">${res.updated} updated</span> ·
        <span style="color:${(res.failed||[]).length ? 'var(--danger)' : 'var(--muted)'}">${(res.failed||[]).length} failed</span>
      </p>
      ${failures ? `<ul style="font-size:.76rem;color:var(--danger);margin:.5rem 0 0 1.1rem;">${failures}</ul>` : ''}
    </div>`;
  el.style.display = '';
}

// ── Excel export ─────────────────────────────────────────────────
async function exportGuestList() {
  try { await loadGuestList(); } catch { /* export what we have */ }
  if (!allGuests.length) return toast('No guests to export', 'err');

  // Tables are only meaningful when the feature is on, so the column appears only then — an
  // always-present empty "Tables" column would just be noise for everyone else. The plan is
  // fetched if the couple has not opened the Seating tab in this session.
  let seatsByGuest = null;
  if (seatingAvailable()) {
    try {
      if (!seatPlan) seatPlan = await api('GET', '/api/client/seating');
      if (seatPlan.enabled) {
        seatsByGuest = new Map(seatPlan.guests.map(g => [g.guestId, g.seats]));
      }
    } catch { /* fall back to exporting without tables rather than failing the export */ }
  }

  const header = ['Name', 'Maximum Allowed Attendees', 'Personalized Invitation Link',
                  'Selected Attendees', 'RSVP Status'];
  if (seatsByGuest) header.push('Tables', 'Seat Names');

  const rows = [header];
  allGuests.forEach(g => {
    const row = [g.name, g.maxAttendees, guestLink(g), g.selectedAttendees, statusLabel(g.status)];
    if (seatsByGuest) {
      const seats = seatsByGuest.get(g.id) || [];
      // A party split across tables reads as "3, 7" rather than a single number, so the venue
      // can see the split without opening the dashboard.
      const tables = [...new Set(seats.map(s => s.tableNumber).filter(t => t != null))].sort((a, b) => a - b);
      row.push(tables.length ? tables.join(', ') : (seats.length ? 'Not seated' : ''));
      row.push(seats.map(s => s.seatIndex === 1 ? g.name : (s.label || 'Guest ' + s.seatIndex)).join(', '));
    }
    rows.push(row);
  });

  const ws = XLSX.utils.aoa_to_sheet(rows);
  ws['!cols'] = [{ wch: 28 }, { wch: 12 }, { wch: 60 }, { wch: 10 }, { wch: 14 }];
  if (seatsByGuest) ws['!cols'].push({ wch: 14 }, { wch: 40 });
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Guest List');
  // Distinct from the RSVP export, which also wrote guest-list.xlsx and silently overwrote this.
  XLSX.writeFile(wb, 'guest-list.xlsx');
}

// Slug of the currently loaded invitation (used by the generic link).
let currentSlug = null;

// ── Copy link ────────────────────────────────────────────────────
function copyLink(btn, url) {
  navigator.clipboard?.writeText(url).then(() => {
    const orig = btn.textContent;
    btn.textContent = 'Copied ✓';
    setTimeout(() => btn.textContent = orig, 1500);
  });
}

// ── Excel export ─────────────────────────────────────────────────
function exportGuestsExcel() {
  if (!allRsvps.length) return;
  const rows = [['Guests', 'Response', 'Party Size', 'Phone', 'Date']];
  allRsvps.forEach(r => {
    rows.push([
      rsvpDisplayName(r) || '—',
      responseLabel(r.response),
      r.partySize ?? 0,
      r.contactPhone || '',
      r.createdAt ? new Date(r.createdAt).toLocaleDateString() : ''
    ]);
  });
  const ws = XLSX.utils.aoa_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Guests');
  // rsvp-responses, not guest-list: this and exportGuestList both wrote guest-list.xlsx, so
  // whichever ran second silently replaced the other in the downloads folder.
  XLSX.writeFile(wb, 'rsvp-responses.xlsx');
}

// ── Account: change password ─────────────────────────────────────
async function changeMyPassword() {
  const cur  = document.getElementById('acc-cur-pw').value;
  const np   = document.getElementById('acc-new-pw').value;
  const conf = document.getElementById('acc-conf-pw').value;
  if (!cur)          { toast('Current password is required.', 'err'); return; }
  if (np.length < 8) { toast('New password must be at least 8 characters.', 'err'); return; }
  if (np !== conf)   { toast('Passwords do not match.', 'err'); return; }
  try {
    const res = await api('POST', '/api/auth/client/change-password', { currentPassword: cur, newPassword: np });
    // Changing the password ends every earlier session; the server sets a fresh session cookie.
    toast('Password updated.', 'ok');
    ['acc-cur-pw','acc-new-pw','acc-conf-pw'].forEach(id => document.getElementById(id).value = '');
  } catch (e) { toast(e.message, 'err'); }
}

// ── Account: change email ────────────────────────────────────────
async function changeMyEmail() {
  const pw    = document.getElementById('acc-email-pw').value;
  const email = document.getElementById('acc-new-email').value.trim();
  if (!pw)    { toast('Current password is required.', 'err'); return; }
  if (!email) { toast('New email is required.', 'err'); return; }
  try {
    const res = await api('POST', '/api/auth/client/change-email', { currentPassword: pw, newEmail: email });
    // Nothing changes until the new address confirms it from the link we just emailed.
    toast(`We sent a confirmation link to ${res && res.sentTo || email}. Your email changes when you open it.`, 'ok');
    document.getElementById('acc-email-pw').value = '';
    document.getElementById('acc-new-email').value = '';
  } catch (e) { toast(e.message, 'err'); }
}

// ── Helpers ──────────────────────────────────────────────────────
function escHtml(s) {
  return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

function toast(msg, type) {
  const el = document.createElement('div');
  el.className = 'toast-msg' + (type ? ' ' + type : '');
  el.textContent = msg;
  document.getElementById('toast').appendChild(el);
  requestAnimationFrame(() => { requestAnimationFrame(() => el.classList.add('in')); });
  setTimeout(() => {
    el.classList.remove('in');
    setTimeout(() => el.remove(), 400);
  }, 3800);
}

