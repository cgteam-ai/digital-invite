// Confirms a pending sign-in email change from the link in the confirmation email.
// The token is in the URL fragment (#…), which the browser never sends to any server, so it is
// read here, posted once, and then removed from the address bar.
(async () => {
  const el = id => document.getElementById(id);
  const token = decodeURIComponent((location.hash || '').replace(/^#/, ''));
  history.replaceState(null, '', location.pathname);   // keep the token out of history/bookmarks

  const show = (title, msg, role) => {
    el('title').textContent = title;
    el('msg').textContent = msg;
    if (role) {
      const next = el('next');
      next.href = role === 'Client' ? '/dashboard' : '/admin';
      next.hidden = false;
    }
  };

  if (!token) { show('Link incomplete', 'This confirmation link is incomplete. Please open it again from the email.'); return; }

  try {
    const base = (window.API_BASE || '').replace(/\/$/, '');
    const res = await fetch(`${base}/api/auth/confirm-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ token })
    });
    const body = await res.json().catch(() => null);
    if (res.ok && body) show('Email confirmed', `From now on, sign in with ${body.email}.`, body.role);
    else if (res.status === 429) show('Please wait', 'Too many attempts. Please wait a few minutes and open the link again.');
    else show('Could not confirm', (body && body.error) || 'This confirmation link is not valid.');
  } catch {
    show('Could not confirm', 'We could not reach the server. Please check your connection and open the link again.');
  }
})();
