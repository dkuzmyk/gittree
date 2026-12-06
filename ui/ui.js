// Small UI primitives: context menu, modal dialog, command palette. No dependencies.

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c]);

// ---------- context menu ----------
// items: { label, hint?, danger?, disabled?, action } | 'sep' | { heading }
let openMenuEl = null;

export function closeMenu() {
  if (!openMenuEl) return;
  openMenuEl.remove();
  openMenuEl = null;
  document.removeEventListener('pointerdown', onOutside, true);
  window.removeEventListener('resize', closeMenu);
}

function onOutside(e) {
  if (openMenuEl && !openMenuEl.contains(e.target)) closeMenu();
}

export function openMenu(x, y, items) {
  closeMenu();
  const list = items.filter(Boolean);
  // drop leading/trailing/double separators left behind by conditional items
  const clean = list.filter((it, i) => it !== 'sep' || (i > 0 && i < list.length - 1 && list[i - 1] !== 'sep'));
  if (!clean.length) return;
  const el = document.createElement('div');
  el.className = 'menu';
  el.setAttribute('role', 'menu');
  el.innerHTML = clean.map((it, i) => {
    if (it === 'sep') return '<div class="menu-sep" role="separator"></div>';
    if (it.heading) return `<div class="menu-heading">${esc(it.heading)}</div>`;
    return `<button class="menu-item${it.danger ? ' danger' : ''}" role="menuitem" data-i="${i}"${it.disabled ? ' disabled' : ''}>`
      + `<span class="menu-label">${esc(it.label)}</span>${it.hint ? `<span class="menu-hint">${esc(it.hint)}</span>` : ''}</button>`;
  }).join('');
  document.body.appendChild(el);
  const r = el.getBoundingClientRect();
  el.style.left = `${Math.max(4, Math.min(x, window.innerWidth - r.width - 4))}px`;
  el.style.top = `${Math.max(4, Math.min(y, window.innerHeight - r.height - 4))}px`;
  el.addEventListener('click', (e) => {
    const b = e.target.closest('.menu-item');
    if (!b || b.disabled) return;
    const it = clean[Number(b.dataset.i)];
    closeMenu();
    it.action?.();
  });
  el.addEventListener('keydown', (e) => {
    const btns = [...el.querySelectorAll('.menu-item:not([disabled])')];
    const i = btns.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') { e.preventDefault(); btns[(i + 1) % btns.length]?.focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); btns[(i - 1 + btns.length) % btns.length]?.focus(); }
    else if (e.key === 'Escape') { e.preventDefault(); closeMenu(); }
  });
  openMenuEl = el;
  el.querySelector('.menu-item:not([disabled])')?.focus({ preventScroll: true });
  setTimeout(() => {
    document.addEventListener('pointerdown', onOutside, true);
    window.addEventListener('resize', closeMenu);
  });
}

// ---------- dialog ----------
// fields: { name, label, type: text|textarea|checkbox|select, value, options: [{value,label}], placeholder, hint }
export function dialog({ title, message = '', fields = [], confirm = 'OK', cancel = 'Cancel', danger = false }) {
  return new Promise((resolve) => {
    const back = document.createElement('div');
    back.className = 'modal-back';
    const fieldHtml = fields.map((f) => {
      const id = `f_${f.name}`;
      if (f.type === 'checkbox') {
        return `<label class="field check"><input type="checkbox" id="${id}" name="${esc(f.name)}"${f.value ? ' checked' : ''}> <span>${esc(f.label)}</span></label>`
          + (f.hint ? `<div class="field-hint">${esc(f.hint)}</div>` : '');
      }
      const label = f.label ? `<label for="${id}">${esc(f.label)}</label>` : '';
      let input;
      if (f.type === 'textarea') input = `<textarea id="${id}" name="${esc(f.name)}" rows="${f.rows || 3}" placeholder="${esc(f.placeholder || '')}">${esc(f.value || '')}</textarea>`;
      else if (f.type === 'select') input = `<select id="${id}" name="${esc(f.name)}">${f.options.map((o) => `<option value="${esc(o.value)}"${o.value === f.value ? ' selected' : ''}>${esc(o.label)}</option>`).join('')}</select>`;
      else input = `<input type="text" id="${id}" name="${esc(f.name)}" value="${esc(f.value || '')}" placeholder="${esc(f.placeholder || '')}" autocomplete="off" spellcheck="false">`;
      return `<div class="field">${label}${input}${f.hint ? `<div class="field-hint">${esc(f.hint)}</div>` : ''}</div>`;
    }).join('');
    back.innerHTML = `<form class="modal${danger ? ' danger' : ''}" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <h2 class="modal-title">${esc(title)}</h2>
      ${message ? `<div class="modal-msg">${message}</div>` : ''}
      ${fieldHtml}
      <div class="modal-actions">
        <button type="button" class="btn" data-cancel>${esc(cancel)}</button>
        <button type="submit" class="btn ${danger ? 'btn-danger' : 'btn-primary'}">${esc(confirm)}</button>
      </div></form>`;
    document.body.appendChild(back);
    const form = back.querySelector('form');
    const done = (val) => { back.remove(); resolve(val); };
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const out = {};
      for (const f of fields) {
        const el = form.querySelector(`#f_${f.name}`);
        out[f.name] = f.type === 'checkbox' ? el.checked : el.value;
      }
      done(out);
    });
    back.querySelector('[data-cancel]').addEventListener('click', () => done(null));
    back.addEventListener('pointerdown', (e) => { if (e.target === back) done(null); });
    form.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); done(null); }
      if (e.key === 'Enter' && e.target.tagName === 'TEXTAREA' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); form.requestSubmit(); }
    });
    const first = form.querySelector('input[type=text], textarea, select');
    (first || form.querySelector('button[type=submit]')).focus();
    if (first && first.select) first.select();
  });
}

export const confirmDialog = (title, message, { confirm = 'OK', danger = false } = {}) =>
  dialog({ title, message, confirm, danger }).then((v) => v !== null);

// ---------- command palette ----------
// items: { label, hint?, keywords?, run }. extra(query) may return items to show first (e.g. "Run git …").
function score(text, q) {
  if (!q) return 1;
  const t = text.toLowerCase();
  const idx = t.indexOf(q);
  if (idx >= 0) return 100 - idx;
  let ti = 0;
  for (const ch of q) {
    ti = t.indexOf(ch, ti);
    if (ti < 0) return 0;
    ti++;
  }
  return 1;
}

export function palette({ placeholder = 'Type a command…', items, extra }) {
  document.querySelector('.palette-back')?.remove();
  const back = document.createElement('div');
  back.className = 'palette-back';
  back.innerHTML = `<div class="palette" role="dialog" aria-modal="true"><input class="palette-input" placeholder="${esc(placeholder)}" autocomplete="off" spellcheck="false"><div class="palette-list" role="listbox"></div></div>`;
  document.body.appendChild(back);
  const input = back.querySelector('input');
  const listEl = back.querySelector('.palette-list');
  let shown = [];
  let sel = 0;
  const close = () => back.remove();
  const draw = () => {
    const q = input.value.trim().toLowerCase();
    const pre = extra ? extra(input.value) || [] : [];
    const ranked = items
      .map((it) => ({ it, s: score(`${it.label} ${it.keywords || ''}`, q) }))
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s)
      .map((x) => x.it);
    shown = [...pre, ...ranked].slice(0, 60);
    sel = Math.min(sel, Math.max(0, shown.length - 1));
    listEl.innerHTML = shown.map((it, i) => `<div class="palette-item${i === sel ? ' sel' : ''}${it.danger ? ' danger' : ''}" data-i="${i}" role="option"><span>${esc(it.label)}</span>${it.hint ? `<span class="palette-hint">${esc(it.hint)}</span>` : ''}</div>`).join('')
      || '<div class="palette-empty">No matches</div>';
    listEl.querySelector('.sel')?.scrollIntoView({ block: 'nearest' });
  };
  const choose = (i) => {
    const it = shown[i];
    if (!it) return;
    close();
    it.run();
  };
  input.addEventListener('input', () => { sel = 0; draw(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(shown.length - 1, sel + 1); draw(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(0, sel - 1); draw(); }
    else if (e.key === 'Enter') { e.preventDefault(); choose(sel); }
    else if (e.key === 'Escape') { e.preventDefault(); close(); }
  });
  listEl.addEventListener('click', (e) => {
    const row = e.target.closest('.palette-item');
    if (row) choose(Number(row.dataset.i));
  });
  back.addEventListener('pointerdown', (e) => { if (e.target === back) close(); });
  draw();
  input.focus();
}

// Split a command line the way a shell would (quotes and backslashes), without running a shell.
export function splitArgs(line) {
  const out = [];
  let cur = '';
  let quote = null;
  let has = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === quote) quote = null;
      else if (ch === '\\' && quote === '"' && i + 1 < line.length) cur += line[++i];
      else cur += ch;
    } else if (ch === '"' || ch === "'") { quote = ch; has = true; }
    else if (ch === '\\' && i + 1 < line.length) { cur += line[++i]; has = true; }
    else if (/\s/.test(ch)) { if (has || cur) { out.push(cur); cur = ''; has = false; } }
    else { cur += ch; has = true; }
  }
  if (has || cur) out.push(cur);
  return out;
}
