// End-to-end tests against a running stack (nginx + API + PostgreSQL), through the public URL.
//
//   node tests/e2e/e2e.mjs [baseUrl] [--security] [--no-bomb]
//
// The regression section walks every main flow: admin, couple, guest list and import, personal
// links and RSVPs, media, seating, landing page, credentials. --security adds the abuse checks
// (rate limits, unsafe links, sessions, edit conflicts, venue-sized seating bursts, image bombs,
// file cleanup). See tests/e2e/README.md for starting a throwaway stack to run it against.
//
// Settings (environment variables, all optional):
//   E2E_API_URL         the API directly, for /health              (default http://localhost:5135)
//   E2E_ADMIN_EMAIL     Super Admin the stack was seeded with      (default e2e-admin@example.test)
//   E2E_ADMIN_PASSWORD                                             (default E2eAdmin!Pass2026)
//   E2E_API_CONTAINER   API container, to check stored files       (default e2e-api)
import zlib from 'node:zlib';
import { execSync } from 'node:child_process';

const BASE = (process.argv.find(a => a.startsWith('http')) || process.env.E2E_BASE_URL || 'http://localhost:8180').replace(/\/$/, '');
const API_URL = (process.env.E2E_API_URL || 'http://localhost:5135').replace(/\/$/, '');
const API_CONTAINER = process.env.E2E_API_CONTAINER || 'e2e-api';
const SECURITY = process.argv.includes('--security');
const ADMIN = {
  email: process.env.E2E_ADMIN_EMAIL || 'e2e-admin@example.test',
  password: process.env.E2E_ADMIN_PASSWORD || 'E2eAdmin!Pass2026'
};
const RUN = Math.random().toString(36).slice(2, 8);

let pass = 0, fail = 0; const failures = [];
// Each test group gets its own client IP (the dev stack has no Caddy, so nginx forwards this),
// so rate limits exercised by one group never bleed into another.
let ipCounter = 10;
const nextIp = () => `198.51.100.${ipCounter++}`;
let IP = nextIp();

// By default the suite is an API client: it asks for bearer tokens (X-Auth-Mode) and sends them
// in Authorization. `browser: true` behaves like the web pages instead: no bearer mode, and the
// session travels in `cookie` (with `csrf` adding the X-CSRF header the pages send).
async function call(method, path, { token, body, form, headers = {}, browser = false, cookie, csrf = false } = {}) {
  const h = { 'X-Forwarded-For': IP, ...headers };
  if (!browser) h['X-Auth-Mode'] = 'bearer';
  if (token) h.Authorization = `Bearer ${token}`;
  if (cookie) h.Cookie = cookie;
  if (csrf) h['X-CSRF'] = '1';
  let payload;
  if (form) payload = form;
  else if (body !== undefined) { h['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch(BASE + path, { method, headers: h, body: payload });
  const text = await res.text();
  let json = null; try { json = text ? JSON.parse(text) : null; } catch { }
  return { status: res.status, json, text, headers: res.headers };
}
// Mailpit (the e2e stack's mail catcher): the newest message to `address`, waiting up to ~10 s.
const MAIL_API = (process.env.E2E_MAIL_API || 'http://localhost:8025').replace(/\/$/, '');
async function waitForMail(address) {
  for (let i = 0; i < 20; i++) {
    try {
      const list = await (await fetch(`${MAIL_API}/api/v1/search?query=${encodeURIComponent('to:' + address)}`)).json();
      const id = list.messages && list.messages[0] && list.messages[0].ID;
      if (id) return await (await fetch(`${MAIL_API}/api/v1/message/${id}`)).json();
    } catch { /* not up yet */ }
    await new Promise(r => setTimeout(r, 500));
  }
  return null;
}

function check(name, cond, detail = '') {
  if (cond) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; failures.push(name); console.log(`  FAIL ${name} ${detail}`); }
}
const section = t => console.log(`\n== ${t}`);

// 1x1 PNG
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
// A PNG whose header claims 20000x20000 but whose data compresses to almost nothing.
function bombPng(w = 20000, h = 20000) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = b => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 1; ihdr[9] = 0; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const raw = Buffer.alloc(h * (Math.ceil(w / 8) + 1));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}
function upload(path, token, bytes, type = 'image/png', name = 'pic.png') {
  const fd = new FormData(); fd.append('file', new Blob([bytes], { type }), name);
  return call('POST', path, { token, form: fd });
}

const ctx = {};
async function regression() {
  section('Health & public pages');
  check('api health', (await fetch(API_URL + '/health')).status === 200);
  for (const p of ['/', '/admin', '/dashboard', '/privacy-policy', '/terms-and-conditions', '/templates/wedding/serene-beige/', '/templates/birthday/arcade/index.html'])
    check(`GET ${p}`, (await call('GET', p)).status === 200);
  check('landing settings public', (await call('GET', '/api/public/landing-settings')).status === 200);
  if (SECURITY) {
    for (const p of ['/vendor/xlsx.full.min.js', '/vendor/qrcode.min.js'])
      check(`self-hosted ${p}`, (await call('GET', p)).status === 200);
    const d = await call('GET', '/invitation.html?id=x&d=abc');
    check('dispatcher page still served', d.status === 200 && d.text.includes("target.delete('d')"));
  }

  section('Admin auth');
  check('wrong admin password -> 401', (await call('POST', '/api/auth/admin/login', { body: { email: ADMIN.email, password: 'nope' } })).status === 401);
  const login = await call('POST', '/api/auth/admin/login', { body: ADMIN });
  check('admin login', login.status === 200 && login.json?.role === 'SuperAdmin', login.text);
  ctx.admin = login.json?.token;
  check('admin endpoint without token -> 401', (await call('GET', '/api/admin/invitations')).status === 401);

  section('Invitations');
  const tpls = await call('GET', '/api/admin/templates', { token: ctx.admin });
  check('list templates', tpls.status === 200 && tpls.json.length > 10, `${tpls.json?.length}`);
  const tpl = tpls.json.find(t => t.name === 'Serene Beige') || tpls.json[0];
  ctx.slug = `e2e-${RUN}`;
  const data = {
    cover: { names: 'Ana & Ben', image: '/assets/x.jpg' },
    countdown: { date: '2027-06-12', time: '17:00' },
    locations: { title: 'Where', items: [{ name: 'Chapel', addr: 'Main St', url: 'https://maps.google.com/?q=chapel' }] },
    gifts: { title: 'Gifts', items: [{ bank: 'Bank', account: 'LB00 1234' }] },
    rsvp: { maxPeople: 6, enabled: true },
    memories: { url: 'https://photos.example.com/album', buttonText: 'Share' }
  };
  const created = await call('POST', '/api/admin/invitations', { token: ctx.admin, body: { title: 'E2E Wedding', slug: ctx.slug, templateId: tpl.id, eventType: 'Wedding', eventDate: '2027-06-12', data } });
  check('create invitation', created.status === 200, created.text);
  ctx.invId = created.json?.id;
  check('duplicate slug -> 409', (await call('POST', '/api/admin/invitations', { token: ctx.admin, body: { title: 'x', slug: ctx.slug, templateId: tpl.id, data: {} } })).status === 409);
  const full = await call('GET', `/api/admin/invitations/${ctx.invId}`, { token: ctx.admin });
  check('get invitation', full.status === 200 && full.json.data.locations.items.length === 1);
  ctx.publicToken = full.json.publicToken;
  check('draft not served by slug', (await call('GET', `/api/public/invitations/${ctx.slug}`)).status === 404);
  check('draft served by public token', (await call('GET', `/api/public/invitations/${ctx.publicToken}`)).status === 200);
  const upd = await call('PUT', `/api/admin/invitations/${ctx.invId}`, { token: ctx.admin, body: { title: 'E2E Wedding', slug: ctx.slug, eventType: 'Wedding', eventDate: '2027-06-12', maxAttendees: 6, data: full.json.data, seatingEnabled: true } });
  check('update invitation + enable seating', upd.status === 200, upd.text);
  check('publish', (await call('POST', `/api/admin/invitations/${ctx.invId}/publish`, { token: ctx.admin })).status === 200);
  const pub = await call('GET', `/api/public/invitations/${ctx.slug}`);
  check('published served by slug', pub.status === 200 && pub.json.data.cover.names === 'Ana & Ben');
  check('public invitation keeps https map link', pub.json?.data?.locations?.items?.[0]?.url === 'https://maps.google.com/?q=chapel');

  section('Client account');
  ctx.clientEmail = `couple-${RUN}@example.test`;
  const cc = await call('POST', '/api/admin/clients', { token: ctx.admin, body: { invitationId: ctx.invId, email: ctx.clientEmail, password: 'Initial!Pass1', fullName: 'Ana Ben', phone: null } });
  check('create client', cc.status === 200, cc.text);
  ctx.clientId = cc.json?.id;
  const cl = await call('POST', '/api/auth/client/login', { body: { email: ctx.clientEmail.toUpperCase(), password: 'Initial!Pass1' } });
  check('client login (case-insensitive email), must change pw', cl.status === 200 && cl.json.mustChangePassword === true, cl.text);
  const cp = await call('POST', '/api/auth/client/change-password', { token: cl.json?.token, body: { newPassword: 'Couple!Pass22' } });
  check('first password change', cp.status === 200, cp.text);
  const cl2 = await call('POST', '/api/auth/client/login', { body: { email: ctx.clientEmail, password: 'Couple!Pass22' } });
  check('login with new password', cl2.status === 200 && cl2.json.mustChangePassword === false, cl2.text);
  ctx.client = cl2.json?.token;
  const ci = await call('GET', '/api/client/invitation', { token: ctx.client });
  check('client get invitation', ci.status === 200 && ci.json.slug === ctx.slug);
  ci.json.data.cover.names = 'Ana & Benjamin';
  const cu = await call('PUT', '/api/client/invitation', { token: ctx.client, body: { title: 'E2E Wedding!', data: ci.json.data } });
  check('client update invitation', cu.status === 200, cu.text);
  const ci2 = await call('GET', '/api/client/invitation', { token: ctx.client });
  check('client edit persisted, images kept', ci2.json.data.cover.names === 'Ana & Benjamin' && ci2.json.data.cover.image === '/assets/x.jpg' && ci2.json.title === 'E2E Wedding!');
  check('client cannot reach admin API', (await call('GET', '/api/admin/invitations', { token: ctx.client })).status === 403);

  section('Guest list');
  const g1 = await call('POST', '/api/client/guests', { token: ctx.client, body: { name: `Alice Tester ${RUN}`, maxAttendees: 3 } });
  check('create guest', g1.status === 200 && g1.json.slug, g1.text);
  ctx.guest = g1.json;
  check('duplicate guest -> 409', (await call('POST', '/api/client/guests', { token: ctx.client, body: { name: `alice tester ${RUN}`, maxAttendees: 1 } })).status === 409);
  check('guest over cap -> 400', (await call('POST', '/api/client/guests', { token: ctx.client, body: { name: `Big ${RUN}`, maxAttendees: 7 } })).status === 400);
  const imp = await call('POST', '/api/client/guests/import', { token: ctx.client, body: { rows: [{ row: 2, name: `Bob Tester ${RUN}`, maxAttendees: 2 }, { row: 3, name: `Alice Tester ${RUN}`, maxAttendees: 2 }, { row: 4, name: '', maxAttendees: 1 }] } });
  check('import guests', imp.status === 200 && imp.json.created === 1 && imp.json.updated === 1 && imp.json.failed.length === 1, imp.text);
  const list = await call('GET', '/api/client/guests', { token: ctx.client });
  check('list guests', list.status === 200 && list.json.length === 2);
  ctx.bob = list.json.find(g => g.name.startsWith('Bob'));
  const ren = await call('PUT', `/api/client/guests/${ctx.bob.id}`, { token: ctx.client, body: { name: `Robert Tester ${RUN}`, maxAttendees: 2 } });
  check('rename guest regenerates slug', ren.status === 200 && ren.json.slug.startsWith('robert-tester'), ren.text);
  ctx.bob = ren.json;

  section('Personal link + RSVP');
  ctx.guest = (await call('GET', '/api/client/guests', { token: ctx.client })).json.find(g => g.name.startsWith('Alice'));
  const pg = await call('GET', `/api/public/guest/${ctx.guest.slug}`);
  check('public guest link', pg.status === 200 && pg.json.guest.name === ctx.guest.name && pg.json.guest.maxAttendees === 2);
  check('unknown guest link -> 404', (await call('GET', `/api/public/guest/nobody-${RUN}`)).status === 404);
  const r1 = await call('POST', `/api/public/invitations/${ctx.slug}/rsvp`, { body: { response: 'yes', partySize: 2, guestToken: ctx.guest.slug, guests: [{ fullName: 'Alice' }, { fullName: 'Al Plus' }], message: 'See you' } });
  check('personal RSVP yes', r1.status === 200, r1.text);
  check('personal RSVP over allowance -> 400', (await call('POST', `/api/public/invitations/${ctx.slug}/rsvp`, { body: { response: 'yes', partySize: 3, guestToken: ctx.guest.slug, guests: [] } })).status === 400);
  const r2 = await call('POST', `/api/public/invitations/${ctx.slug}/rsvp`, { body: { response: 'yes', partySize: 2, guestToken: ctx.guest.slug, guests: [{ fullName: 'Alice' }, { fullName: 'Al Plus' }] } });
  check('re-RSVP overwrites', r2.status === 200 && r2.json.rsvpId === r1.json?.rsvpId);
  check('RSVP bad response -> 400', (await call('POST', `/api/public/invitations/${ctx.slug}/rsvp`, { body: { response: 'maybe', partySize: 1, guests: [] } })).status === 400);
  check('anonymous RSVP no', (await call('POST', `/api/public/invitations/${ctx.slug}/rsvp`, { body: { response: 'no', partySize: 0, contactName: 'Walk In', guests: [] } })).status === 200);
  const bobR = await call('POST', `/api/public/invitations/${ctx.slug}/rsvp`, { body: { response: 'yes', partySize: 1, guestToken: ctx.bob.slug, guests: [{ fullName: 'Robert' }] } });
  check('second guest RSVP', bobR.status === 200, bobR.text);
  const sum = await call('GET', '/api/client/dashboard/summary', { token: ctx.client });
  check('dashboard summary', sum.status === 200 && sum.json.attending === 2 && sum.json.declined === 1 && sum.json.totalSeats === 3, sum.text);
  const att = await call('GET', '/api/client/dashboard/attendees?response=yes', { token: ctx.client });
  check('attendees filter', att.status === 200 && att.json.length === 2);
  check('admin sees rsvps', (await call('GET', `/api/admin/invitations/${ctx.invId}/rsvps`, { token: ctx.admin })).json.length === 3);

  section('Media');
  const up = await upload('/api/client/media', ctx.client, PNG);
  check('upload image', up.status === 200 && up.json.contentType === 'image/webp', up.text);
  ctx.media = up.json;
  check('upload unsupported type -> 400', (await upload('/api/client/media', ctx.client, Buffer.from('<html>'), 'text/html', 'x.html')).status === 400);
  check('upload garbage as png -> 400', (await upload('/api/client/media', ctx.client, Buffer.from('not an image at all'), 'image/png')).status === 400);
  const mg = await call('GET', ctx.media.url);
  check('public media served', mg.status === 200 && mg.headers.get('content-type').startsWith('image/webp'));
  check('media list', (await call('GET', '/api/client/media', { token: ctx.client })).json.length === 1);

  section('Seating');
  const plan = await call('GET', '/api/client/seating', { token: ctx.client });
  check('seating plan', plan.status === 200 && plan.json.enabled && plan.json.seatingToken, plan.text);
  ctx.seatToken = plan.json.seatingToken;
  check('set tables', (await call('PUT', '/api/client/seating/settings', { token: ctx.client, body: { tableCount: 5 } })).status === 200);
  check('assign party', (await call('POST', '/api/client/seating/assign-party', { token: ctx.client, body: { guestId: ctx.guest.id, tableNumber: 2 } })).status === 200);
  check('assign bad table -> 400', (await call('POST', '/api/client/seating/assign-party', { token: ctx.client, body: { guestId: ctx.guest.id, tableNumber: 9 } })).status === 400);
  const seatUpd = await call('PUT', `/api/client/seating/guests/${ctx.guest.id}`, { token: ctx.client, body: { seats: [{ seatIndex: 2, label: 'Al Plus', tableNumber: 3 }] } });
  check('per-seat assignment', seatUpd.status === 200 && seatUpd.json.seats.find(s => s.seatIndex === 2).tableNumber === 3, seatUpd.text);
  const map = await call('PUT', '/api/client/seating/map', { token: ctx.client, body: { enabled: true, mediaId: ctx.media.id, markers: [{ table: 2, x: 0.5, y: 0.5 }] } });
  check('save seating map', map.status === 200, map.text);
  IP = nextIp();
  const sinfo = await call('GET', `/api/public/seating/${ctx.seatToken}`);
  check('public seating info + map', sinfo.status === 200 && sinfo.json.map?.markers?.length === 1, sinfo.text);
  const ss = await call('GET', `/api/public/seating/${ctx.seatToken}/search?q=alice`);
  check('seating search', ss.status === 200 && ss.json.results.some(r => r.tableNumber === 2), ss.text);
  const st = await call('GET', `/api/public/seating/${ctx.seatToken}/table/3`);
  check('table listing', st.status === 200 && st.json.names.includes('Al Plus'), st.text);
  check('bad seating token -> 404', (await call('GET', '/api/public/seating/notarealtoken123')).status === 404);

  section('Landing + demo requests');
  const ls = (await call('GET', '/api/admin/landing-settings', { token: ctx.admin })).json;
  const ls2 = await call('PUT', '/api/admin/landing-settings', { token: ctx.admin, body: { ...ls, instagramUrl: 'https://instagram.com/e2e' } });
  check('landing settings save', ls2.status === 200 && ls2.json.instagramUrl === 'https://instagram.com/e2e');
  await call('PUT', '/api/admin/landing-settings', { token: ctx.admin, body: ls });
  IP = nextIp();
  const dr = await call('POST', '/api/public/demo-request', { body: { name: `E2E ${RUN}`, email: 'lead@example.test', eventType: 'Wedding', message: 'hello' } });
  check('demo request', dr.status === 200, dr.text);
  check('demo request without name -> 400', (await call('POST', '/api/public/demo-request', { body: { email: 'x@example.test' } })).status === 400);
  const drl = await call('GET', '/api/admin/demo-requests', { token: ctx.admin });
  check('admin sees demo request', drl.json.items.some(r => r.name === `E2E ${RUN}`));

  section('Activity log');
  const audit = await call('GET', `/api/admin/audit?invitationId=${ctx.invId}`, { token: ctx.admin });
  const acts = (audit.json || []).map(a => a.action);
  check('activity log lists this invitation\'s team actions',
    audit.status === 200 && ['invitation.create', 'invitation.update', 'invitation.publish', 'client.create'].every(a => acts.includes(a)), acts.join(','));
  check('activity entries carry who and from where', (audit.json || []).every(a => a.adminEmail === ADMIN.email && a.ipAddress));
  check('couple cannot read the activity log', (await call('GET', '/api/admin/audit', { token: ctx.client })).status === 403);

  section('Credentials');
  IP = nextIp();
  const ap = await call('POST', '/api/auth/admin/change-password', { token: ctx.admin, body: { currentPassword: ADMIN.password, newPassword: 'TempAdmin!2026' } });
  check('admin change password', ap.status === 200, ap.text);
  if (ap.json?.token) ctx.admin = ap.json.token;
  const ap2 = await call('POST', '/api/auth/admin/login', { body: { email: ADMIN.email, password: 'TempAdmin!2026' } });
  check('admin login with new password', ap2.status === 200);
  ctx.admin = ap2.json?.token;
  const back = await call('POST', '/api/auth/admin/change-password', { token: ctx.admin, body: { currentPassword: 'TempAdmin!2026', newPassword: ADMIN.password } });
  check('admin password restored', back.status === 200);
  ctx.admin = (await call('POST', '/api/auth/admin/login', { body: ADMIN })).json?.token;
  const reset = await call('PATCH', `/api/admin/clients/${ctx.clientId}/credentials`, { token: ctx.admin, body: { newPassword: 'AdminReset!99' } });
  check('admin resets client password', reset.status === 200, reset.text);
  const cl3 = await call('POST', '/api/auth/client/login', { body: { email: ctx.clientEmail, password: 'AdminReset!99' } });
  check('client login after reset -> must change', cl3.status === 200 && cl3.json.mustChangePassword);
  const cp3 = await call('POST', '/api/auth/client/change-password', { token: cl3.json?.token, body: { newPassword: 'Couple!Pass33' } });
  check('client sets own password again', cp3.status === 200);
  ctx.client = cp3.json?.token || (await call('POST', '/api/auth/client/login', { body: { email: ctx.clientEmail, password: 'Couple!Pass33' } })).json?.token;
  check('client token works', (await call('GET', '/api/client/guests', { token: ctx.client })).status === 200);
}

async function security() {
  section('SECURITY: login brute force');
  IP = nextIp();
  let limited = false;
  for (let i = 0; i < 15; i++) {
    const r = await call('POST', '/api/auth/admin/login', { body: { email: ADMIN.email, password: 'wrong' + i } });
    if (r.status === 429) { limited = true; break; }
  }
  check('admin login rate limited (429 within 15 attempts)', limited);
  IP = nextIp();
  limited = false;
  for (let i = 0; i < 15; i++) {
    const r = await call('POST', '/api/auth/client/login', { body: { email: ctx.clientEmail, password: 'wrong' + i } });
    if (r.status === 429) { limited = true; break; }
  }
  check('client login rate limited', limited);
  IP = nextIp();
  check('real login still works from another IP', (await call('POST', '/api/auth/admin/login', { body: ADMIN })).status === 200);
  // Only wrong passwords are counted: people sharing one carrier or office address, all typing
  // the right password, are never refused — and signing out never uses up attempts.
  IP = nextIp();
  let shared = 0;
  for (let i = 0; i < 20; i++) if ((await call('POST', '/api/auth/admin/login', { body: ADMIN })).status === 200) shared++;
  check('20 correct sign-ins from one shared address all succeed', shared === 20, `${shared}/20`);
  let outs = 0;
  for (let i = 0; i < 30; i++) if ((await call('POST', '/api/auth/client/logout', { headers: { 'X-CSRF': '1' } })).status === 200) outs++;
  check('sign-out is never rate limited', outs === 30, `${outs}/30`);

  section('SECURITY: unsafe links');
  IP = nextIp();
  const ci = (await call('GET', '/api/client/invitation', { token: ctx.client })).json;
  ci.data.locations.items[0].url = 'javascript:alert(document.domain)';
  ci.data.memories = { ...(ci.data.memories || {}), url: ' JaVaScRiPt:alert(1)' };
  ci.data.rsvp = { ...(ci.data.rsvp || {}), contactLink: 'javascript:alert(2)', maxPeople: 999 };
  const put = await call('PUT', '/api/client/invitation', { token: ctx.client, body: { title: ci.title, data: ci.data } });
  check('client save with bad links accepted (sanitised)', put.status === 200, put.text);
  const pub = (await call('GET', `/api/public/invitations/${ctx.slug}`)).json;
  const blob = JSON.stringify(pub);
  check('no javascript: URL served publicly', !/javascript:/i.test(blob), blob.match(/.{20}javascript:.{20}/i)?.[0]);

  section('SECURITY: couple cannot raise the attendee cap');
  const inv = (await call('GET', `/api/admin/invitations/${ctx.invId}`, { token: ctx.admin })).json;
  check('maxAttendees unchanged by client (still 6)', inv.maxAttendees === 6, `got ${inv.maxAttendees}`);
  const ci2 = (await call('GET', '/api/client/invitation', { token: ctx.client })).json;
  const nullCover = await call('PUT', '/api/client/invitation', { token: ctx.client, body: { title: ci2.title, data: { ...ci2.data, cover: null } } });
  const after = (await call('GET', '/api/client/invitation', { token: ctx.client })).json;
  check('client sending cover:null does not delete cover', nullCover.status === 200 && after.data.cover?.image === '/assets/x.jpg', JSON.stringify(after.data.cover));
  check('client update with no data -> 400', (await call('PUT', '/api/client/invitation', { token: ctx.client, body: { title: 'x' } })).status === 400);

  section('SECURITY: RSVP abuse');
  IP = nextIp();
  const many = Array.from({ length: 300 }, (_, i) => ({ fullName: 'G' + i }));
  check('RSVP with 300 attendee rows -> 400', (await call('POST', `/api/public/invitations/${ctx.slug}/rsvp`, { body: { response: 'yes', partySize: 1, guests: many } })).status === 400);
  check('RSVP huge message -> 400', (await call('POST', `/api/public/invitations/${ctx.slug}/rsvp`, { body: { response: 'no', partySize: 0, message: 'x'.repeat(20000), guests: [] } })).status === 400);
  check('RSVP attendee without name -> 400 (not 500)', (await call('POST', `/api/public/invitations/${ctx.slug}/rsvp`, { body: { response: 'yes', partySize: 1, guests: [{ fullName: null }] } })).status === 400);
  // No cap on the invitation: party size must still be bounded.
  const nocap = await call('PUT', `/api/admin/invitations/${ctx.invId}`, { token: ctx.admin, body: { ...inv, eventType: 'Wedding', maxAttendees: 0, data: { ...inv.data, rsvp: { ...inv.data.rsvp, maxPeople: 0 } } } });
  check('admin sets no cap', nocap.status === 200, nocap.text);
  const huge = await call('POST', `/api/public/invitations/${ctx.slug}/rsvp`, { body: { response: 'yes', partySize: 2000000000, guests: [] } });
  check('anonymous party of 2e9 rejected', huge.status === 400, `${huge.status}`);
  check('dashboard summary still loads', (await call('GET', '/api/client/dashboard/summary', { token: ctx.client })).status === 200);
  // Guests on one carrier share an address: a wedding's rush of replies must get through…
  IP = nextIp();
  let rushOk = 0;
  for (let i = 0; i < 60; i++) {
    const r = await call('POST', `/api/public/invitations/${ctx.slug}/rsvp`, { body: { response: 'no', partySize: 0, contactName: 'Rush ' + i, guests: [] } });
    if (r.status === 200 || r.status === 201) rushOk++;
  }
  check('60 replies in a rush from one shared address all accepted (old limit: 20)', rushOk === 60, `${rushOk}/60`);
  // …but a script flooding replies is still stopped.
  IP = nextIp();
  limited = false;
  for (let i = 0; i < 200; i++) {
    const r = await call('POST', `/api/public/invitations/${ctx.slug}/rsvp`, { body: { response: 'no', partySize: 0, contactName: 'Spam ' + i, guests: [] } });
    if (r.status === 429) { limited = true; break; }
  }
  check('RSVP spam rate limited', limited);
  IP = nextIp();
  limited = false;
  for (let i = 0; i < 80; i++) {
    const r = await call('GET', `/api/public/guest/guess-${i}-${RUN}`);
    if (r.status === 429) { limited = true; break; }
  }
  check('guest-link guessing rate limited', limited);

  section('SECURITY: demo request');
  IP = nextIp();
  check('over-long phone -> 400 (not 500)', (await call('POST', '/api/public/demo-request', { body: { name: 'X', phone: '1'.repeat(200) } })).status === 400);
  limited = false;
  for (let i = 0; i < 15; i++) {
    const r = await call('POST', '/api/public/demo-request', { body: { name: 'Spam ' + i, email: 's@example.test' } });
    if (r.status === 429) { limited = true; break; }
  }
  check('demo request spam rate limited', limited);

  section('SECURITY: sessions');
  IP = nextIp();
  check('null new password -> 400 (not 500)', (await call('POST', '/api/auth/client/change-password', { token: ctx.client, body: { currentPassword: 'Couple!Pass33' } })).status === 400);
  const oldClient = ctx.client;
  await call('PATCH', `/api/admin/clients/${ctx.clientId}/credentials`, { token: ctx.admin, body: { newPassword: 'AdminReset!77' } });
  check('old client token revoked after password reset', (await call('GET', '/api/client/guests', { token: oldClient })).status === 401);
  const mc = (await call('POST', '/api/auth/client/login', { body: { email: ctx.clientEmail, password: 'AdminReset!77' } })).json;
  check('must-change client blocked from API until changed', (await call('GET', '/api/client/guests', { token: mc.token })).status === 403);
  const changed = await call('POST', '/api/auth/client/change-password', { token: mc.token, body: { newPassword: 'Couple!Pass44' } });
  check('change-password returns a fresh token', changed.status === 200 && !!changed.json?.token);
  ctx.client = changed.json?.token;
  check('fresh token works', (await call('GET', '/api/client/guests', { token: ctx.client })).status === 200);

  section('Overlapping edits (content version)');
  IP = nextIp();
  const a1 = (await call('GET', `/api/admin/invitations/${ctx.invId}`, { token: ctx.admin })).json;
  const c1 = (await call('GET', '/api/client/invitation', { token: ctx.client })).json;
  check('both editors see the same version', a1.contentVersion === c1.contentVersion && typeof a1.contentVersion === 'number');
  const asave = await call('PUT', `/api/admin/invitations/${ctx.invId}`, { token: ctx.admin, body: { ...a1, eventType: 'Wedding', expectedVersion: a1.contentVersion } });
  check('admin save bumps version', asave.status === 200 && asave.json.contentVersion === a1.contentVersion + 1, asave.text);
  const stale = await call('PUT', '/api/client/invitation', { token: ctx.client, body: { title: c1.title, data: c1.data, expectedVersion: c1.contentVersion } });
  check('couple stale save -> 409', stale.status === 409 && /someone else/i.test(stale.json?.error || ''), stale.text);
  const fresh = await call('PUT', '/api/client/invitation', { token: ctx.client, body: { title: c1.title, data: c1.data, expectedVersion: asave.json.contentVersion } });
  check('couple save after reload ok', fresh.status === 200, fresh.text);
  const seatSave = await call('PUT', '/api/client/seating/settings', { token: ctx.client, body: { tableCount: 6 } });
  const afterSeat = (await call('GET', '/api/client/invitation', { token: ctx.client })).json;
  check('seating change does not bump content version', seatSave.status === 200 && afterSeat.contentVersion === fresh.json.contentVersion);

  section('Browser sessions (HttpOnly cookies)');
  IP = nextIp();
  const bl = await call('POST', '/api/auth/admin/login', { body: ADMIN, browser: true });
  const setCookie = bl.headers.getSetCookie().find(c => c.startsWith('di_admin=')) || '';
  check('browser sign-in returns no token in the body', bl.status === 200 && !bl.json?.token, bl.text);
  check('session cookie is HttpOnly, Secure, SameSite=Strict, /api only',
    /httponly/i.test(setCookie) && /secure/i.test(setCookie) && /samesite=strict/i.test(setCookie) && /path=\/api/i.test(setCookie), setCookie);
  const jar = setCookie.split(';')[0];
  check('cookie session can read', (await call('GET', '/api/admin/invitations', { browser: true, cookie: jar })).status === 200);
  check('cookie write without X-CSRF is refused (403)',
    (await call('POST', `/api/admin/invitations/${ctx.invId}/publish`, { browser: true, cookie: jar })).status === 403);
  check('cookie write with X-CSRF works',
    (await call('POST', `/api/admin/invitations/${ctx.invId}/publish`, { browser: true, cookie: jar, csrf: true })).status === 200);
  check('admin cookie does not open the couple API', (await call('GET', '/api/client/guests', { browser: true, cookie: jar })).status === 401);
  const lo = await call('POST', '/api/auth/admin/logout', { browser: true, cookie: jar, csrf: true });
  check('logout expires the cookie', lo.status === 200 && lo.headers.getSetCookie().some(c => /^di_admin=;/.test(c) && /expires=thu, 01 jan 1970/i.test(c)));

  section('Security headers');
  for (const p of ['/', '/admin', '/dashboard', '/templates/wedding/serene-beige/', '/confirm-email', '/api/public/landing-settings']) {
    const r = await fetch(BASE + p);
    const csp = r.headers.get('content-security-policy') || '';
    check(`CSP on ${p}`, /connect-src 'self'/.test(csp) && /object-src 'none'/.test(csp) && /frame-ancestors 'self'/.test(csp), csp.slice(0, 60));
  }

  section('Email change, confirmed from the new inbox');
  IP = nextIp();
  const coupleLogin = await call('POST', '/api/auth/client/login', { body: { email: ctx.clientEmail, password: 'Couple!Pass44' } });
  const ct = coupleLogin.json?.token;
  const newEmail = `moved-${RUN}@example.test`;
  const req = await call('POST', '/api/auth/client/change-email', { token: ct, body: { currentPassword: 'Couple!Pass44', newEmail } });
  check('change-email is accepted as pending', req.status === 200 && req.json?.pending === true, req.text);
  check('email not changed yet', (await call('POST', '/api/auth/client/login', { body: { email: newEmail, password: 'Couple!Pass44' } })).status === 401);
  const msg = await waitForMail(newEmail);
  const link = msg && (msg.Text || '').match(/\/confirm-email#([A-Za-z0-9_-]+)/);
  check('confirmation email delivered to the new address, link in the fragment', !!link, msg ? msg.Subject : 'no mail');
  check('the old address is told about it', !!(await waitForMail(ctx.clientEmail)));
  const conf = await call('POST', '/api/auth/confirm-email', { body: { token: link ? link[1] : 'x' }, browser: true });
  check('confirming applies the change', conf.status === 200 && conf.json?.email === newEmail, conf.text);
  check('sign in with the new address', (await call('POST', '/api/auth/client/login', { body: { email: newEmail, password: 'Couple!Pass44' } })).status === 200);
  check('the link works only once', (await call('POST', '/api/auth/confirm-email', { body: { token: link ? link[1] : 'x' }, browser: true })).status === 400);
  ctx.clientEmail = newEmail;
  const page = await fetch(BASE + '/confirm-email');
  check('confirmation page is served', page.status === 200 && (await page.text()).includes('confirm-email.js'));

  section('Seating at a busy venue (one shared address)');
  IP = nextIp();
  let refused = 0;
  for (let i = 0; i < 110; i++) {
    const r = await call('GET', `/api/public/seating/${ctx.seatToken}/search?q=al`);
    if (r.status === 429) refused++;
  }
  check('110 lookups in a burst from one address all served', refused === 0, `refused ${refused}`);
  let limitedSeat = false;
  for (let i = 0; i < 40; i++) if ((await call('GET', `/api/public/seating/${ctx.seatToken}/search?q=al`)).status === 429) { limitedSeat = true; break; }
  check('sustained scraping still limited', limitedSeat);

  section('SECURITY: image decoding');
  if (process.argv.includes('--no-bomb')) { console.log('  skip decompression bomb (baseline has no memory limit)'); return; }
  const bomb = await upload('/api/client/media', ctx.client, bombPng());
  check('decompression-bomb PNG rejected', bomb.status === 400, `${bomb.status} ${bomb.text.slice(0, 120)}`);
  check('api still healthy after bomb', (await fetch(API_URL + '/health')).status === 200);
}

async function cleanup() {
  section('Cleanup (also exercises cascade delete on real Postgres)');
  const del = await call('DELETE', `/api/admin/invitations/${ctx.invId}`, { token: ctx.admin });
  check('delete invitation with seating map + media', del.status === 204, del.text);
  check('deleted invitation gone', (await call('GET', `/api/public/invitations/${ctx.slug}`)).status === 404);
  check('deleted media no longer served', (await call('GET', ctx.media?.url || '/api/public/media/00000000-0000-0000-0000-000000000000')).status === 404);
  if (SECURITY) {
    let onDisk = 'error';
    try { onDisk = execSync(`docker exec ${API_CONTAINER} sh -c "ls /app/media_storage/${ctx.invId} 2>/dev/null | wc -l"`).toString().trim(); } catch { }
    check('media files removed from disk', onDisk === '0', `files left: ${onDisk}`);
  }
}

try {
  await regression();
  if (SECURITY) await security();
} catch (e) { fail++; failures.push('harness crashed: ' + e.message); console.log(e); }
finally { if (ctx.invId && ctx.admin) await cleanup().catch(e => console.log('cleanup failed', e)); }
console.log(`\n${pass} passed, ${fail} failed`);
if (failures.length) console.log('Failures:\n - ' + failures.join('\n - '));
process.exit(fail ? 1 : 0);
