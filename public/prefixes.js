// Serial prefixes: what the start of a BeWhere serial number means
// (BSPAC… = BeSol+, BSPAC422… = BeSol+ Cat Biz 1, BTPAC… = BeTen+ …). Admins add more in
// Settings → Serial prefixes. Used by the server too (src/prefixes.js).
//
// The browser keeps the current list here: app.js calls setPrefixes() with the
// list from /api/config, and the RMA and Device list modules look serials up.

export const DEFAULT_PREFIXES = [
  { prefix: 'BSPAC', meaning: 'BeSol+' },
  { prefix: 'BSPAC422', meaning: 'BeSol+ Cat Biz 1 (only for Costco new orders)' },
  { prefix: 'BSPFC', meaning: 'BeSol+ FirstNet' },
  { prefix: 'BTPAC', meaning: 'BeTen+' },
  { prefix: 'BTPFC', meaning: 'BeTen+ FirstNet' },
  { prefix: 'BTPAG', meaning: 'BeTen+ Cat Biz 1' },
  { prefix: 'BTWAC', meaning: 'BeWired+' },
  { prefix: 'BTWAG', meaning: 'BeWired+ High Powered' },
  { prefix: 'BTWFC', meaning: 'BeWired+ FirstNet' },
];

let current = DEFAULT_PREFIXES;
export const setPrefixes = (list) => { if (Array.isArray(list)) current = list; };
export const getPrefixes = () => current;

/** The meaning of a serial's prefix ('' when no prefix matches). Longest prefix wins. */
export function deviceFromSerial(serial, list = current) {
  const s = String(serial || '').trim().toUpperCase();
  if (!s) return '';
  let best = null;
  for (const p of list || []) {
    const k = String(p.prefix || '').toUpperCase();
    if (k && s.startsWith(k) && (!best || k.length > best.prefix.length)) best = { prefix: k, meaning: p.meaning };
  }
  return best ? best.meaning : '';
}

/** Count serials by meaning, e.g. [{ name: 'BeSol+', n: 12 }]; unknown prefixes listed apart. */
export function countByType(serials, list = current) {
  const counts = new Map(); const unknown = [];
  for (const sn of serials) {
    if (!String(sn || '').trim()) continue;
    const t = deviceFromSerial(sn, list);
    if (t) counts.set(t, (counts.get(t) || 0) + 1); else unknown.push(String(sn).trim());
  }
  return { types: [...counts].map(([name, n]) => ({ name, n })).sort((a, b) => b.n - a.n), unknown };
}

/** "12 BeSol+ · 3 BeSol+ FirstNet" (+ "· 1 unknown prefix"). */
export function typeSummary(serials, list = current) {
  const { types, unknown } = countByType(serials, list);
  return [...types.map((t) => `${t.n} ${t.name}`), unknown.length ? `${unknown.length} unknown prefix` : ''].filter(Boolean).join(' · ');
}

/** Settings → Serial prefixes table (admins). h = app helpers; onSaved(list). */
export function mountPrefixSettings(root, h, onSaved = () => {}) {
  const { el, clear, busy, api, toast, table } = h;
  const rows = current.map((p) => ({ ...p }));
  const draw = () => {
    const cell = (r, k, attrs) => el('td', {}, el('input', { value: r[k], autocomplete: 'off', ...attrs, oninput: (e) => { r[k] = e.target.value; } }));
    clear(root).append(
      el('p', { class: 'small muted' }, 'What the start of a serial number means. Scanning a serial on an RMA fills in its device from this, and the Device list counts devices by it. Add new ones as you learn them.'),
      table(['Prefix', 'Means', ''], [
        ...rows.map((r, i) => el('tr', {}, cell(r, 'prefix', { placeholder: 'e.g. BSPAC', autocapitalize: 'characters', maxlength: 12 }), cell(r, 'meaning', { placeholder: 'e.g. BeSol+', maxlength: 60 }),
          el('td', {}, el('button', { class: 'x', type: 'button', 'aria-label': `Remove ${r.prefix}`, onclick: () => { rows.splice(i, 1); draw(); } }, '×')))),
      ]),
      el('div', { class: 'row wrap' },
        el('button', { class: 'btn', type: 'button', onclick: () => { rows.push({ prefix: '', meaning: '' }); draw(); root.querySelector('tr:last-child input')?.focus(); } }, '+ Add prefix'),
        el('button', { class: 'btn primary', type: 'button', onclick: (e) => busy(e.target, async () => {
          const list = await api('PUT', '/api/serial-prefixes', { prefixes: rows.filter((r) => r.prefix.trim() || r.meaning.trim()) });
          setPrefixes(list); rows.splice(0, rows.length, ...list.map((p) => ({ ...p }))); draw(); onSaved(list); toast('Serial prefixes saved');
        }) }, 'Save prefixes')));
  };
  draw();
}
