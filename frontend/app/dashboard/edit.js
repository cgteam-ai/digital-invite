// dashboard — edit. Part of dashboard.html; the files load in order as classic scripts and share
// one global scope (inline onclick handlers call these functions by name).
'use strict';

// ── Edit form state ──────────────────────────────────────────────
let invEditData = null;
let invEditVersion = null;   // ContentVersion the edit form was loaded from

async function loadEditForm() {
  const c = document.getElementById('editContent');
  c.innerHTML = '<p style="color:var(--muted);padding:2rem 0">Loading…</p>';
  try {
    const inv = await api('GET', '/api/client/invitation');
    invEditData = JSON.parse(JSON.stringify(inv.data));
    // The version this form was loaded from; the server refuses the save if someone else
    // (the planner, or this couple in another tab) has saved since.
    invEditVersion = inv.contentVersion;
    renderEditForm();
  } catch (e) {
    c.innerHTML = `<p style="color:var(--danger);padding:1rem 0">${escHtml(e.message)}</p>`;
  }
}

function renderEditForm() {
  if (!invEditData) return;
  const d = invEditData;
  const cv = d.cover     || {};
  const cd = d.countdown || {};
  const rv = d.rsvp      || {};
  const gf = d.gifts     || {};

  document.getElementById('editContent').innerHTML = `

    <div class="edit-section">
      <div class="edit-section-title">Names &amp; Event</div>
      <div class="edit-body">
        <div class="edit-grid">
          <div class="edit-field full"><label>Couple / Host names</label><input id="ef-names" value="${escHtml(cv.names||'')}"></div>
          <div class="edit-field"><label>Event type</label><input id="ef-eventLabel" value="${escHtml(cv.eventLabel||'')}"></div>
          <div class="edit-field"><label>Tagline</label><input id="ef-tagline" value="${escHtml(cv.tagline||'')}"></div>
          <div class="edit-field"><label>Host intro line</label><input id="ef-hostIntro" value="${escHtml(cv.hostIntro||'')}"></div>
          <div class="edit-field full"><label>Hosting families</label><input id="ef-hostText" value="${escHtml(cv.hostText||'')}"></div>
          <div class="edit-field"><label>Host outro line</label><input id="ef-hostOutro" value="${escHtml(cv.hostOutro||'')}"></div>
          <div class="edit-field"><label>Open button text</label><input id="ef-buttonText" value="${escHtml(cv.buttonText||'')}"></div>
        </div>
      </div>
    </div>

    <div class="edit-section">
      <div class="edit-section-title">Date &amp; Countdown</div>
      <div class="edit-body">
        <div class="edit-grid">
          <div class="edit-field"><label>Event date</label><input id="ef-date" type="date" min="2000-01-01" max="2035-12-31" value="${escHtml(cd.date||'')}"></div>
          <div class="edit-field full"><label>Countdown message</label><textarea id="ef-cdDesc">${escHtml(cd.description||'')}</textarea></div>
        </div>
      </div>
    </div>

    <div class="edit-section">
      <div class="edit-section-title">Locations</div>
      <div class="edit-body">
        <div id="editLocations"></div>
        <button class="edit-add-btn" onclick="addEditLocation()">+ Add location</button>
      </div>
    </div>

    ${d.timeline ? `
    <div class="edit-section">
      <div class="edit-section-title">Wedding Timeline</div>
      <div class="edit-body">
        <div id="editTimeline"></div>
        <button class="edit-add-btn" onclick="addEditTimeline()">+ Add timeline event</button>
      </div>
    </div>` : ''}

    <div class="edit-section">
      <div class="edit-section-title">Gift Registry</div>
      <div class="edit-body">
        <div class="edit-grid" style="margin-bottom:1rem">
          <div class="edit-field full"><label>Description</label><textarea id="ef-giftsDesc">${escHtml(gf.description||'')}</textarea></div>
        </div>
        <div id="editGifts"></div>
        <button class="edit-add-btn" onclick="addEditGift()">+ Add account</button>
      </div>
    </div>

    <div class="edit-section">
      <div class="edit-section-title">RSVP Settings</div>
      <div class="edit-body">
        <div class="edit-grid">
          <div class="edit-field full"><label>Deadline message</label><input id="ef-rsvpDeadline" value="${escHtml(rv.deadline||'')}"></div>
          <div class="edit-field"><label>Max guests per RSVP</label><input id="ef-rsvpMax" type="number" value="${Number(rv.maxPeople)||10}" readonly disabled title="Set by your planner"><small style="color:var(--muted)">Set by your planner. Contact them to change it.</small></div>
        </div>
      </div>
    </div>

    <div class="edit-footer">
      <button class="btn-save" id="saveBtn" onclick="saveInvitation()">Save Changes</button>
      <span class="edit-note">Images and template design are managed by your planner.</span>
    </div>
  `;

  renderEditLocations();
  if (d.timeline) renderEditTimeline();
  renderEditGifts();
}

// Wedding Timeline — same structure and behaviour as Locations above. Only rendered when the
// template actually has a timeline section, so templates without one show nothing.
function renderEditTimeline() {
  const host = document.getElementById('editTimeline');
  if (!host) return;
  const items = invEditData?.timeline?.items || [];
  host.innerHTML = items.length ? items.map((t, i) => `
    <div class="edit-item-card">
      <div class="edit-item-header">
        <span class="edit-item-label">Event ${i + 1}</span>
        <button class="edit-remove-btn" onclick="removeEditTimeline(${i})">Remove</button>
      </div>
      <div class="edit-grid">
        <div class="edit-field"><label>Time (e.g. 6:30 PM)</label>
          <input value="${escHtml(t.time||'')}" oninput="invEditData.timeline.items[${i}].time=this.value"></div>
        <div class="edit-field"><label>Title</label>
          <input value="${escHtml(t.title||'')}" oninput="invEditData.timeline.items[${i}].title=this.value"></div>
        <div class="edit-field"><label>Subtitle / venue</label>
          <input value="${escHtml(t.subtitle||'')}" oninput="invEditData.timeline.items[${i}].subtitle=this.value"></div>
        <div class="edit-field"><label>Location URL <span style="opacity:.5">(optional)</span></label>
          <input value="${escHtml(t.url||'')}" placeholder="https://maps.google.com/..."
                 oninput="invEditData.timeline.items[${i}].url=this.value"></div>
      </div>
    </div>`).join('') : '<p style="font-size:.78rem;color:var(--muted);margin-bottom:.8rem">No timeline events added yet.</p>';
}

function addEditTimeline() {
  invEditData.timeline = invEditData.timeline || { items: [] };
  invEditData.timeline.items = invEditData.timeline.items || [];
  invEditData.timeline.items.push({ time: '', title: '', subtitle: '', url: '' });
  renderEditTimeline();
}

function removeEditTimeline(i) {
  invEditData.timeline.items.splice(i, 1);
  renderEditTimeline();
}

function renderEditLocations() {
  const items = invEditData.locations?.items || [];
  document.getElementById('editLocations').innerHTML = items.length ? items.map((loc, i) => `
    <div class="edit-item-card">
      <div class="edit-item-header">
        <span class="edit-item-label">Location ${i + 1}</span>
        <button class="edit-remove-btn" onclick="removeEditLocation(${i})">Remove</button>
      </div>
      <div class="edit-grid">
        <div class="edit-field"><label>Time / Type</label>
          <input value="${escHtml(loc.time||'')}" oninput="invEditData.locations.items[${i}].time=this.value"></div>
        <div class="edit-field"><label>Venue name</label>
          <input value="${escHtml(loc.name||'')}" oninput="invEditData.locations.items[${i}].name=this.value"></div>
        <div class="edit-field"><label>Address</label>
          <input value="${escHtml(loc.addr||'')}" oninput="invEditData.locations.items[${i}].addr=this.value"></div>
        <div class="edit-field"><label>Maps URL</label>
          <input value="${escHtml(loc.url||'')}" oninput="invEditData.locations.items[${i}].url=this.value"></div>
      </div>
    </div>`).join('') : '<p style="font-size:.78rem;color:var(--muted);margin-bottom:.8rem">No locations added yet.</p>';
}

function renderEditGifts() {
  const items = invEditData.gifts?.items || [];
  document.getElementById('editGifts').innerHTML = items.length ? items.map((g, i) => `
    <div class="edit-item-card">
      <div class="edit-item-header">
        <span class="edit-item-label">Account ${i + 1}</span>
        <button class="edit-remove-btn" onclick="removeEditGift(${i})">Remove</button>
      </div>
      <div class="edit-grid">
        <div class="edit-field"><label>Bank / Wallet</label>
          <input value="${escHtml(g.bank||'')}" oninput="invEditData.gifts.items[${i}].bank=this.value"></div>
        <div class="edit-field"><label>Account / IBAN</label>
          <input value="${escHtml(g.account||'')}" oninput="invEditData.gifts.items[${i}].account=this.value"></div>
      </div>
    </div>`).join('') : '<p style="font-size:.78rem;color:var(--muted);margin-bottom:.8rem">No accounts added yet.</p>';
}

function addEditLocation() {
  invEditData.locations = invEditData.locations || { items: [] };
  invEditData.locations.items = invEditData.locations.items || [];
  invEditData.locations.items.push({ time: '', name: '', addr: '', url: '' });
  renderEditLocations();
}
function removeEditLocation(i) {
  invEditData.locations.items.splice(i, 1);
  renderEditLocations();
}
function addEditGift() {
  invEditData.gifts = invEditData.gifts || { items: [] };
  invEditData.gifts.items = invEditData.gifts.items || [];
  invEditData.gifts.items.push({ bank: '', account: '' });
  renderEditGifts();
}
function removeEditGift(i) {
  invEditData.gifts.items.splice(i, 1);
  renderEditGifts();
}

async function saveInvitation() {
  if (!invEditData) return;
  const d = invEditData;

  // Collect simple text fields from DOM (items are already live in invEditData)
  const cv = d.cover     = d.cover     || {};
  const cd = d.countdown = d.countdown || {};
  const gf = d.gifts     = d.gifts     || {};
  const rv = d.rsvp      = d.rsvp      || {};

  cv.names       = document.getElementById('ef-names')?.value        ?? cv.names;
  cv.eventLabel  = document.getElementById('ef-eventLabel')?.value   ?? '';
  cv.tagline     = document.getElementById('ef-tagline')?.value      ?? '';
  cv.hostIntro   = document.getElementById('ef-hostIntro')?.value    ?? '';
  cv.hostText    = document.getElementById('ef-hostText')?.value     ?? '';
  cv.hostOutro   = document.getElementById('ef-hostOutro')?.value    ?? '';
  cv.buttonText  = document.getElementById('ef-buttonText')?.value   ?? '';
  cd.date        = document.getElementById('ef-date')?.value         ?? '';
  cd.description = document.getElementById('ef-cdDesc')?.value       ?? '';
  gf.description = document.getElementById('ef-giftsDesc')?.value    ?? '';
  rv.deadline    = document.getElementById('ef-rsvpDeadline')?.value ?? '';
  rv.maxPeople   = parseInt(document.getElementById('ef-rsvpMax')?.value) || 10;

  const title = cv.names || 'Invitation';
  const btn = document.getElementById('saveBtn');
  btn.disabled = true; btn.textContent = 'Saving…';

  try {
    const res = await api('PUT', '/api/client/invitation', { title, data: d, expectedVersion: invEditVersion });
    if (res && typeof res.contentVersion === 'number') invEditVersion = res.contentVersion;
    toast('Changes saved!', 'ok');
    // Refresh the banner title
    document.getElementById('bannerTitle').textContent = title;
    document.getElementById('invTitle').textContent    = title;
  } catch (e) {
    toast(e.message, 'err');
  } finally {
    btn.disabled = false; btn.textContent = 'Save Changes';
  }
}

