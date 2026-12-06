// admin — publishing. Part of admin.html; the files load in order as classic scripts and share
// one global scope (inline onclick handlers call these functions by name).
// ════════════════════════════════════════════════════════
// SAVE / PUBLISH / DELETE
// ════════════════════════════════════════════════════════
async function saveCurrent() {
  if (!currentInv) return;
  // Keep the single event date mirrored into the countdown before persisting. The countdown object
  // is created when it is missing rather than skipped: without it the server stores no Countdown
  // section at all, so the wedding date survives only on the invitation row and never reaches a
  // template that reads it from the section data.
  if (currentInv.eventDate) {
    currentInv.data.countdown = currentInv.data.countdown || {};
    currentInv.data.countdown.date = currentInv.eventDate.slice(0, 10);
  }
  try {
    const res = await api('PUT', `/api/admin/invitations/${currentInv.id}`, {
      title: currentInv.title,
      slug: currentInv.slug,
      eventType: currentInv.eventType,
      eventDate: currentInv.eventDate || null,
      maxAttendees: currentInv.maxAttendees,
      seatingEnabled: !!currentInv.seatingEnabled,
      data: currentInv.data,
      // The version this editor loaded: a save made after someone else's is refused, not merged.
      expectedVersion: currentInv.contentVersion
    });
    if (res && typeof res.contentVersion === 'number') currentInv.contentVersion = res.contentVersion;
    dirty = false;
    toast('Saved', 'success');
    await refreshInvitations();
  } catch (e) { toast(e.message, 'error'); }
}

async function reloadCurrent() {
  if (!currentInv) return;
  if (dirty && !await UI.confirm({ title: 'Discard unsaved changes?', message: 'The edits you have not saved will be lost.', ok: 'Discard', danger: true })) return;
  await selectInvitation(currentInv.id);
}

async function publishInvitation() {
  if (!currentInv) return;
  if (dirty && !await UI.confirm({ title: 'Save and publish?', message: 'You have unsaved changes. They will be saved, then the invitation goes live.', ok: 'Save and publish' })) return;
  try {
    if (dirty) await api('PUT', `/api/admin/invitations/${currentInv.id}`, {
      title: currentInv.title, slug: currentInv.slug, eventType: currentInv.eventType,
      eventDate: currentInv.eventDate || null, maxAttendees: currentInv.maxAttendees,
      seatingEnabled: !!currentInv.seatingEnabled, data: currentInv.data,
      expectedVersion: currentInv.contentVersion
    });
    await api('POST', `/api/admin/invitations/${currentInv.id}/publish`);
    dirty = false;
    toast('Published', 'success');
    await refreshInvitations();
    await selectInvitation(currentInv.id);
  } catch (e) { toast(e.message, 'error'); }
}

async function unpublishInvitation() {
  if (!currentInv) return;
  if (!await UI.confirm({ title: 'Unpublish this invitation?', message: 'The public link and every guest link stop working until you publish again.', ok: 'Unpublish', danger: true })) return;
  try {
    await api('POST', `/api/admin/invitations/${currentInv.id}/unpublish`);
    toast('Unpublished', 'success');
    await refreshInvitations();
    await selectInvitation(currentInv.id);
  } catch (e) { toast(e.message, 'error'); }
}

async function deleteInvitation() {
  if (!currentInv) return;
  if (!await UI.confirm({
    title: 'Delete this invitation?',
    message: `"${currentInv.title}", all of its RSVPs, guests, photos and the couple's account are deleted. This cannot be undone.`,
    ok: 'Delete permanently', danger: true
  })) return;
  try {
    await api('DELETE', `/api/admin/invitations/${currentInv.id}`);
    currentId = null; currentInv = null; dirty = false;
    await refreshInvitations();
    renderEditor();
    toast('Deleted', 'success');
  } catch (e) { toast(e.message, 'error'); }
}

// ════════════════════════════════════════════════════════
// CLIENT ACCOUNT (for the couple)
// ════════════════════════════════════════════════════════
async function renderClientAccountCard() {
  const c = document.getElementById('client-account-card');
  if (!currentInv) return;
  c.innerHTML = '<div class="section"><div class="section-header"><h2>Client Account</h2></div><div class="section-body" style="grid-template-columns:1fr;">Loading…</div></div>';
  try {
    const client = await api('GET', `/api/admin/invitations/${currentInv.id}/client`);
    c.innerHTML = renderExistingClient(client);
  } catch (e) {
    if (/HTTP 404|not found/i.test(e.message)) c.innerHTML = renderClientForm();
    else c.innerHTML = '';
  }
}

// ── PHONE INPUT (country code + national number) ──
// Common dialing codes (Lebanon first as the primary market). Sorted longest-first at parse time.
const DIAL_CODES = [
  ['+961','Lebanon'],['+971','UAE'],['+966','Saudi Arabia'],['+962','Jordan'],['+963','Syria'],
  ['+964','Iraq'],['+965','Kuwait'],['+968','Oman'],['+974','Qatar'],['+973','Bahrain'],
  ['+20','Egypt'],['+212','Morocco'],['+216','Tunisia'],['+213','Algeria'],['+90','Turkey'],
  ['+1','US / Canada'],['+44','UK'],['+33','France'],['+49','Germany'],['+39','Italy'],
  ['+34','Spain'],['+31','Netherlands'],['+32','Belgium'],['+41','Switzerland'],['+46','Sweden'],
  ['+45','Denmark'],['+47','Norway'],['+351','Portugal'],['+30','Greece'],['+353','Ireland'],
  ['+7','Russia'],['+380','Ukraine'],['+48','Poland'],['+91','India'],['+92','Pakistan'],
  ['+880','Bangladesh'],['+86','China'],['+81','Japan'],['+82','South Korea'],['+63','Philippines'],
  ['+62','Indonesia'],['+60','Malaysia'],['+65','Singapore'],['+61','Australia'],['+64','New Zealand'],
  ['+55','Brazil'],['+54','Argentina'],['+52','Mexico'],['+27','South Africa'],['+234','Nigeria'],
  ['+98','Iran'],['+972','Israel'],['+357','Cyprus']
];
const DEFAULT_DIAL = '+961';

// Example national-number formats per country, used as the input placeholder so the expected
// format updates when the country changes. Falls back to a generic hint.
const PHONE_EXAMPLES = {
  '+961': '71 234 567', '+971': '50 123 4567', '+966': '50 123 4567', '+962': '7 9012 3456',
  '+963': '944 567 890', '+964': '791 234 5678', '+965': '500 12345', '+968': '9212 3456',
  '+974': '3312 3456', '+973': '3600 1234', '+20': '100 123 4567', '+212': '650 123456',
  '+216': '20 123 456', '+213': '551 23 45 67', '+90': '501 234 56 78', '+1': '201 555 0123',
  '+44': '7400 123456', '+33': '6 12 34 56 78', '+49': '151 23456789', '+39': '312 345 6789',
  '+34': '612 34 56 78', '+91': '81234 56789', '+92': '301 2345678', '+972': '50 123 4567',
  '+61': '412 345 678', '+55': '11 91234 5678', '+7': '912 345 67 89', '+86': '131 2345 6789'
};
const DEFAULT_EXAMPLE = '123 456 789';
const phoneExample = code => PHONE_EXAMPLES[code] || DEFAULT_EXAMPLE;

// Split a stored "+<code><national>" into { code, national } using the longest matching code.
function parsePhone(value) {
  const v = (value || '').trim();
  if (!v) return { code: DEFAULT_DIAL, national: '' };
  const digits = v.replace(/[^\d+]/g, '');
  const byLen = [...DIAL_CODES].sort((a, b) => b[0].length - a[0].length);
  const hit = byLen.find(([c]) => digits.startsWith(c));
  return hit
    ? { code: hit[0], national: digits.slice(hit[0].length) }
    : { code: DEFAULT_DIAL, national: digits.replace(/^\+/, '') };
}

function renderPhoneField(idBase, value) {
  const p = parsePhone(value);
  const opts = DIAL_CODES.map(([c, n]) => `<option value="${c}"${c === p.code ? ' selected' : ''}>${c}  ${esc(n)}</option>`).join('');
  return `<div class="phone-field">
    <select id="${idBase}-cc" class="phone-cc" aria-label="Country code" onchange="onDialChange('${idBase}')">${opts}</select>
    <input id="${idBase}-num" class="phone-num" type="tel" inputmode="numeric" autocomplete="tel-national" placeholder="${esc(phoneExample(p.code))}" value="${esc(p.national)}">
  </div>`;
}

// When the country changes, reflect that country's expected number format in the input placeholder.
function onDialChange(idBase) {
  const cc = document.getElementById(idBase + '-cc');
  const num = document.getElementById(idBase + '-num');
  if (cc && num) num.placeholder = phoneExample(cc.value);
}

// Combine the widget into a canonical "+<code><digits>" value, or '' when no number was entered.
function readPhoneField(idBase) {
  const cc = document.getElementById(idBase + '-cc');
  const num = document.getElementById(idBase + '-num');
  if (!num) return '';
  const national = (num.value || '').replace(/\D/g, '');
  if (!national) return '';
  return (cc ? cc.value : DEFAULT_DIAL) + national;
}

function renderClientForm() {
  return `
    <div class="section">
      <div class="section-header"><h2>Client Account <span class="pill" style="margin-left:8px;">Not created yet</span></h2></div>
      <div class="section-body">
        <p class="field-help" style="grid-column:1/-1;">Create login credentials so the couple can view their dashboard. Provide <strong>at least an email or a phone number</strong> — they can log in with either. They'll be required to change the password on first login.</p>
        <div class="field"><label>Email <span style="opacity:.5">(or use phone)</span></label><input id="ca-email" type="email" placeholder="couple@example.com"></div>
        <div class="field"><label>Phone <span style="opacity:.5">(or use email)</span></label>${renderPhoneField('ca-phone', '')}</div>
        <div class="field"><label>Full name</label><input id="ca-name" placeholder="Charbel & Marianne"></div>
        <div class="field"><label>Initial password</label><input id="ca-pw" type="text" value="${randomPw()}" oninput="this.dataset.dirty=1"></div>
        <div class="field full" style="display:flex; gap:8px;">
          <button class="btn btn-primary" onclick="createClient()">Create login</button>
        </div>
      </div>
    </div>`;
}

function randomPw() {
  const chars = 'abcdefghijkmnpqrstuvwxyz23456789';
  let s = '';
  for (let i = 0; i < 10; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return s;
}

async function createClient() {
  const email = document.getElementById('ca-email').value.trim();
  const phone = readPhoneField('ca-phone');
  const name  = document.getElementById('ca-name').value.trim() || currentInv.title;
  const pw    = document.getElementById('ca-pw').value;
  if (!pw) { toast('Password is required', 'error'); return; }
  if (!email && !phone) { toast('Provide at least an email or a phone number', 'error'); return; }
  try {
    await api('POST', '/api/admin/clients', {
      invitationId: currentInv.id,
      email: email || null, password: pw, fullName: name, phone: phone || null
    });
    toast('Client account created', 'success');
    renderClientAccountCard();
    const loginWith = email || phone;
    await UI.alert({
      title: 'Couple account created',
      message: 'Share these sign-in details with the couple. They will be asked to choose their own password the first time they sign in.',
      copy: `Sign in: ${location.origin}/dashboard\nLogin:    ${loginWith}\nPassword: ${pw}`,
      ok: 'Done'
    });
  } catch (e) { toast(e.message, 'error'); }
}

function renderExistingClient(c) {
  return `
    <div class="section">
      <div class="section-header"><h2>Client Account</h2></div>
      <div class="section-body">
        <div class="field"><label>Email <span style="opacity:.5">(or use phone)</span></label><input id="ca-edit-email" type="email" value="${esc(c.email || '')}"></div>
        <div class="field"><label>Phone <span style="opacity:.5">(or use email)</span></label>${renderPhoneField('ca-edit-phone', c.phone || '')}</div>
        <div class="field"><label>Full name</label><input value="${esc(c.fullName)}" readonly></div>
        <div class="field"><label>Status</label><input value="${c.isActive ? 'Active' : 'Disabled'}" readonly></div>
        <div class="field"><label>Last login</label><input value="${c.lastLoginAt ? new Date(c.lastLoginAt).toLocaleString() : 'Never'}" readonly></div>
        ${c.mustChangePassword ? '<p class="field-help" style="grid-column:1/-1; color:var(--gold);">⚠ Couple has not changed their initial password yet.</p>' : ''}
        <div class="field"><label>New password <span style="opacity:.5">(leave blank to keep)</span></label><input id="ca-edit-pw" type="text" placeholder="Min. 8 characters"></div>
        <div class="field full" style="display:flex; gap:8px; align-items:center;">
          <button class="btn btn-primary" onclick="updateClientCredentials('${esc(c.id)}')">Save Changes</button>
        </div>
      </div>
    </div>`;
}

async function updateClientCredentials(clientId) {
  const email = document.getElementById('ca-edit-email')?.value.trim() ?? '';
  const phone = readPhoneField('ca-edit-phone');
  const pw    = document.getElementById('ca-edit-pw')?.value;
  if (!email && !phone) { toast('Provide at least an email or a phone number', 'error'); return; }
  // Fields are pre-filled with the current values, so send them as-is (empty = clear that method).
  const body  = { newEmail: email, newPhone: phone };
  if (pw) body.newPassword = pw;
  try {
    await api('PATCH', `/api/admin/clients/${clientId}/credentials`, body);
    toast('Client credentials updated', 'success');
    renderClientAccountCard();
  } catch (e) { toast(e.message, 'error'); }
}

