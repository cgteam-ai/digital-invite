// In-page dialogs for the admin panel and the couple dashboard, replacing the browser's own
// alert / confirm / prompt boxes: those look like system errors, cannot be styled, are clumsy on
// phones, and some in-app browsers (Instagram, Facebook) suppress them altogether.
//
// Every function returns a Promise, so a call site reads almost like the native version:
//
//   if (!await UI.confirm({ title: 'Delete guest?', message: '…', ok: 'Delete', danger: true })) return;
//   const v = await UI.form({ title: 'Add guest', fields: [{ name: 'name', label: 'Name', required: true }] });
//   await UI.alert({ title: 'Done', message: '…' });
//
// One dialog at a time; Escape or a click outside cancels, Enter in a field submits, and focus
// stays inside the dialog and returns to where it was afterwards.
'use strict';

(function () {
  let open = null;   // the dialog on screen, if any

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  // Multi-line messages keep their line breaks (textContent + CSS pre-line); nothing is parsed
  // as HTML, so names typed by couples or guests can never inject markup.
  function show({ title, message, fields, ok = 'OK', cancel = 'Cancel', danger = false, copy, noCancel = false }) {
    if (open) open.finish(null);
    const previousFocus = document.activeElement;

    return new Promise(resolve => {
      const backdrop = el('div', 'dlg-backdrop');
      const box = el('div', 'dlg');
      box.setAttribute('role', fields ? 'dialog' : 'alertdialog');
      box.setAttribute('aria-modal', 'true');
      const titleId = 'dlg-t-' + Date.now();
      box.setAttribute('aria-labelledby', titleId);

      const h = el('h2', 'dlg-title', title || '');
      h.id = titleId;
      box.appendChild(h);
      if (message) box.appendChild(el('p', 'dlg-msg', message));

      const form = el('form', 'dlg-form');
      form.noValidate = true;
      const inputs = {};
      (fields || []).forEach(f => {
        const wrap = el('label', 'dlg-field');
        wrap.appendChild(el('span', 'dlg-label', f.label || ''));
        let input;
        if (f.options) {
          input = el('select', 'dlg-input');
          f.options.forEach(o => {
            const opt = el('option', null, o.label);
            opt.value = o.value;
            input.appendChild(opt);
          });
        } else {
          input = el('input', 'dlg-input');
          input.type = f.type || 'text';
          if (f.min != null) input.min = f.min;
          if (f.max != null) input.max = f.max;
          if (f.placeholder) input.placeholder = f.placeholder;
          if (f.maxLength) input.maxLength = f.maxLength;
          if (f.type === 'number') input.inputMode = 'numeric';
          input.autocomplete = 'off';
        }
        if (f.value != null) input.value = f.value;
        inputs[f.name] = input;
        wrap.appendChild(input);
        form.appendChild(wrap);
      });

      if (copy) {
        const pre = el('pre', 'dlg-copy', copy);
        form.appendChild(pre);
      }

      const err = el('p', 'dlg-err');
      err.setAttribute('role', 'alert');
      form.appendChild(err);

      const actions = el('div', 'dlg-actions');
      let cancelBtn = null;
      if (!noCancel) {
        cancelBtn = el('button', 'dlg-btn dlg-btn-ghost', cancel);
        cancelBtn.type = 'button';
        actions.appendChild(cancelBtn);
      }
      if (copy) {
        const copyBtn = el('button', 'dlg-btn dlg-btn-ghost', 'Copy');
        copyBtn.type = 'button';
        copyBtn.addEventListener('click', () => {
          navigator.clipboard?.writeText(copy).then(() => {
            copyBtn.textContent = 'Copied ✓';
            setTimeout(() => { copyBtn.textContent = 'Copy'; }, 1500);
          });
        });
        actions.appendChild(copyBtn);
      }
      const okBtn = el('button', 'dlg-btn ' + (danger ? 'dlg-btn-danger' : 'dlg-btn-primary'), ok);
      okBtn.type = 'submit';
      actions.appendChild(okBtn);
      form.appendChild(actions);
      box.appendChild(form);
      backdrop.appendChild(box);

      function finish(value) {
        if (!open || open.box !== box) return;
        open = null;
        document.removeEventListener('keydown', onKey, true);
        backdrop.classList.remove('dlg-in');
        setTimeout(() => backdrop.remove(), 160);
        if (previousFocus && previousFocus.focus) try { previousFocus.focus(); } catch { /* gone */ }
        resolve(value);
      }

      function onKey(e) {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(fields ? null : (noCancel ? true : false)); return; }
        if (e.key === 'Tab') {   // keep focus inside the dialog
          const items = [...box.querySelectorAll('input, select, button')].filter(x => !x.disabled);
          if (!items.length) return;
          const first = items[0], last = items[items.length - 1];
          if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
          else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
        }
      }

      form.addEventListener('submit', e => {
        e.preventDefault();
        if (!fields) { finish(true); return; }
        const values = {};
        for (const f of fields) {
          const input = inputs[f.name];
          let v = input.value;
          if (f.type === 'number') {
            v = v.trim() === '' ? null : Number(v);
            if (v != null && (!Number.isFinite(v) || (f.min != null && v < f.min) || (f.max != null && v > f.max))) {
              err.textContent = `${f.label} must be ${f.min != null && f.max != null ? `between ${f.min} and ${f.max}` : 'a number'}.`;
              input.focus();
              return;
            }
          } else if (typeof v === 'string') {
            v = v.trim();
          }
          if (f.required && (v == null || v === '')) {
            err.textContent = `${f.label} is required.`;
            input.focus();
            return;
          }
          values[f.name] = v;
        }
        finish(values);
      });
      if (cancelBtn) cancelBtn.addEventListener('click', () => finish(fields ? null : false));
      backdrop.addEventListener('mousedown', e => {
        if (e.target === backdrop) finish(fields ? null : (noCancel ? true : false));
      });
      document.addEventListener('keydown', onKey, true);

      open = { box, finish };
      document.body.appendChild(backdrop);
      requestAnimationFrame(() => backdrop.classList.add('dlg-in'));
      const firstInput = Object.values(inputs)[0];
      (firstInput || (danger && cancelBtn) || okBtn).focus();
      if (firstInput && firstInput.select) firstInput.select();
    });
  }

  window.UI = {
    /** Resolves true for OK, false for Cancel / Escape / a click outside. */
    confirm: opts => show(typeof opts === 'string' ? { message: opts } : opts),
    /** Resolves when dismissed. `copy` adds a copyable block (e.g. credentials to hand over). */
    alert: opts => show({ ...(typeof opts === 'string' ? { message: opts } : opts), noCancel: true }).then(() => undefined),
    /** Resolves to { name: value, … }, or null when cancelled. */
    form: opts => show(opts),
  };
})();
