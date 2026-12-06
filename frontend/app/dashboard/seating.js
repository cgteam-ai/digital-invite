// dashboard — seating. Part of dashboard.html; the files load in order as classic scripts and share
// one global scope (inline onclick handlers call these functions by name).
'use strict';

// ══ SEATING ═══════════════════════════════════════════════════════════════════
// One seat = one person. Seat 1 is the guest named on the list; seats 2..N are their party, who
// exist nowhere else in the data, so the couple can name them here or leave the placeholder.

let seatPlan = null;          // last SeatingPlanDto from the server

/** Whether this invitation has seating switched on, per the dashboard summary. */
function seatingAvailable() {
  const btn = document.getElementById('seatingTabBtn');
  return !!btn && !btn.classList.contains('hidden');
}
const seatOpen = new Set();   // guestIds whose party panel is expanded, kept across re-renders
const seatDirty = new Set();  // guestIds with an unsaved typed name

async function loadSeating() {
  try {
    seatPlan = await api('GET', '/api/client/seating');
  } catch (e) { toast(e.message, 'err'); return; }

  // A Super Admin owns the switch; if it is off the tab should not be reachable at all.
  if (!seatPlan.enabled) {
    document.getElementById('seatingTabBtn').classList.add('hidden');
    toast('Seating is not enabled for this invitation', 'err');
    return;
  }

  document.getElementById('seatTableCount').value = seatPlan.tableCount;
  renderSeatingLink();
  renderSeatingProgress();
  renderTableFilterOptions();
  renderSeatingTables();
  renderSeatWarning();
  mapLoadFromPlan();
}

function seatingUrl() {
  return window.location.origin + '/seating/' + seatPlan.seatingToken;
}

function renderSeatingLink() {
  document.getElementById('seatUrl').value = seatingUrl();
  const box = document.getElementById('seatQrBox');
  box.innerHTML = '';
  if (typeof QRCode === 'undefined') {
    box.innerHTML = '<p style="color:#333;font-size:.7rem;padding:1rem;max-width:180px;">QR library did not load. The link beside this box still works.</p>';
    return;
  }
  // correctLevel H: the card gets handled, propped against things and photographed at an angle,
  // so favour error tolerance over a smaller symbol.
  new QRCode(box, {
    text: seatingUrl(), width: 180, height: 180,
    colorDark: '#000000', colorLight: '#ffffff',
    correctLevel: QRCode.CorrectLevel.H
  });
}

function openSeatingLink() { window.open(seatingUrl(), '_blank', 'noopener'); }

function downloadSeatingQr() {
  // qrcodejs renders BOTH a hidden <canvas> and a visible <img> whose src is already a PNG data
  // URL. Prefer the img: it is the thing on screen, so what downloads is provably what the
  // couple is looking at, and it does not depend on a hidden canvas keeping its bitmap.
  const img = document.querySelector('#seatQrBox img');
  const canvas = document.querySelector('#seatQrBox canvas');
  let href = null;
  if (img && img.src.startsWith('data:image')) href = img.src;
  else if (canvas) { try { href = canvas.toDataURL('image/png'); } catch { /* fall through */ } }
  if (!href) { toast('QR code is not ready yet', 'err'); return; }

  const a = document.createElement('a');
  a.href = href;
  a.download = 'find-my-table-qr.png';
  a.click();
}

async function regenerateSeatingLink() {
  if (!await UI.confirm({
    title: 'Regenerate the link?',
    message: 'Every printed copy of the current QR code stops working immediately.',
    ok: 'Regenerate', danger: true
  })) return;
  try {
    const res = await api('POST', '/api/client/seating/regenerate-link');
    seatPlan.seatingToken = res.seatingToken;
    renderSeatingLink();
    toast('New link generated - reprint the code', 'ok');
  } catch (e) { toast(e.message, 'err'); }
}

function renderSeatWarning() {
  const el = document.getElementById('seatWarn');
  const bits = [];
  if (seatPlan.tableCount === 0) {
    bits.push('Set the number of tables before you can assign anyone.');
  }
  const unseated = seatPlan.totalSeats - seatPlan.seatedCount;
  if (seatPlan.tableCount > 0 && unseated > 0) {
    bits.push(unseated + (unseated === 1 ? ' person has' : ' people have') + ' no table yet.');
  }
  const n = seatPlan.unlistedRsvpCount;
  if (n > 0) {
    bits.push(n + ' accepted RSVP' + (n === 1 ? '' : 's') + ' ' + (n === 1 ? 'is' : 'are')
      + ' not on your guest list, so they cannot be seated. Add them in Guest List to include them.');
  }
  el.innerHTML = bits.map(b => escHtml(b)).join('<br>');
  el.classList.toggle('hidden', bits.length === 0);
}

/** Options 1..tableCount plus "Not seated". Shared by every seat dropdown. */
function tableOptions(selected) {
  let html = '<option value=""' + (selected == null ? ' selected' : '') + '>Not seated</option>';
  for (let t = 1; t <= seatPlan.tableCount; t++) {
    html += '<option value="' + t + '"' + (selected === t ? ' selected' : '') + '>Table ' + t + '</option>';
  }
  return html;
}

function acceptedGuests() {
  return (seatPlan.guests || []).filter(g => g.status === 'Accepted' && g.seats.length > 0);
}

/** Progress readout in the Seating tab header. The guest rows themselves live in Guest List. */
function renderSeatingProgress() {
  const el = document.getElementById('seatProgress');
  if (!el || !seatPlan) return;
  el.innerHTML = '<strong>' + seatPlan.seatedCount + '</strong> of <strong>'
    + seatPlan.totalSeats + '</strong> seated';
}
// Delegated listeners for the seating controls, which now live on the GUEST LIST rows. No inline
// handlers at all, which is what keeps a name like O&rsquo;Brien from breaking a row.
document.addEventListener('click', ev => {
  const caret = ev.target.closest('#glBody .seat-caret');
  if (!caret) return;
  const tr = caret.closest('tr[data-gid]');
  const gid = tr.dataset.gid;
  // The editor is a sibling <tr>, not a child — a table row cannot contain another row.
  const editor = document.querySelector('#glBody tr.gl-seats-row[data-gid="' + CSS.escape(gid) + '"]');
  if (!editor) return;
  const nowOpen = editor.hidden;
  editor.hidden = !nowOpen;
  caret.classList.toggle('open', nowOpen);
  caret.setAttribute('aria-expanded', nowOpen ? 'true' : 'false');
  if (nowOpen) seatOpen.add(gid); else seatOpen.delete(gid);
});

document.addEventListener('change', ev => {
  const sel = ev.target.closest('#glBody [data-act="seat"], #glBody [data-act="party"]');
  if (!sel) return;
  const gid = sel.closest('tr[data-gid]').dataset.gid;
  if (sel.dataset.act === 'party') {
    // The Mixed sentinel is a label, not a destination - picking it should do nothing.
    if (sel.value === '__mixed') return;
    assignWholeParty(gid, sel.value === '' ? null : parseInt(sel.value, 10));
  } else {
    saveGuestSeats(gid);
  }
});

document.addEventListener('input', ev => {
  const inp = ev.target.closest('#glBody [data-act="label"]');
  if (!inp) return;
  seatDirty.add(inp.closest('tr[data-gid]').dataset.gid);
});

// A typed name saves on blur, not per keystroke - one request per edit rather than per letter.
document.addEventListener('focusout', ev => {
  const inp = ev.target.closest('#glBody [data-act="label"]');
  if (!inp) return;
  const gid = inp.closest('tr[data-gid]').dataset.gid;
  if (seatDirty.has(gid)) { seatDirty.delete(gid); saveGuestSeats(gid); }
});

function readSeatsFrom(editorRow) {
  return [...editorRow.querySelectorAll('.seat-row')].map(row => {
    const label = row.querySelector('[data-act="label"]');
    const sel = row.querySelector('[data-act="seat"]');
    return {
      seatIndex: parseInt(row.dataset.seat, 10),
      label: label ? (label.value.trim() || null) : null,
      tableNumber: sel.value === '' ? null : parseInt(sel.value, 10)
    };
  });
}

async function saveGuestSeats(guestId) {
  const editor = document.querySelector('#glBody tr.gl-seats-row[data-gid="' + CSS.escape(guestId) + '"]');
  // A guest attending alone has no editor row; their single seat is driven by the party dropdown,
  // which routes through assignWholeParty instead.
  if (!editor) return;
  try {
    const updated = await api('PUT', '/api/client/seating/guests/' + guestId, { seats: readSeatsFrom(editor) });
    const i = seatPlan.guests.findIndex(g => g.guestId === guestId);
    if (i >= 0) seatPlan.guests[i] = updated;
    afterSeatChange();
  } catch (e) {
    toast(e.message, 'err');
    loadGuestList();   // the server rejected it, so resync rather than leave the UI lying
  }
}

async function assignWholeParty(guestId, tableNumber) {
  try {
    await api('POST', '/api/client/seating/assign-party', { guestId: guestId, tableNumber: tableNumber });
    const g = seatPlan.guests.find(x => x.guestId === guestId);
    if (g) g.seats.forEach(s => { s.tableNumber = tableNumber; });
    afterSeatChange();
  } catch (e) { toast(e.message, 'err'); loadGuestList(); }
}

function afterSeatChange() {
  const gs = acceptedGuests();
  seatPlan.totalSeats = gs.reduce((n, g) => n + g.seats.length, 0);
  seatPlan.seatedCount = gs.reduce((n, g) => n + g.seats.filter(s => s.tableNumber != null).length, 0);
  // The controls live on the guest-list rows, so those are what must redraw. seatOpen survives
  // the re-render, so an expanded party stays expanded.
  if (guestListLoaded) renderGuestList();
  renderSeatingProgress();
  renderSeatingTables();
  renderSeatWarning();
}

// ── Venue seating map ────────────────────────────────────────────
// The couple's copy of the map while they edit it. Nothing reaches guests until Save: an upload
// only stores the picture, and the map points at it once saved.
const MAP_MAX_BYTES = 8 * 1024 * 1024;
const MAP_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
let mapState = null;        // { enabled, mediaId, imageUrl, markers: [{table, x, y}] }
let mapDirty = false;
let mapArmed = null;        // table number waiting to be placed with the next tap on the plan
let mapPopEl = null;

/** Called whenever the seating plan is (re)loaded. Keeps unsaved edits instead of wiping them. */
function mapLoadFromPlan() {
  const m = seatPlan.map || { enabled: false, mediaId: null, imageUrl: null, markers: [] };
  if (!mapDirty || !mapState) {
    mapState = { enabled: !!m.enabled, mediaId: m.mediaId, imageUrl: m.imageUrl,
                 markers: (m.markers || []).map(x => ({ table: x.table, x: x.x, y: x.y })) };
  } else {
    // A lowered table count removes tables: drop their markers here too.
    mapState.markers = mapState.markers.filter(x => x.table <= seatPlan.tableCount);
  }
  mapRender();
}

function mapSetDirty() {
  mapDirty = true;
  mapState.enabled = document.getElementById('mapEnabled').checked;
  mapRenderStatus();
}

function mapRender() {
  const hasImg = !!(mapState && mapState.imageUrl);
  document.getElementById('mapEmpty').classList.toggle('hidden', hasImg);
  document.getElementById('mapStage').classList.toggle('hidden', !hasImg);
  document.getElementById('mapLegend').classList.toggle('hidden', !hasImg);
  document.getElementById('mapRemoveBtn').classList.toggle('hidden', !hasImg);
  document.getElementById('mapUploadBtn').textContent = hasImg ? 'Replace plan' : 'Upload plan';

  const sw = document.getElementById('mapEnabled');
  sw.disabled = !hasImg;
  sw.checked = hasImg && mapState.enabled;
  document.getElementById('mapSwitch').classList.toggle('off', !hasImg);
  document.getElementById('mapSwitch').title = hasImg ? '' : 'Upload the plan first';

  const img = document.getElementById('mapImg');
  if (hasImg) {
    const src = API_BASE + mapState.imageUrl;
    if (img.getAttribute('src') !== src) img.setAttribute('src', src);
  }
  mapRenderPins();
  mapRenderChips();
  mapRenderStatus();
}

/** Marker size follows the plan's width on screen (about 4% of it, between 18 and 28px). */
function mapSizePins() {
  const frame = document.getElementById('mapFrame');
  const w = frame.clientWidth;
  if (w) frame.style.setProperty('--pin', Math.round(Math.max(18, Math.min(28, w * 0.042))) + 'px');
}

function mapRenderPins() {
  const frame = document.getElementById('mapFrame');
  mapSizePins();
  frame.querySelectorAll('.map-pin').forEach(p => p.remove());
  for (const m of mapState.markers) {
    const pin = document.createElement('div');
    pin.className = 'map-pin';
    pin.textContent = m.table;
    pin.style.left = (m.x * 100) + '%';
    pin.style.top = (m.y * 100) + '%';
    pin.dataset.table = m.table;
    pin.title = 'Table ' + m.table + ': drag to move, tap to change';
    pin.addEventListener('pointerdown', mapPinDown);
    frame.appendChild(pin);
  }
}

function mapRenderChips() {
  const placed = new Set(mapState.markers.map(m => m.table));
  let html = '';
  for (let t = 1; t <= seatPlan.tableCount; t++) {
    const cls = 'map-chip' + (placed.has(t) ? ' placed' : '') + (mapArmed === t ? ' armed' : '');
    html += '<button type="button" class="' + cls + '" onclick="mapArm(' + t + ')" title="'
      + (placed.has(t) ? 'Table ' + t + ' is placed. Tap, then tap the plan to move it.' : 'Tap, then tap its place on the plan')
      + '">' + t + '</button>';
  }
  document.getElementById('mapChips').innerHTML = html
    || '<span class="seat-hint" style="margin:0;">Set the number of tables above first.</span>';

  const n = seatPlan.tableCount;
  document.getElementById('mapProgress').innerHTML = (mapState.imageUrl && n)
    ? '<strong>' + placed.size + '</strong> of ' + n + ' tables placed' : '';

  const hint = document.getElementById('mapHint');
  hint.classList.toggle('hidden', !mapArmed);
  if (mapArmed) hint.textContent = 'Tap where Table ' + mapArmed + ' is on the plan';
}

function mapRenderStatus() {
  const st = document.getElementById('mapStatus');
  st.textContent = mapDirty ? 'Unsaved changes' : (mapState.imageUrl ? (mapState.enabled ? 'Saved · guests see the map' : 'Saved · hidden from guests') : '');
  st.classList.toggle('dirty', mapDirty);
  document.getElementById('mapSaveBtn').disabled = !mapDirty;
}

/** Tap a table number, then tap the plan to place (or move) it. Tap it again to cancel. */
function mapArm(table) {
  mapClosePop();
  mapArmed = mapArmed === table ? null : table;
  mapRenderChips();
}

function mapNextUnplaced(exclude) {
  const placed = new Set(mapState.markers.map(m => m.table));
  for (let t = 1; t <= seatPlan.tableCount; t++) if (!placed.has(t) && t !== exclude) return t;
  return null;
}

/** Position of a pointer as fractions of the picture, clamped onto it. */
function mapFraction(e) {
  const r = document.getElementById('mapFrame').getBoundingClientRect();
  return {
    x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)),
    y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height))
  };
}

function mapPlace(table, x, y) {
  mapState.markers = mapState.markers.filter(m => m.table !== table);
  mapState.markers.push({ table, x, y });
  mapDirty = true;
  mapRenderPins();
  mapRenderChips();
  mapRenderStatus();
}

// A tap on the plan itself: place the armed table, or ask which table is there.
function mapFrameClick(e) {
  if (e.target.closest('.map-pin') || e.target.closest('.map-pop')) return;
  if (!seatPlan.tableCount) { toast('Set the number of tables above first', 'err'); return; }
  const { x, y } = mapFraction(e);
  if (mapArmed) {
    const t = mapArmed;
    mapArmed = null;
    mapPlace(t, x, y);
    return;
  }
  mapOpenPop(x, y, null);
}

// ── Pins: drag to move, tap to change or remove ──
function mapPinDown(e) {
  e.preventDefault();
  e.stopPropagation();
  mapClosePop();
  const pin = e.currentTarget;
  const table = parseInt(pin.dataset.table, 10);
  const startX = e.clientX, startY = e.clientY;
  let moved = false;
  try { pin.setPointerCapture(e.pointerId); } catch { /* keep the drag even if capture is refused */ }
  pin.classList.add('dragging');

  const move = ev => {
    if (!moved && Math.hypot(ev.clientX - startX, ev.clientY - startY) < 4) return;
    moved = true;
    const { x, y } = mapFraction(ev);
    pin.style.left = (x * 100) + '%';
    pin.style.top = (y * 100) + '%';
  };
  const up = ev => {
    pin.removeEventListener('pointermove', move);
    pin.removeEventListener('pointerup', up);
    pin.removeEventListener('pointercancel', up);
    pin.classList.remove('dragging');
    if (moved) {
      const { x, y } = mapFraction(ev);
      mapPlace(table, x, y);
    } else {
      const m = mapState.markers.find(k => k.table === table);
      mapOpenPop(m.x, m.y, table);
    }
  };
  pin.addEventListener('pointermove', move);
  pin.addEventListener('pointerup', up);
  pin.addEventListener('pointercancel', up);
}

/** The small "which table is this?" chooser, beside the tapped spot. */
function mapOpenPop(x, y, editing) {
  mapClosePop();
  const stage = document.getElementById('mapStage');
  const placed = new Set(mapState.markers.map(m => m.table));
  const suggest = editing || mapNextUnplaced();
  let opts = '';
  for (let t = 1; t <= seatPlan.tableCount; t++) {
    const note = placed.has(t) && t !== editing ? ' (placed, will move)' : '';
    opts += '<option value="' + t + '"' + (t === suggest ? ' selected' : '') + '>Table ' + t + note + '</option>';
  }
  const pop = document.createElement('div');
  pop.className = 'map-pop';
  pop.innerHTML = '<h5>' + (editing ? 'Table ' + editing : 'Which table is this?') + '</h5>'
    + '<select class="seat-select" id="mapPopSel">' + opts + '</select>'
    + '<div class="row">'
    + '<button class="btn-sm primary" type="button" id="mapPopOk">' + (editing ? 'Change' : 'Place') + '</button>'
    + (editing ? '<button class="btn-sm danger" type="button" id="mapPopDel">Remove</button>' : '')
    + '<button class="btn-sm" type="button" id="mapPopCancel">Cancel</button></div>';
  stage.appendChild(pop);

  // Beside the spot, kept inside the plan.
  const sw = stage.clientWidth, sh = stage.clientHeight;
  const px = x * sw, py = y * sh;
  const left = Math.min(Math.max(8, px + 18), sw - pop.offsetWidth - 8);
  const top = Math.min(Math.max(8, py - 20), Math.max(8, sh - pop.offsetHeight - 8));
  pop.style.left = (px + 18 + pop.offsetWidth > sw - 8 ? Math.max(8, px - pop.offsetWidth - 18) : left) + 'px';
  pop.style.top = top + 'px';
  mapPopEl = pop;

  pop.querySelector('#mapPopOk').onclick = () => {
    const t = parseInt(pop.querySelector('#mapPopSel').value, 10);
    if (editing && t !== editing) mapState.markers = mapState.markers.filter(m => m.table !== editing);
    mapClosePop();
    mapPlace(t, x, y);
  };
  pop.querySelector('#mapPopCancel').onclick = mapClosePop;
  const del = pop.querySelector('#mapPopDel');
  if (del) del.onclick = () => {
    mapState.markers = mapState.markers.filter(m => m.table !== editing);
    mapDirty = true;
    mapClosePop();
    mapRenderPins(); mapRenderChips(); mapRenderStatus();
  };
  pop.querySelector('#mapPopSel').focus();
}

function mapClosePop() {
  if (mapPopEl) { mapPopEl.remove(); mapPopEl = null; }
}

// ── Upload, replace and remove the plan ──
async function mapPickFile(file) {
  if (!file) return;
  if (!MAP_TYPES.includes(file.type)) { toast('Please choose a JPG, PNG or WebP image', 'err'); return; }
  if (file.size > MAP_MAX_BYTES) { toast('That image is larger than 8 MB', 'err'); return; }
  if (mapState.imageUrl && mapState.markers.length
      && !await UI.confirm({
        title: 'Replace the plan?',
        message: 'The table markers stay where they are, so check each one sits on its table in the new picture before saving.',
        ok: 'Replace plan'
      })) return;
  // Markers can outlive their picture (deleted from Media), so ask before reusing them on a new one.
  const dropOld = !mapState.imageUrl && mapState.markers.length > 0
      && !await UI.confirm({
        title: 'Keep the table positions?',
        message: 'You placed ' + mapState.markers.length + ' table(s) on your earlier plan. Keep them (and check each one in the new picture), or start with no tables placed.',
        ok: 'Keep positions', cancel: 'Start fresh'
      });

  const btn = document.getElementById('mapUploadBtn');
  btn.disabled = true;
  btn.textContent = 'Uploading…';
  try {
    const fd = new FormData();
    fd.append('file', file);
    const res = await fetch(API_BASE + '/api/client/media', {
      method: 'POST',
      headers: { 'X-CSRF': '1' },   // session cookie goes automatically; see api()
      body: fd
    });
    if (res.status === 401) { doLogout(); throw new Error('Session expired. Please sign in again.'); }
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error((data && data.error) || 'Upload failed (HTTP ' + res.status + ')');
    // A preview only: guests keep seeing the saved plan (or none) until Save.
    mapState.mediaId = data.id;
    mapState.imageUrl = data.url;
    if (dropOld) { mapState.markers = []; mapArmed = null; }
    mapDirty = true;
    toast('Plan uploaded - place your tables, then Save', 'ok');
  } catch (e) {
    toast(e.message, 'err');
  } finally {
    btn.disabled = false;
    mapRender();
  }
}

async function mapRemoveImage() {
  if (!await UI.confirm({
    title: 'Remove the plan?',
    message: 'The picture and all its table markers are removed. Guests will see just their table number again once you save.',
    ok: 'Remove plan', danger: true
  })) return;
  mapClosePop();
  mapArmed = null;
  mapState = { enabled: false, mediaId: null, imageUrl: null, markers: [] };
  mapDirty = true;
  mapRender();
}

async function mapSave() {
  const btn = document.getElementById('mapSaveBtn');
  btn.disabled = true;
  try {
    const saved = await api('PUT', '/api/client/seating/map', {
      enabled: !!(mapState.imageUrl && mapState.enabled),
      mediaId: mapState.mediaId,
      markers: mapState.markers
    });
    seatPlan.map = saved;
    mapDirty = false;
    mapState = null;
    mapLoadFromPlan();
    const missing = seatPlan.tableCount - saved.markers.length;
    toast(saved.enabled && missing > 0
      ? 'Saved - ' + missing + (missing === 1 ? ' table is' : ' tables are') + ' not on the map yet'
      : 'Map saved', saved.enabled && missing > 0 ? 'err' : 'ok');
  } catch (e) {
    toast(e.message, 'err');
    btn.disabled = false;
  }
}

// Clicks on the plan, Escape to cancel, and dropping a file on the empty box.
document.addEventListener('DOMContentLoaded', () => {
  document.getElementById('mapFrame').addEventListener('click', mapFrameClick);
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') { mapClosePop(); if (mapArmed) { mapArmed = null; mapRenderChips(); } }
  });
  const drop = document.getElementById('mapEmpty');
  ['dragenter', 'dragover'].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.add('drag'); }));
  ['dragleave', 'drop'].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.remove('drag'); }));
  drop.addEventListener('drop', e => mapPickFile(e.dataTransfer.files[0]));
  window.addEventListener('beforeunload', e => { if (mapDirty) { e.preventDefault(); e.returnValue = ''; } });
  window.addEventListener('resize', mapSizePins);
  // The plan's width is only known once the picture has loaded.
  document.getElementById('mapImg').addEventListener('load', mapSizePins);
});

async function saveTableCount() {
  const count = parseInt(document.getElementById('seatTableCount').value, 10);
  if (!Number.isInteger(count) || count < 0 || count > 500) {
    toast('Enter a number between 0 and 500', 'err');
    return;
  }
  try {
    const res = await api('PUT', '/api/client/seating/settings', { tableCount: count });
    if (res.unseated > 0) {
      toast('Saved - ' + res.unseated + (res.unseated === 1 ? ' person was' : ' people were')
        + ' unseated from removed tables', 'err');
    } else {
      toast('Saved', 'ok');
    }
    await loadSeating();
    // The table count drives every dropdown over in the guest list, so refresh those too.
    if (guestListLoaded) await loadGuestList();
  } catch (e) { toast(e.message, 'err'); }
}

function renderTableFilterOptions() {
  const sel = document.getElementById('seatTableFilter');
  const keep = sel.value;
  let html = '<option value="">All tables</option>';
  for (let t = 1; t <= seatPlan.tableCount; t++) {
    html += '<option value="' + t + '">Table ' + t + '</option>';
  }
  sel.innerHTML = html;
  if (keep && parseInt(keep, 10) <= seatPlan.tableCount) sel.value = keep;
}

/** Guests grouped by table, from the plan already in memory - no extra request. */
function seatingByTable() {
  const byTable = new Map();
  for (let t = 1; t <= seatPlan.tableCount; t++) byTable.set(t, []);
  acceptedGuests().forEach(g => {
    g.seats.forEach(s => {
      if (s.tableNumber == null || !byTable.has(s.tableNumber)) return;
      byTable.get(s.tableNumber).push(
        s.seatIndex === 1 ? g.name : (s.label || 'Guest of ' + g.name));
    });
  });
  return byTable;
}

function renderSeatingTables() {
  const host = document.getElementById('seatTables');
  const only = document.getElementById('seatTableFilter').value;
  const hideEmpty = document.getElementById('seatHideEmpty').checked;

  document.getElementById('seatTablesEmpty').classList.toggle('hidden', seatPlan.tableCount > 0);
  if (seatPlan.tableCount === 0) { host.innerHTML = ''; return; }

  let entries = [...seatingByTable().entries()];
  if (only) entries = entries.filter(e => String(e[0]) === only);
  if (hideEmpty) entries = entries.filter(e => e[1].length > 0);

  host.innerHTML = entries.map(e => {
    const t = e[0], names = e[1];
    const list = names.length
      ? names.map(n => '<li>' + escHtml(n) + '</li>').join('')
      : '<li style="color:var(--muted)">&mdash;</li>';
    return '<div class="seat-table-card ' + (names.length ? '' : 'empty') + '">'
      + '<h4>Table ' + t + '</h4>'
      + '<div class="cap">' + names.length + (names.length === 1 ? ' person' : ' people') + '</div>'
      + '<ul>' + list + '</ul></div>';
  }).join('');
}

/** Seating-only export: one row per person, so it can be handed to a venue as-is. */
/**
 * Seating export, one sheet per table.
 *
 * The previous single "Guest | Seat | Name | Table" sheet was confusing to read: it repeated the
 * inviting guest's name on every row, buried the table in the last column, and left whoever is
 * setting out place cards to sort and filter it themselves. A sheet per table matches how the
 * workbook is actually used — you stand at table 6 holding the "Table 6" tab.
 *
 * Sheet 1 is a summary so the whole plan is visible at a glance; the rest are one per table, plus
 * a "Not seated" sheet only when somebody still needs a chair.
 */
function exportSeatingExcel() {
  if (!seatPlan || !seatPlan.enabled) { toast('Seating is not enabled', 'err'); return; }

  const guests = acceptedGuests();
  if (!guests.length) { toast('No seated guests to export yet', 'err'); return; }

  // Display name for one person: the invitee for seat 1, the typed name for a companion, or a
  // relation so an unnamed companion is still accounted for at the table.
  const personName = (g, s) =>
    s.seatIndex === 1 ? g.name : (s.label || 'Guest of ' + g.name);

  const byTable = new Map();
  const unseated = [];
  for (let t = 1; t <= seatPlan.tableCount; t++) byTable.set(t, []);

  guests.forEach(g => {
    g.seats.forEach(s => {
      const entry = { name: personName(g, s), party: g.name, seat: s.seatIndex };
      if (s.tableNumber == null || !byTable.has(s.tableNumber)) unseated.push(entry);
      else byTable.get(s.tableNumber).push(entry);
    });
  });

  const wb = XLSX.utils.book_new();

  // ── Summary ──────────────────────────────────────────────
  const summary = [['Table', 'People', 'Guests at this table']];
  byTable.forEach((people, t) => {
    summary.push([
      t,
      people.length,
      people.map(p => p.name).join(', ')
    ]);
  });
  summary.push([]);
  summary.push(['Seated', seatPlan.seatedCount]);
  summary.push(['Not seated', unseated.length]);
  summary.push(['Total people', seatPlan.totalSeats]);
  const wsSummary = XLSX.utils.aoa_to_sheet(summary);
  wsSummary['!cols'] = [{ wch: 8 }, { wch: 8 }, { wch: 80 }];
  XLSX.utils.book_append_sheet(wb, wsSummary, 'Summary');

  // ── One sheet per table ──────────────────────────────────
  byTable.forEach((people, t) => {
    const rows = [['Name', 'Part of']];
    if (people.length) {
      people.forEach(p => rows.push([p.name, p.seat === 1 ? '' : p.party]));
    } else {
      rows.push(['(nobody seated here yet)', '']);
    }
    const ws = XLSX.utils.aoa_to_sheet(rows);
    ws['!cols'] = [{ wch: 30 }, { wch: 26 }];
    // Sheet names are capped at 31 characters by the format and must be unique; "Table 12" is
    // comfortably inside that for any plausible table count.
    XLSX.utils.book_append_sheet(wb, ws, 'Table ' + t);
  });

  // ── Anyone still without a chair ─────────────────────────
  // Only added when it is non-empty: an always-present empty sheet trains people to ignore it,
  // and its presence is exactly the signal that work remains.
  if (unseated.length) {
    const rows = [['Name', 'Part of']];
    unseated.forEach(p => rows.push([p.name, p.seat === 1 ? '' : p.party]));
    const ws = XLSX.utils.aoa_to_sheet(rows);
    ws['!cols'] = [{ wch: 30 }, { wch: 26 }];
    XLSX.utils.book_append_sheet(wb, ws, 'Not seated');
  }

  XLSX.writeFile(wb, 'seating-plan.xlsx');
  toast(unseated.length
    ? 'Exported - ' + unseated.length + ' still not seated'
    : 'Exported', unseated.length ? 'err' : 'ok');
}
