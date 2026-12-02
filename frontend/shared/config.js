// API base URL — resolved once at page load.
//
// Same-origin by default, which is correct for both supported ways of running the app:
//   • containers — nginx serves these pages and proxies /api/* to the API container
//   • dotnet run — the API serves these pages itself in Development
//
// Only override when the pages are served from a DIFFERENT origin than the API (e.g. a
// separate static dev server). Two ways, both without editing any HTML:
//   1. set window.API_BASE in a <script> before this file loads, or
//   2. run  localStorage.setItem('apiBase', 'http://localhost:5034')  in the console.
(function () {
  var override = (typeof window.API_BASE === 'string' && window.API_BASE) || '';
  if (!override) {
    try { override = localStorage.getItem('apiBase') || ''; } catch (e) { /* private mode */ }
  }
  window.API_BASE = override.replace(/\/$/, '');
})();

// ── Shared safety helpers ────────────────────────────────────────────────────
// Here because every page already loads this file first.
(function () {
  var PREFIX = 'invite-preview:';
  var MAX_AGE = 24 * 3600 * 1000;

  /**
   * A link that is safe to put in an href. esc() stops markup injection but not a
   * "javascript:" URL, which runs on click — so only web, mail and phone links pass, plus
   * relative paths. Browsers ignore tabs/newlines/control characters inside a URL, so they are
   * stripped before the scheme is read ("java\tscript:" is still javascript:).
   */
  function safeHref(u) {
    var s = String(u == null ? '' : u).trim();
    if (!s) return '';
    // What a browser does before reading the scheme: drop leading/trailing control characters
    // and spaces, and remove tabs and newlines anywhere. Interior spaces are kept, so an address
    // like "Main St: Bldg 3" is not mistaken for a scheme.
    var compact = s.replace(/^[\u0000- ]+|[\u0000- ]+$/g, '').replace(/[\t\n\r]/g, '').toLowerCase();
    var scheme = /^([a-z][a-z0-9+.\-]*):/.exec(compact);
    if (!scheme) return s;                                   // relative, or a plain address
    return /^(https?|mailto|tel)$/.test(scheme[1]) ? s : '';
  }

  /**
   * Unsaved editor content for the admin's live preview. It used to travel in the URL as
   * ?d=<base64>, which let ANY link render arbitrary content (a fake bank account, a script
   * link) on our domain, including under a real guest's /invite/ address. It now goes through
   * localStorage, which only a page on this origin can write: the admin's own tab.
   */
  function writePreview(data) {
    var key = Math.random().toString(36).slice(2) + Date.now().toString(36);
    try {
      for (var i = localStorage.length - 1; i >= 0; i--) {          // drop stale previews
        var k = localStorage.key(i);
        if (k && k.indexOf(PREFIX) === 0) {
          var old = JSON.parse(localStorage.getItem(k) || '{}');
          if (!old.t || Date.now() - old.t > MAX_AGE) localStorage.removeItem(k);
        }
      }
      localStorage.setItem(PREFIX + key, JSON.stringify({ t: Date.now(), data: data }));
    } catch (e) { return null; }
    return key;
  }

  /** The preview content named by ?preview=<key>, or null. */
  function readPreview(params) {
    var key = params && params.get('preview');
    if (!key) return null;
    try {
      var o = JSON.parse(localStorage.getItem(PREFIX + key) || 'null');
      return o && o.data && Date.now() - o.t <= MAX_AGE ? o.data : null;
    } catch (e) { return null; }
  }

  /**
   * Shown instead of the invitation when a link names one (?g= or ?id=) that could not be loaded.
   * Templates used to fall back to their built-in sample content here, so a network blip or a
   * busy server showed a guest placeholder names and a placeholder date as if they were the real
   * event. Returns a promise that never settles, so the caller's build() simply never runs.
   */
  function loadFailed(status) {
    var msg = status === 404
      ? 'This invitation link is not valid. Please check it with the person who sent it.'
      : status === 429
        ? 'Too many attempts from this connection. Please wait a few minutes and try again.'
        : 'We could not load this invitation. Please check your connection and try again.';
    var retry = status === 404 ? '' :
      '<button type="button" onclick="location.reload()" style="margin-top:18px;padding:10px 22px;' +
      'border:1px solid #8a7a66;background:transparent;color:inherit;font:inherit;letter-spacing:.08em;' +
      'text-transform:uppercase;font-size:.78rem;cursor:pointer;border-radius:2px">Try again</button>';
    function show() {
      document.documentElement.style.overflow = '';
      document.body.removeAttribute('class');
      document.body.style.cssText = 'margin:0;min-height:100vh;display:flex;align-items:center;' +
        'justify-content:center;background:#f7f3ee;color:#3d342b;font:16px/1.6 Georgia,serif;overflow:auto';
      document.body.innerHTML = '<main role="alert" style="max-width:420px;padding:32px 24px;text-align:center">' +
        '<p style="margin:0">' + msg + '</p>' + retry + '</main>';
      document.documentElement.classList.add('is-ready');
    }
    if (document.body) show(); else document.addEventListener('DOMContentLoaded', show);
    return new Promise(function () {});
  }

  window.InviteSafety = { safeHref: safeHref, writePreview: writePreview, readPreview: readPreview, loadFailed: loadFailed };
})();
