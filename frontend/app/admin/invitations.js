// admin — invitations. Part of admin.html; the files load in order as classic scripts and share
// one global scope (inline onclick handlers call these functions by name).
// ════════════════════════════════════════════════════════
// INVITATIONS LIST
// ════════════════════════════════════════════════════════
async function refreshInvitations() {
  try {
    invitations = await api('GET', '/api/admin/invitations');
    renderInvitationList();
  } catch (e) { toast(e.message, 'error'); }
}

function renderInvitationList() {
  const q = (document.getElementById('search')?.value || '').toLowerCase().trim();
  const c = document.getElementById('invitationList');
  const list = invitations.filter(i =>
    !q || i.title.toLowerCase().includes(q) || i.slug.toLowerCase().includes(q));
  if (!list.length) {
    c.innerHTML = `<div class="empty-state">${q ? 'No matches.' : 'No invitations yet. Click <strong>+ New</strong>.'}</div>`;
    return;
  }
  c.innerHTML = list.map(p => `
    <div class="person-item ${p.id === currentId ? 'active' : ''}" onclick="selectInvitation('${esc(p.id)}')">
      <div class="person-name">${esc(p.title)}</div>
      <div class="person-meta">
        <span class="badge-status badge-${p.status.toLowerCase()}">${esc(p.status)}</span>
        <span>?id=${esc(p.slug)}</span>
        <span>· ${p.rsvpCount} rsvp${p.rsvpCount === 1 ? '' : 's'}</span>
      </div>
      <div class="person-meta">
        <span class="badge-template${p.templateName ? '' : ' unassigned'}" title="Template used by this invitation">${esc(p.templateName || 'Not Assigned')}</span>
        ${p.templateEventType ? `<span>· ${esc(p.templateEventType)}</span>` : ''}
      </div>
    </div>`).join('');
}

async function selectInvitation(id) {
  if (dirty && currentId !== id && !await UI.confirm({ title: 'Discard unsaved changes?', message: 'The edits you have not saved will be lost.', ok: 'Discard', danger: true })) return;
  currentId = id; dirty = false;
  renderInvitationList();
  try {
    currentInv = await api('GET', `/api/admin/invitations/${id}`);
    renderEditor();
  } catch (e) { toast(e.message, 'error'); }
}

async function newInvitation() {
  if (dirty && !await UI.confirm({ title: 'Discard unsaved changes?', message: 'The edits you have not saved will be lost.', ok: 'Discard', danger: true })) return;

  if (!templates.length) await refreshTemplates();
  if (!templates.length) { toast('No templates available', 'error'); return; }

  // Template and title in one form.
  const active = templates.filter(t => t.isActive !== false);
  const pool = active.length ? active : templates;
  const v = await UI.form({
    title: 'New invitation',
    fields: [
      { name: 'template', label: 'Template', value: pool[0].id,
        options: pool.map(t => ({ value: t.id, label: t.eventType ? `${t.name} · ${t.eventType}` : t.name })) },
      { name: 'title', label: 'Title', required: true, placeholder: 'e.g. Charbel & Marianne', maxLength: 200 }
    ],
    ok: 'Create invitation'
  });
  if (!v) return;
  const tpl = pool.find(t => t.id === v.template) || pool[0];
  const title = v.title;
  const slug = slugify(title);
  try {
    const data = clone(tpl.data);
    data.title = title;
    if (data.cover) data.cover.names = title;
    const created = await api('POST', '/api/admin/invitations', {
      title, slug, templateId: tpl.id, eventDate: data.countdown?.date || null, data
    });
    await refreshInvitations();
    selectInvitation(created.id);
    toast('Invitation created', 'success');
  } catch (e) { toast(e.message, 'error'); }
}

// ════════════════════════════════════════════════════════
// EDITOR
// ════════════════════════════════════════════════════════
function renderEditor() {
  const el = document.getElementById('editor');
  if (!currentInv) {
    el.innerHTML = '<div class="empty-state">Select an invitation, or click <strong>+ New</strong>.</div>';
    return;
  }
  const inv = currentInv;
  const d = inv.data;
  const publicUrl = `${publicBase()}?id=${encodeURIComponent(inv.slug)}`;

  el.innerHTML = `
    <div class="editor-header">
      <input class="editor-title-input" id="ed-title" value="${esc(inv.title)}" oninput="onTitleChange(this.value)">
      <span class="pill">${esc(inv.status)}</span>
      <div class="header-actions">
        <button class="btn" onclick="openPreview(false)">Preview</button>
        ${inv.status === 'Published'
          ? `<button class="btn btn-ghost" onclick="unpublishInvitation()">Unpublish</button>`
          : `<button class="btn btn-success" onclick="publishInvitation()">Publish</button>`}
        <button class="btn btn-danger" onclick="deleteInvitation()">Delete</button>
      </div>
    </div>

    <div class="section">
      <div class="section-header"><h2>Public Link</h2></div>
      <div class="section-body" style="grid-template-columns: 1fr;">
        <div class="field full">
          <label>URL (only works once published)</label>
          <div class="url-row">
            <input id="url-public" value="${esc(publicUrl)}" readonly>
            <button class="btn" onclick="copy(document.getElementById('url-public').value)">Copy</button>
          </div>
        </div>
        <div class="field full">
          <label>Slug (for URL)</label>
          <input data-bind="slug" value="${esc(inv.slug)}" oninput="onFieldChange(this)">
        </div>
        <div class="field">
          <label>Event date</label>
          <input type="date" min="${DATE_MIN}" max="${DATE_MAX}" data-bind="eventDate" value="${esc((inv.eventDate || '').slice(0, 10))}" oninput="onFieldChange(this)">
        </div>
        <div class="field">
          <label>Max attendees per RSVP</label>
          <input type="number" min="1" data-bind="maxAttendees" value="${esc(inv.maxAttendees)}" oninput="onFieldChange(this)">
        </div>
        <div class="field full">
          <label>Guest seating</label>
          <!-- The .toggle class is a fixed 36x20 box whose slider is position:absolute inset:0,
               so it must wrap the checkbox ONLY. Putting the caption inside it (an earlier
               attempt) painted the slider straight over the text. The caption and the state word
               are siblings instead.
               Also deliberately NOT data-bind: that handler is whitelisted to
               slug/eventDate/maxAttendees and reads input.value, which is "on" for a checkbox
               whatever its state. Writing the model from onchange is what toggleSection does. -->
          <div class="seat-toggle-row ${inv.seatingEnabled ? 'on' : ''}" id="seat-toggle-row">
            <label class="toggle">
              <input type="checkbox" id="seat-toggle-input"
                     ${inv.seatingEnabled ? 'checked' : ''} onchange="toggleSeating(this.checked)">
              <span class="toggle-slider"></span>
            </label>
            <span class="seat-toggle-state" id="seat-toggle-state">${inv.seatingEnabled ? 'ON' : 'OFF'}</span>
            <span class="seat-toggle-caption">Let the couple assign guests to tables</span>
          </div>
          <p class="seat-toggle-help" id="seat-toggle-help">
            ${inv.seatingEnabled
              ? 'The couple sees a Seating tab with a QR code guests scan at the venue to find their table.'
              : 'Off — the couple has no Seating tab. Turning this on adds one, with a QR code for guests.'}
          </p>
        </div>
      </div>
    </div>

    <div id="client-account-card"></div>

    ${renderSection('cover', 'Cover Page', d.cover, [
      { key: 'eventLabel',
        label: { default: 'Event type', '@birthday': 'Age they are turning (e.g. 30) — shown large',
                 '@engagement': 'Small line above the names (e.g. The engagement of)',
                 '@baby-shower': 'Small label (e.g. Baby Shower)', '@graduation': 'Class line (e.g. Class of 2026)' } },
      { key: 'names',
        label: { default: 'Couple / host names', '@birthday': 'Name of the birthday person',
                 '@engagement': 'Couple names (e.g. Sarah & Daniel)', '@baby-shower': 'Parents\' names, or the baby\'s name',
                 '@graduation': 'Graduate\'s name' } },
      { key: 'tagline', label: 'Tagline' },
      { key: 'buttonText', label: 'Open button text' },
      { key: 'hostIntro', label: { default: 'Host intro line', '@graduation': 'Short line under the name (e.g. is graduating)' } },
      { key: 'hostOutro', label: { default: 'Host outro line', '@birthday': 'Closing line (e.g. Dress code: comfy & colourful)' } },
      { key: 'hostText', full: true,
        label: { default: 'Hosting families', '@birthday': 'Hosted by (optional)', '@baby-shower': 'Hosted by (optional)',
                 '@graduation': 'Degree and school (e.g. BSc Architecture · AUB)' } },
      { key: 'greeting', label: 'Greeting prefix (e.g. "Dear")', only: ['elegant-noir', 'blush-lilac', 'wedding-daily'] },
      { key: 'sealImage', label: { default: 'Wax-seal image', 'blush-lilac': 'Wax-seal photo (optional — leave empty for the couple\'s initials in wax)' }, image: true, only: ['elegant-noir', 'blush-lilac'] },
      { key: 'mastheadTitle', label: 'Newspaper masthead (e.g. "The Wedding Daily")', only: ['wedding-daily'] },
      { key: 'editionLabel', label: 'Edition label (e.g. "Special Edition")', only: ['wedding-daily'] },
      { key: 'headline', full: true, only: ['wedding-daily', 'marble-waltz', 'polaroid-heart', 'editorial-love-story', ...CELEBRATIONS],
        label: { default: 'Headline', 'wedding-daily': 'Front-page headline (e.g. "Top Story of the Year")',
                 '@birthday': 'Event title (e.g. Emma\'s 30th Birthday)', '@engagement': 'Event title (e.g. Engagement Celebration)',
                 '@baby-shower': 'Event title (e.g. Baby Smith is coming)', '@graduation': 'Event title (e.g. Congratulations, Alex!)',
                 'marble-waltz': 'Heading above the names (e.g. "Join Us")',
                 'polaroid-heart': 'Heading of the "&" spread (e.g. "Celebrate with us our forever")',
                 'editorial-love-story': 'Cover kicker (e.g. "The Wedding Issue")' } },
      { key: 'image', full: true, image: true,
        label: { default: 'Cover image', 'marble-waltz': 'Cover illustration or photo (a drawn couple by default)',
                 'polaroid-heart': 'First photo in the "&" spread',
                 'editorial-love-story': 'Cover photograph (full screen)' } },
      { key: 'video', label: 'Cover background video (optional — muted, looping; overrides the image)', full: true, video: true }
    ])}

    ${currentTemplateKey() === 'polaroid-heart' ? renderCollage(d.cover) : ''}

    ${renderSection('countdown', 'Date & Countdown', d.countdown, [
      { key: 'date', label: { default: 'Wedding date', '@birthday': 'Event date', '@engagement': 'Event date', '@baby-shower': 'Event date', '@graduation': 'Event date' }, type: 'date' },
      { key: 'time', label: { default: 'Wedding time (24h — e.g. 17:30)', '@birthday': 'Start time (24h — e.g. 16:00)', '@engagement': 'Start time (24h — e.g. 19:30)', '@baby-shower': 'Start time (24h — e.g. 11:00)', '@graduation': 'Start time (24h — e.g. 18:00)' }, type: 'time' },
      { key: 'label', label: 'Section label' },
      { key: 'description', label: 'Description / venue line', full: true, type: 'textarea' },
      { key: 'image', full: true, image: true,
        label: { default: 'Background image', 'wedding-daily': 'Photograph of the couple (printed under their names)',
                 'blush-lilac': 'Photo of the couple (fills the countdown, behind the numbers)',
                 'polaroid-heart': 'Second photo in the "&" spread',
                 'editorial-love-story': 'Photograph beside the date' } }
    ], 'The countdown runs to the <strong>Wedding date</strong> and <strong>time</strong>. The date is the same one as <strong>Event date</strong> in Public Link — edit either and the other follows. Leave the time blank for midnight. The time is read as the wedding\'s local time, so guests in other countries count down to the real moment of the ceremony.')}

    ${renderFamilies(d.families)}
    ${renderGallery(d.gallery)}
    ${renderLocations(d.locations)}
    ${renderTimeline(d.timeline)}
    ${renderGifts(d.gifts)}
    ${renderCustomSections(d.customSections || [])}
    ${renderRsvp(d.rsvp)}
    ${renderSection('memories', 'Share Memories', d.memories || { enabled: false }, [
      { key: 'title', label: 'Title' },
      { key: 'buttonText', label: 'Button text' },
      { key: 'url', label: 'Shared album / upload link', full: true },
      { key: 'description', label: 'Description', full: true, type: 'textarea' }
    ])}
    ${renderSection('music', 'Background Music', d.music || { enabled: false }, [
      { key: 'url', label: 'Audio file URL (mp3) or YouTube link', full: true }
    ])}

    <div class="footer-actions">
      <button class="btn btn-primary" onclick="saveCurrent()">Save</button>
      <button class="btn" onclick="openPreview(true)">Preview</button>
      <button class="btn" onclick="reloadCurrent()">Discard changes</button>
    </div>
  `;

  // wire scalar fields
  el.querySelectorAll('[data-bind]').forEach(input => {
    input.addEventListener('input', () => {
      const k = input.dataset.bind;
      const val = input.type === 'number' ? Number(input.value) : input.value;
      if (k === 'slug' || k === 'eventDate' || k === 'maxAttendees') inv[k] = val;
      if (k === 'eventDate') syncEventDate(val);
      dirty = true;
      if (input.dataset.preview) {
        const img = document.getElementById(input.dataset.preview);
        if (img) img.src = val;
      }
    });
  });

  // wire scalar fields in sections (they use "section.key" path on data)
  el.querySelectorAll('[data-section-bind]').forEach(input => {
    input.addEventListener('input', () => {
      const [sec, key] = input.dataset.sectionBind.split('.');
      d[sec] = d[sec] || {};
      d[sec][key] = input.type === 'number' ? Number(input.value) : input.value;
      // The wedding date is shown in two places (Public Link → Event date, and Date & Countdown).
      // saveCurrent() copies eventDate over countdown.date on the way out, so editing the countdown
      // field alone would be silently discarded unless it writes back to eventDate too.
      if (sec === 'countdown' && key === 'date') syncCountdownDate(input.value);
      if (sec === 'countdown' && (key === 'date' || key === 'time')) stampCountdownTimezone();
      dirty = true;
      if (input.dataset.preview) {
        const img = document.getElementById(input.dataset.preview);
        if (img) img.src = input.value;
      }
    });
  });

  renderClientAccountCard();
  bindMediaHandlers();
}

// NOTE: Per-guest personal links (name-based, one per guest) are created and shared from the
// couple's dashboard Guest List, which is the single global invitation-URL mechanism. The admin
// editor intentionally exposes only the one public invitation URL above (the "Public Link" slug).

// The event date is entered once (Public Link section) and mirrored into every section that
// shows it — currently the Countdown/Event-Date section — so there is no duplicate manual entry.
function syncEventDate(val) {
  if (!currentInv) return;
  const day = (val || '').slice(0, 10);
  const d = currentInv.data;
  d.countdown = d.countdown || {};
  d.countdown.date = day;
  const cd = document.getElementById('f-countdown-date');
  if (cd) cd.value = day;
  stampCountdownTimezone();   // the offset depends on the date (summer/winter time)
  dirty = true;
}

// The other direction: the Date & Countdown section's own date field writes back to the single
// event date, so whichever field the admin edits is the one that survives the save.
function syncCountdownDate(val) {
  if (!currentInv) return;
  const day = (val || '').slice(0, 10);
  currentInv.eventDate = day;
  const ed = document.querySelector('[data-bind="eventDate"]');
  if (ed) ed.value = day;
  dirty = true;
}

// A date and a time on their own do not identify a moment — "17:30 on 12 June" means a different
// instant in Beirut than in London. Recording the offset that was in force where the admin is, on
// that date, turns the pair into an absolute instant the invitation can count down to from any
// timezone. Measured on the wedding date itself, so summer/winter time is already accounted for.
function stampCountdownTimezone() {
  if (!currentInv) return;
  const cd = currentInv.data.countdown || {};
  const [y, mo, da] = (cd.date || '').split('-').map(Number);
  if (!y || !mo || !da) { cd.tzOffset = null; return; }
  const [hh, mi] = (cd.time || '00:00').split(':').map(Number);
  cd.tzOffset = new Date(y, mo - 1, da, hh || 0, mi || 0).getTimezoneOffset();
  currentInv.data.countdown = cd;
}

function onTitleChange(val) {
  if (!currentInv) return;
  currentInv.title = val;
  if (currentInv.data.cover) currentInv.data.cover.names = val;
  dirty = true;
}
function onFieldChange() { dirty = true; }

// ── Section renderers ───────────────────────────────────
