// admin — init. Part of admin.html; the files load in order as classic scripts and share
// one global scope (inline onclick handlers call these functions by name).
// ════════════════════════════════════════════════════════
// INIT
// ════════════════════════════════════════════════════════
window.addEventListener('DOMContentLoaded', () => {
  document.getElementById('api-endpoint').textContent = API_BASE || location.origin;
  if (sessionStorage.getItem(TOKEN_KEY)) {
    // Resume only a Super Admin session; the server re-checks every request regardless.
    const u = JSON.parse(sessionStorage.getItem(USER_KEY) || '{}');
    if (u.role === 'SuperAdmin') showApp();
    else showAccessDenied();
  } else {
    showLogin();
  }
});
