// admin — media. Part of admin.html; the files load in order as classic scripts and share
// one global scope (inline onclick handlers call these functions by name).
// ════════════════════════════════════════════════════════
// MEDIA UPLOAD WIDGET  (replaces raw image-URL inputs)
// ════════════════════════════════════════════════════════
// Media URLs are stored relative (/api/public/media/<id>) so invitations stay
// portable across environments; we only prefix API_BASE for local previews.
function resolveMediaUrl(u) {
  if (!u) return '';
  return /^https?:\/\//i.test(u) || u.startsWith('data:') ? u : (API_BASE || '') + u;
}

// Wraps a binding <input> (kept hidden, carrying its data-section-bind / data-item attribute)
// in a drag-drop upload surface with preview + replace/remove controls.
// kind: 'image' (default) or 'video'.
function mediaField(holderInputHtml, value, kind) {
  kind = kind === 'video' ? 'video' : 'image';
  const has = !!value;
  const accept = kind === 'video' ? 'video/mp4,video/webm' : 'image/png,image/jpeg,image/webp,image/gif';
  const hint = kind === 'video' ? 'choose a short video' : 'choose an image';
  const preview = kind === 'video'
    ? `<video class="media-preview" data-media-preview muted loop playsinline preload="metadata" src="${esc(resolveMediaUrl(value))}" style="${has ? '' : 'display:none'}"></video>`
    : `<img class="media-preview" data-media-preview src="${esc(resolveMediaUrl(value))}" style="${has ? '' : 'display:none'}" onerror="this.style.display='none'">`;
  return `<div class="media-field" data-media-field data-media-kind="${kind}">
    <div class="media-drop" data-media-drop>
      ${preview}
      <div class="media-empty" data-media-empty style="${has ? 'display:none' : ''}">Drag &amp; drop or <b>${hint}</b></div>
    </div>
    <div class="media-actions">
      <button type="button" class="btn" data-media-pick>${has ? 'Replace' : 'Upload'}</button>
      <button type="button" class="btn btn-danger" data-media-clear style="${has ? '' : 'display:none'}">Remove</button>
    </div>
    <input type="file" accept="${accept}" data-media-input hidden>
    ${holderInputHtml}
  </div>`;
}

// Bound once (idempotent) — handles pick/drop/clear for every media widget via delegation.
let mediaHandlersBound = false;
function bindMediaHandlers() {
  if (mediaHandlersBound) return;
  mediaHandlersBound = true;
  const editor = document.getElementById('editor') || document;

  editor.addEventListener('click', e => {
    const pick = e.target.closest('[data-media-pick]');
    const drop = e.target.closest('[data-media-drop]');
    const clr  = e.target.closest('[data-media-clear]');
    const field = e.target.closest('[data-media-field]');
    if (!field) return;
    if (clr) { setMediaValue(field, ''); return; }
    if (pick || drop) field.querySelector('[data-media-input]').click();
  });

  editor.addEventListener('change', e => {
    if (!e.target.matches('[data-media-input]')) return;
    const field = e.target.closest('[data-media-field]');
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (file) uploadMedia(field, file);
  });

  ['dragover', 'dragleave', 'drop'].forEach(type => {
    editor.addEventListener(type, e => {
      const drop = e.target.closest('[data-media-drop]');
      if (!drop) return;
      e.preventDefault();
      if (type === 'dragover') drop.classList.add('dragging');
      else drop.classList.remove('dragging');
      if (type === 'drop') {
        const file = e.dataTransfer.files && e.dataTransfer.files[0];
        if (file) uploadMedia(drop.closest('[data-media-field]'), file);
      }
    });
  });
}

// Sets the hidden holder's value and refreshes the preview, firing 'input' so the
// existing data-section-bind / data-item bindings update the invitation model.
function setMediaValue(field, url) {
  const holder = field.querySelector('[data-media-holder]');
  const preview = field.querySelector('[data-media-preview]');
  const empty = field.querySelector('[data-media-empty]');
  const clr = field.querySelector('[data-media-clear]');
  const pick = field.querySelector('[data-media-pick]');
  if (holder) { holder.value = url; holder.dispatchEvent(new Event('input', { bubbles: true })); }
  if (url) { preview.src = resolveMediaUrl(url); preview.style.display = ''; if (empty) empty.style.display = 'none'; if (clr) clr.style.display = ''; if (pick) pick.textContent = 'Replace'; }
  else { preview.removeAttribute('src'); preview.style.display = 'none'; if (empty) empty.style.display = ''; if (clr) clr.style.display = 'none'; if (pick) pick.textContent = 'Upload'; }
}

async function uploadMedia(field, file) {
  if (!currentInv || !currentInv.id) { toast('Save the invitation first, then upload media.', 'error'); return; }
  const kind = field.dataset.mediaKind === 'video' ? 'video' : 'image';
  if (!new RegExp('^' + kind + '/').test(file.type)) { toast('Please choose a ' + kind + ' file.', 'error'); return; }
  const drop = field.querySelector('[data-media-drop]');
  const busy = document.createElement('div');
  busy.className = 'media-uploading'; busy.textContent = 'Uploading…';
  drop.appendChild(busy);
  try {
    const fd = new FormData(); fd.append('file', file);
    const res = await fetch(`${API_BASE}/api/admin/invitations/${currentInv.id}/media`, {
      method: 'POST',
      headers: { 'X-CSRF': '1' },   // session cookie goes automatically; see api()
      body: fd
    });
    if (res.status === 401 || res.status === 403) { showAccessDenied?.(); throw new Error('Not authorised'); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Upload failed (${res.status})`);
    setMediaValue(field, data.url);
    toast('Image uploaded', 'success');
  } catch (err) {
    toast(err.message || 'Upload failed', 'error');
  } finally {
    busy.remove();
  }
}

// Template key of the invitation being edited (e.g. "elegant-noir"), derived from its template
// name the same way the public dispatcher does. Used to hide settings that belong to a template
// the admin is not currently editing.
function currentTemplateKey() {
  if (!currentInv || !currentInv.templateId) return '';
  const t = templates.find(x => x.id === currentInv.templateId);
  return t ? t.name.toLowerCase().replace(/\s+/g, '-') : '';
}

// Event category of the invitation being edited, as "@birthday", "@baby-shower", … — the same key
// the public dispatcher uses for the template folder. Lets a field target a whole category.
function currentTemplateCategory() {
  if (!currentInv || !currentInv.templateId) return '';
  const t = templates.find(x => x.id === currentInv.templateId);
  return t ? '@' + String(t.eventType || 'Wedding').trim().toLowerCase().replace(/\s+/g, '-') : '';
}

// A field/section may declare `only: ['elegant-noir']` to restrict it to specific templates, or
// `only: ['@birthday']` to show it for every template in a category.
function appliesToCurrentTemplate(f) {
  if (!f || !f.only) return true;
  const key = currentTemplateKey();
  if (!key) return true;                       // unknown template → show everything (safe default)
  return f.only.includes(key) || f.only.includes(currentTemplateCategory());
}

// Categories whose templates share the non-wedding fields (headline, contact details, …).
const CELEBRATIONS = ['@birthday', '@engagement', '@baby-shower', '@graduation'];

// A field's `label` is normally a plain string. Where one template stores the same value for a
// visibly different purpose (the countdown image is a background in most templates but a printed
// photograph in Wedding Daily), it may instead be an object keyed by template — or by category,
// as "@birthday" — with a `default`. A template key wins over its category.
function labelOf(f) {
  if (!f.label || typeof f.label !== 'object') return f.label || '';
  return f.label[currentTemplateKey()] || f.label[currentTemplateCategory()] || f.label.default || '';
}

function renderSection(key, title, obj, fields, note) {
  if (!obj) obj = { enabled: true };
  const noteHtml = note ? `<p class="field-help" style="grid-column:1/-1;">${note}</p>` : '';
  const fieldHtml = noteHtml + fields.filter(appliesToCurrentTemplate).map(f => fieldHtmlFor(f, obj, key)).join('');
  return `
    <div class="section ${obj.enabled === false ? 'disabled' : ''}" id="sec-${key}">
      <div class="section-header" onclick="if(!event.target.closest('.section-controls')) this.parentElement.classList.toggle('collapsed')">
        <h2>${esc(title)}</h2>
        <div class="section-controls">
          <label class="toggle" onclick="event.stopPropagation()">
            <input type="checkbox" ${obj.enabled !== false ? 'checked' : ''} onchange="toggleSection('${esc(key)}', this.checked)">
            <span class="toggle-slider"></span>
          </label>
          <span class="chev">▾</span>
        </div>
      </div>
      <div class="section-body">${fieldHtml}</div>
    </div>`;
}

function fieldHtmlFor(f, obj, sectionKey) {
  const path = `${sectionKey}.${f.key}`;
  const label = labelOf(f);
  const val  = obj[f.key] == null ? '' : obj[f.key];
  const id   = `f-${sectionKey}-${f.key}`;

  // Image/video fields are uploaded, not typed. The binding input is kept (hidden) so the
  // existing save/collect logic is unchanged; only its value source becomes the upload.
  if (f.image || f.video) {
    const holder = `<input id="${id}" type="hidden" data-section-bind="${path}" data-media-holder value="${esc(val)}">`;
    return `<div class="field ${f.full ? 'full' : ''}">
      <label for="${id}">${esc(label)}</label>
      ${mediaField(holder, val, f.video ? 'video' : 'image')}
    </div>`;
  }

  let input;
  if (f.type === 'textarea') input = `<textarea id="${id}" data-section-bind="${path}">${esc(val)}</textarea>`;
  else if (f.type === 'date') input = `<input id="${id}" type="date" min="${DATE_MIN}" max="${DATE_MAX}" data-section-bind="${path}" value="${esc(val)}">`;
  else if (f.type === 'time') input = `<input id="${id}" type="time" data-section-bind="${path}" value="${esc(val)}">`;
  else if (f.type === 'number') input = `<input id="${id}" type="number" data-section-bind="${path}" value="${esc(val)}">`;
  else input = `<input id="${id}" type="text" data-section-bind="${path}" value="${esc(val)}">`;
  return `<div class="field ${f.full ? 'full' : ''}">
    <label for="${id}">${esc(label)}</label>
    ${input}
  </div>`;
}

// Seating is a top-level invitation field, not a section, so it writes to currentInv rather than
// currentInv.data and is sent by saveCurrent/publishInvitation as seatingEnabled.
function toggleSeating(enabled) {
  if (!currentInv) return;
  currentInv.seatingEnabled = enabled;
  dirty = true;
  // Reflect the new state immediately. Without this the only feedback is a 36px slider, which
  // is what made it unclear whether the switch had actually taken.
  const row = document.getElementById('seat-toggle-row');
  if (row) row.classList.toggle('on', enabled);
  const state = document.getElementById('seat-toggle-state');
  if (state) state.textContent = enabled ? 'ON' : 'OFF';
  const help = document.getElementById('seat-toggle-help');
  if (help) {
    help.textContent = enabled
      ? 'The couple sees a Seating tab with a QR code guests scan at the venue to find their table.'
      : 'Off — the couple has no Seating tab. Turning this on adds one, with a QR code for guests.';
  }
}

function toggleSection(key, enabled) {
  const d = currentInv.data;
  if (key.startsWith('custom-')) {
    d.customSections[parseInt(key.split('-')[1])].enabled = enabled;
  } else {
    d[key] = d[key] || {};
    d[key].enabled = enabled;
  }
  dirty = true;
  document.getElementById('sec-' + key).classList.toggle('disabled', !enabled);
}

function renderLocations(L) {
  if (!L) L = { enabled: true, items: [] };
  const items = (L.items || []).map((loc, i) => `
    <div class="item-card">
      <div class="item-card-header">
        <span class="item-card-title">Location ${i + 1}</span>
        <div class="item-card-controls">
          <button class="btn btn-icon" onclick="moveItem('locations',${i},-1)">↑</button>
          <button class="btn btn-icon" onclick="moveItem('locations',${i},1)">↓</button>
          <button class="btn btn-icon btn-danger" onclick="removeItem('locations',${i})">✕</button>
        </div>
      </div>
      <div class="item-grid">
        <div class="field"><label>Card label (e.g. Wedding Ceremony)</label><input data-item="locations.${i}.label" value="${esc(loc.label)}"></div>
        <div class="field"><label>Time / Type</label><input data-item="locations.${i}.time" value="${esc(loc.time)}"></div>
        <div class="field"><label>Name</label><input data-item="locations.${i}.name" value="${esc(loc.name)}"></div>
        <div class="field"><label>Photo (optional)</label>${mediaField(`<input type="hidden" data-item="locations.${i}.img" data-media-holder value="${esc(loc.img)}">`, loc.img)}</div>
        <div class="field full"><label>Address</label><input data-item="locations.${i}.addr" value="${esc(loc.addr)}"></div>
        <div class="field full"><label>Maps URL</label><input data-item="locations.${i}.url" value="${esc(loc.url)}"></div>
      </div>
    </div>`).join('');
  return `
    <div class="section ${L.enabled === false ? 'disabled' : ''}" id="sec-locations">
      <div class="section-header" onclick="if(!event.target.closest('.section-controls')) this.parentElement.classList.toggle('collapsed')">
        <h2>Locations</h2>
        <div class="section-controls">
          <label class="toggle" onclick="event.stopPropagation()">
            <input type="checkbox" ${L.enabled !== false ? 'checked' : ''} onchange="toggleSection('locations', this.checked)">
            <span class="toggle-slider"></span>
          </label>
          <span class="chev">▾</span>
        </div>
      </div>
      <div class="section-body">
        <div class="field"><label>Section label</label><input data-section-bind="locations.label" value="${esc(L.label)}"></div>
        <div class="field"><label>Section title</label><input data-section-bind="locations.title" value="${esc(L.title)}"></div>
        <div class="field full"><label>Background image</label>${mediaField(`<input type="hidden" data-section-bind="locations.image" data-media-holder value="${esc(L.image)}">`, L.image)}</div>
        <div class="item-list">${items}</div>
        <button class="add-btn" onclick="addItem('locations', { label:'', time:'', name:'', addr:'', url:'', img:'' })">+ Add location</button>
      </div>
    </div>`;
}

function renderGifts(G) {
  if (!G) G = { enabled: false, items: [] };
  const items = (G.items || []).map((g, i) => `
    <div class="item-card">
      <div class="item-card-header">
        <span class="item-card-title">Account ${i + 1}</span>
        <div class="item-card-controls">
          <button class="btn btn-icon" onclick="moveItem('gifts',${i},-1)">↑</button>
          <button class="btn btn-icon" onclick="moveItem('gifts',${i},1)">↓</button>
          <button class="btn btn-icon btn-danger" onclick="removeItem('gifts',${i})">✕</button>
        </div>
      </div>
      <div class="item-grid">
        <div class="field"><label>Bank / wallet name</label><input data-item="gifts.${i}.bank" value="${esc(g.bank)}"></div>
        <div class="field"><label>Account / IBAN / number</label><input data-item="gifts.${i}.account" value="${esc(g.account)}"></div>
      </div>
    </div>`).join('');
  return `
    <div class="section ${G.enabled === false ? 'disabled' : ''}" id="sec-gifts">
      <div class="section-header" onclick="if(!event.target.closest('.section-controls')) this.parentElement.classList.toggle('collapsed')">
        <h2>Gift Registry <span class="pill" style="margin-left:8px;">Optional</span></h2>
        <div class="section-controls">
          <label class="toggle" onclick="event.stopPropagation()">
            <input type="checkbox" ${G.enabled !== false ? 'checked' : ''} onchange="toggleSection('gifts', this.checked)">
            <span class="toggle-slider"></span>
          </label>
          <span class="chev">▾</span>
        </div>
      </div>
      <div class="section-body">
        <div class="field"><label>Section label</label><input data-section-bind="gifts.label" value="${esc(G.label)}"></div>
        <div class="field"><label>Section title</label><input data-section-bind="gifts.title" value="${esc(G.title)}"></div>
        <div class="field full"><label>Description</label><textarea data-section-bind="gifts.description">${esc(G.description)}</textarea></div>
        <div class="field full"><label>${esc(labelOf({ label: { default: 'Background image', 'marble-waltz': 'Photo under the gift details', 'polaroid-heart': 'First polaroid under the gift details', 'editorial-love-story': 'Photograph beside the gift details' } }))}</label>${mediaField(`<input type="hidden" data-section-bind="gifts.image" data-media-holder value="${esc(G.image)}">`, G.image)}</div>
        ${appliesToCurrentTemplate({ only: ['polaroid-heart'] }) ? `<div class="field full"><label>Second polaroid under the gift details</label>${mediaField(`<input type="hidden" data-section-bind="gifts.image2" data-media-holder value="${esc(G.image2)}">`, G.image2)}</div>` : ''}
        <div class="item-list">${items}</div>
        <button class="add-btn" onclick="addItem('gifts', { bank:'', account:'' })">+ Add account</button>
        <p class="field-help" style="grid-column:1/-1;">Disable the whole section if your customer doesn't want to share any account.</p>
      </div>
    </div>`;
}

function renderCustomSections(arr) {
  const items = arr.map((s, i) => `
    <div class="section ${s.enabled === false ? 'disabled' : ''}" id="sec-custom-${i}">
      <div class="section-header" onclick="if(!event.target.closest('.section-controls')) this.parentElement.classList.toggle('collapsed')">
        <h2>Custom Page ${i + 1}${s.title ? ' — ' + esc(s.title) : ''}</h2>
        <div class="section-controls">
          <label class="toggle" onclick="event.stopPropagation()">
            <input type="checkbox" ${s.enabled !== false ? 'checked' : ''} onchange="toggleSection('custom-${i}', this.checked)">
            <span class="toggle-slider"></span>
          </label>
          <button class="btn btn-icon" onclick="event.stopPropagation(); moveCustom(${i}, -1)">↑</button>
          <button class="btn btn-icon" onclick="event.stopPropagation(); moveCustom(${i}, 1)">↓</button>
          <button class="btn btn-icon btn-danger" onclick="event.stopPropagation(); removeCustom(${i})">✕</button>
          <span class="chev">▾</span>
        </div>
      </div>
      <div class="section-body">
        <div class="field"><label>Small label (optional)</label><input data-item="customSections.${i}.label" value="${esc(s.label)}"></div>
        <div class="field"><label>Title</label><input data-item="customSections.${i}.title" value="${esc(s.title)}"></div>
        <div class="field full"><label>Body text</label><textarea data-item="customSections.${i}.body">${esc(s.body)}</textarea></div>
        <div class="field full"><label>Background image</label>${mediaField(`<input type="hidden" data-item="customSections.${i}.image" data-media-holder value="${esc(s.image)}">`, s.image)}</div>
      </div>
    </div>`).join('');
  return `${items}
    <button class="add-btn" style="margin-bottom:1rem;" onclick="addCustomSection()">+ Add custom page</button>`;
}

function renderRsvp(R) {
  if (!R) R = { enabled: true };
  return renderSection('rsvp', 'RSVP', R, [
    { key: 'label', label: 'Section label' },
    { key: 'title', label: 'Section title' },
    { key: 'description', label: 'Message shown above the reply buttons', full: true, type: 'textarea', only: ['wedding-daily', 'marble-waltz', 'editorial-love-story', ...CELEBRATIONS] },
    { key: 'question', label: 'Reply question (e.g. "Coming?")', only: ['wedding-daily', 'marble-waltz'] },
    { key: 'contactName', label: 'Contact person for questions (e.g. Rana, Emma\'s mum)', only: CELEBRATIONS },
    { key: 'contactPhone', label: 'Contact phone (guests get Call and WhatsApp buttons)', only: CELEBRATIONS },
    { key: 'contactLink', label: 'Social link (a URL, or an @handle for Instagram)', full: true, only: CELEBRATIONS },
    { key: 'deadline', label: 'Reservation deadline', type: 'date' },
    { key: 'buttonText', label: 'Submit button text' },
    { key: 'acceptMessage', label: 'Message shown when a guest ACCEPTS', full: true, type: 'textarea' },
    { key: 'declineMessage', label: 'Message shown when a guest DECLINES', full: true, type: 'textarea' },
    { key: 'image', full: true, image: true,
      label: { default: 'Background image', 'wedding-daily': 'Photograph printed above the reply' } }
  ]);
}

function renderFamilies(F) {
  if (!F) F = { enabled: false, items: [] };
  const items = (F.items || []).map((x, i) => `
    <div class="item-card">
      <div class="item-card-header">
        <span class="item-card-title">Family ${i + 1}</span>
        <div class="item-card-controls">
          <button class="btn btn-icon" onclick="moveItem('families',${i},-1)">↑</button>
          <button class="btn btn-icon" onclick="moveItem('families',${i},1)">↓</button>
          <button class="btn btn-icon btn-danger" onclick="removeItem('families',${i})">✕</button>
        </div>
      </div>
      <div class="item-grid">
        <div class="field"><label>Card label (e.g. Mr. &amp; Mrs.)</label><input data-item="families.${i}.label" value="${esc(x.label)}"></div>
        <div class="field"><label>Names</label><input data-item="families.${i}.names" value="${esc(x.names)}"></div>
      </div>
    </div>`).join('');
  return `
    <div class="section ${F.enabled === false ? 'disabled' : ''}" id="sec-families">
      <div class="section-header" onclick="if(!event.target.closest('.section-controls')) this.parentElement.classList.toggle('collapsed')">
        <h2>Families</h2>
        <div class="section-controls">
          <label class="toggle" onclick="event.stopPropagation()">
            <input type="checkbox" ${F.enabled !== false ? 'checked' : ''} onchange="toggleSection('families', this.checked)">
            <span class="toggle-slider"></span>
          </label>
          <span class="chev">▾</span>
        </div>
      </div>
      <div class="section-body">
        <div class="field full"><label>Outro line (e.g. "Together with their families")</label><input data-section-bind="families.label" value="${esc(F.label)}"></div>
        ${appliesToCurrentTemplate({ only: ['editorial-love-story'] }) ? `<div class="field full"><label>Photograph behind the invitation page (full screen)</label>${mediaField(`<input type="hidden" data-section-bind="families.image" data-media-holder value="${esc(F.image)}">`, F.image)}</div>` : ''}
        <div class="item-list">${items}</div>
        <button class="add-btn" onclick="addItem('families', { label:'Mr. & Mrs.', names:'' })">+ Add family</button>
      </div>
    </div>`;
}

// Polaroid Heart's cover collage — the photos arranged into the heart, in order. Fewer photos than
// the heart has places is fine: the template repeats them to fill it.
function renderCollage(C) {
  const list = (C && C.collage) || [];
  const items = list.map((x, i) => `
    <div class="item-card">
      <div class="item-card-header">
        <span class="item-card-title">Photo ${i + 1}${i === 0 ? ' — the large one in the centre' : ''}</span>
        <div class="item-card-controls">
          <button class="btn btn-icon" onclick="moveItem('cover.collage',${i},-1)">↑</button>
          <button class="btn btn-icon" onclick="moveItem('cover.collage',${i},1)">↓</button>
          <button class="btn btn-icon btn-danger" onclick="removeItem('cover.collage',${i})">✕</button>
        </div>
      </div>
      <div class="item-grid">
        <div class="field full"><label>Image</label>${mediaField(`<input type="hidden" data-item="cover.collage.${i}.url" data-media-holder value="${esc(x.url)}">`, x.url)}</div>
      </div>
    </div>`).join('');
  return `
    <div class="section" id="sec-collage">
      <div class="section-header" onclick="this.parentElement.classList.toggle('collapsed')">
        <h2>Heart Collage <span class="pill" style="margin-left:8px;">${list.length} photos</span></h2>
        <div class="section-controls"><span class="chev">▾</span></div>
      </div>
      <div class="section-body">
        <p class="field-help" style="grid-column:1/-1;">The photos that form the heart on the cover, in order — the first is the large one in the centre. The heart has 18 places; with fewer photos they repeat to fill it.</p>
        <div class="item-list">${items}</div>
        <button class="add-btn" onclick="addItem('cover.collage', { url:'', caption:'' })">+ Add photo</button>
      </div>
    </div>`;
}

function renderGallery(G) {
  if (!G) G = { enabled: false, items: [] };
  const items = (G.items || []).map((x, i) => `
    <div class="item-card">
      <div class="item-card-header">
        <span class="item-card-title">Photo ${i + 1}</span>
        <div class="item-card-controls">
          <button class="btn btn-icon" onclick="moveItem('gallery',${i},-1)">↑</button>
          <button class="btn btn-icon" onclick="moveItem('gallery',${i},1)">↓</button>
          <button class="btn btn-icon btn-danger" onclick="removeItem('gallery',${i})">✕</button>
        </div>
      </div>
      <div class="item-grid">
        <div class="field full"><label>Image</label>${mediaField(`<input type="hidden" data-item="gallery.${i}.url" data-media-holder value="${esc(x.url)}">`, x.url)}</div>
        <div class="field full"><label>Caption (optional)</label><input data-item="gallery.${i}.caption" value="${esc(x.caption)}"></div>
      </div>
    </div>`).join('');
  return `
    <div class="section ${G.enabled === false ? 'disabled' : ''}" id="sec-gallery">
      <div class="section-header" onclick="if(!event.target.closest('.section-controls')) this.parentElement.classList.toggle('collapsed')">
        <h2>Photo Gallery</h2>
        <div class="section-controls">
          <label class="toggle" onclick="event.stopPropagation()">
            <input type="checkbox" ${G.enabled !== false ? 'checked' : ''} onchange="toggleSection('gallery', this.checked)">
            <span class="toggle-slider"></span>
          </label>
          <span class="chev">▾</span>
        </div>
      </div>
      <div class="section-body">
        <div class="field"><label>Section label</label><input data-section-bind="gallery.label" value="${esc(G.label)}"></div>
        <div class="field"><label>Section title</label><input data-section-bind="gallery.title" value="${esc(G.title)}"></div>
        ${appliesToCurrentTemplate({ only: ['marble-waltz'] }) ? `<div class="field full"><label>Feature video (large centre plate — optional, muted and looping)</label>${mediaField(`<input type="hidden" data-section-bind="gallery.video" data-media-holder value="${esc(G.video)}">`, G.video, 'video')}</div>` : ''}
        <div class="item-list">${items}</div>
        <button class="add-btn" onclick="addItem('gallery', { url:'', caption:'' })">+ Add photo</button>
      </div>
    </div>`;
}

function renderTimeline(T) {
  if (!T) T = { enabled: false, items: [] };
  const items = (T.items || []).map((x, i) => `
    <div class="item-card">
      <div class="item-card-header">
        <span class="item-card-title">Step ${i + 1}</span>
        <div class="item-card-controls">
          <button class="btn btn-icon" onclick="moveItem('timeline',${i},-1)">↑</button>
          <button class="btn btn-icon" onclick="moveItem('timeline',${i},1)">↓</button>
          <button class="btn btn-icon btn-danger" onclick="removeItem('timeline',${i})">✕</button>
        </div>
      </div>
      <div class="item-grid">
        <div class="field"><label>Time (e.g. 6:30 PM)</label><input data-item="timeline.${i}.time" value="${esc(x.time)}"></div>
        <div class="field"><label>Icon (emoji)</label><input data-item="timeline.${i}.icon" value="${esc(x.icon)}"></div>
        <div class="field"><label>Title</label><input data-item="timeline.${i}.title" value="${esc(x.title)}"></div>
        <div class="field"><label>Subtitle / venue</label><input data-item="timeline.${i}.subtitle" value="${esc(x.subtitle)}"></div>
        <div class="field full"><label>Location URL <span style="opacity:.5">(optional — shows a Location button)</span></label><input data-item="timeline.${i}.url" value="${esc(x.url)}" placeholder="https://maps.google.com/..."></div>
      </div>
    </div>`).join('');
  return `
    <div class="section ${T.enabled === false ? 'disabled' : ''}" id="sec-timeline">
      <div class="section-header" onclick="if(!event.target.closest('.section-controls')) this.parentElement.classList.toggle('collapsed')">
        <h2>Wedding Timeline</h2>
        <div class="section-controls">
          <label class="toggle" onclick="event.stopPropagation()">
            <input type="checkbox" ${T.enabled !== false ? 'checked' : ''} onchange="toggleSection('timeline', this.checked)">
            <span class="toggle-slider"></span>
          </label>
          <span class="chev">▾</span>
        </div>
      </div>
      <div class="section-body">
        <div class="field"><label>Section label</label><input data-section-bind="timeline.label" value="${esc(T.label)}"></div>
        <div class="field"><label>Section title</label><input data-section-bind="timeline.title" value="${esc(T.title)}"></div>
        <div class="item-list">${items}</div>
        <button class="add-btn" onclick="addItem('timeline', { time:'', icon:'✦', title:'', subtitle:'', url:'' })">+ Add step</button>
      </div>
    </div>`;
}

// dynamic items handler
// A repeatable list usually lives at <section>.items, with its inputs bound as
// "<section>.<index>.<key>". A few lists live under their own key inside a section instead —
// Polaroid Heart's cover.collage — and are bound as "<section>.<list>.<index>.<key>".
function listAt(listPath, create) {
  const d = currentInv.data;
  const [sec, key = 'items'] = listPath.split('.');
  d[sec] = d[sec] || { enabled: true };
  if (create && !Array.isArray(d[sec][key])) d[sec][key] = [];
  return d[sec][key] || [];
}

document.addEventListener('input', e => {
  const t = e.target;
  if (!t.dataset.item || !currentInv) return;
  const path = t.dataset.item.split('.');
  const d = currentInv.data;
  if (path[0] === 'customSections') {
    d.customSections = d.customSections || [];
    d.customSections[parseInt(path[1])][path[2]] = t.value;
  } else {
    const nested = path.length === 4;
    const list = listAt(nested ? path[0] + '.' + path[1] : path[0], true);
    list[parseInt(path[nested ? 2 : 1])][path[nested ? 3 : 2]] = t.value;
  }
  dirty = true;
});

function addItem(listPath, blank) {
  listAt(listPath, true).push(blank);
  dirty = true; renderEditor();
}
function removeItem(listPath, idx) {
  listAt(listPath).splice(idx, 1);
  dirty = true; renderEditor();
}
function moveItem(listPath, idx, dir) {
  const arr = listAt(listPath);
  const j = idx + dir;
  if (j < 0 || j >= arr.length) return;
  [arr[idx], arr[j]] = [arr[j], arr[idx]];
  dirty = true; renderEditor();
}
function addCustomSection() {
  currentInv.data.customSections = currentInv.data.customSections || [];
  currentInv.data.customSections.push({ enabled: true, label: '', title: 'New section', body: '', image: '' });
  dirty = true; renderEditor();
}
async function removeCustom(idx) {
  if (!await UI.confirm({ title: 'Remove this custom page?', message: 'Its title, text and picture are removed from the invitation when you save.', ok: 'Remove', danger: true })) return;
  currentInv.data.customSections.splice(idx, 1);
  dirty = true; renderEditor();
}
function moveCustom(idx, dir) {
  const arr = currentInv.data.customSections;
  const j = idx + dir;
  if (j < 0 || j >= arr.length) return;
  [arr[idx], arr[j]] = [arr[j], arr[idx]];
  dirty = true; renderEditor();
}

