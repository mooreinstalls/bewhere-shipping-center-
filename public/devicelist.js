// Device list: the BeWhere portal's device export → "WO# - Devices.xlsx" with
// only the columns needed to assign devices to a customer account
// (ID, Serial Number, SIM, and External Serial Number when filled in).
//
// mountDeviceList() builds the panel inside `root`. It is used on its own tab
// and on the New shipment page, where the list is saved with the order and the
// file is named after the order's Order #: with opts.linked the Order # box
// here and the one in Ship to are the same value (opts.setOrder writes it back).

import { deviceFromSerial, countByType, typeSummary } from './prefixes.js';

const cleanWo = (v) => String(v || '').replace(/[\\/:*?"<>|]/g, '').replace(/\s+/g, ' ').trim();
// Column order of the file; External Serial Number only when a device has one.
const COLS = ['ID', 'Serial Number', 'SIM', 'External Serial Number'];
const keyOf = (cols, r) => String(r[cols.indexOf('ID')] || r[cols.indexOf('Serial Number')] || '').trim().toUpperCase();

/** Add rows (in their own columns) to a list: new columns are added, duplicates (same ID) skipped. */
export function mergeRows(list, columns, rows) {
  const cols = COLS.filter((c) => list.columns.includes(c) || columns.includes(c));
  const remap = (from, r) => cols.map((c) => (from.indexOf(c) >= 0 ? String(r[from.indexOf(c)] ?? '').trim() : ''));
  const out = list.rows.map((r) => remap(list.columns, r));
  const seen = new Set(out.map((r) => keyOf(cols, r)).filter(Boolean));
  let added = 0; const dup = [];
  for (const r0 of rows) {
    const r = remap(columns, r0);
    const k = keyOf(cols, r);
    if (!k) continue;
    if (seen.has(k)) { dup.push(r[cols.indexOf('ID')] || r[cols.indexOf('Serial Number')]); continue; }
    seen.add(k); out.push(r); added++;
  }
  return { list: { ...list, columns: cols, rows: out }, added, dup };
}

export function mountDeviceList(root, h, opts = {}) {
  const { $, el, clear, msg, table, busy, api, toast } = h;
  const woFallback = opts.woFallback || (() => '');
  const onChange = opts.onChange || (() => {});
  let list = opts.initial || null;
  let savedId = null; // Device list tab: the saved copy this list updates
  let dirty = false;  // changed since it was opened / last saved
  let editing = false; // History: add / remove tools show after Edit devices
  let shipId = null;  // set when editing the list saved with a label (History): Save puts it back on that shipment

  const wo = el('input', { autocomplete: 'off' });
  // Customer name and "Ford customer" box, Device list tab only (on New shipment the
  // customer is in Ship to). Saved with the list; not in the downloaded file.
  // The box remembers its last setting on this computer (starts ticked: Ford is the usual one).
  const FORD_KEY = 'deviceListFord';
  const cust = el('input', { autocomplete: 'off', list: 'devlistCustomers', placeholder: 'Customer name' });
  const ford = el('input', { type: 'checkbox' });
  const fordDefault = () => { try { return localStorage.getItem(FORD_KEY) !== '0'; } catch { return true; } };
  ford.checked = fordDefault();
  ford.addEventListener('change', () => { try { localStorage.setItem(FORD_KEY, ford.checked ? '1' : '0'); } catch { /* private mode */ } });
  const custList = el('datalist', { id: 'devlistCustomers' });
  const file = el('input', { type: 'file', accept: '.xlsx,.csv,.xls,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv' });
  const drop = el('label', { class: 'dropzone' }, file,
    el('svg', { class: 'ico' }), // icon filled below (createElement can't build SVG <use>)
    el('span', {}, el('b', {}, 'Add the portal device export'), ' (.xlsx or .csv)', el('br'), el('small', { class: 'muted' }, 'or drag it here')));
  drop.querySelector('svg').outerHTML = '<svg class="ico"><use href="#i-upload"/></svg>';
  const msgs = el('div');
  const preview = el('div');
  // Change the list: more from another export, one at a time (type or scan), or remove.
  const moreFile = el('input', { type: 'file', class: 'hidden', accept: file.accept });
  const moreBtn = el('button', { class: 'btn small', type: 'button', onclick: () => moreFile.click() }, '+ Add from another export');
  const addInputs = {};
  const addBox = el('div', { class: 'devlist-add' });
  const addMsg = el('div', { class: 'small muted', role: 'status' });
  const startTyping = el('button', { class: 'linkish', type: 'button', onclick: () => {
    list = { wo: cleanWo(wo.value), columns: ['ID', 'Serial Number', 'SIM'], rows: [], warnings: [], file_name: '' };
    editing = true;
    changed(); addInputs.ID?.focus();
  } }, 'or add devices one at a time');
  const editTools = el('div', { class: 'devlist-edit' }, el('div', { class: 'row wrap' }, moreBtn, moreFile), addBox, addMsg);
  const dl = el('button', { class: 'btn primary', type: 'button' }, 'Download device list');
  const remove = el('button', { class: 'btn', type: 'button' }, opts.removeLabel || 'Start over');
  const editBtn = opts.linked ? '' : el('button', { class: 'btn', type: 'button', onclick: () => { editing = !editing; render(); if (editing) addInputs.ID?.focus(); } }, 'Edit devices');
  const saveBtn = opts.linked ? '' : el('button', { class: 'btn', type: 'button' }, 'Save');
  const woLabel = el('label', { class: opts.linked ? 'span2 wo-label' : 'wo-label' }, 'Order #', wo);
  const custLabel = opts.linked ? '' : el('label', {}, 'Customer', cust, custList);
  const fordLabel = opts.linked ? '' : el('label', { class: 'check devlist-ford' }, ford, el('span', {}, 'Ford customer (through Ford)'));
  const linkedNote = el('p', { class: 'small muted' });
  // Change log of the open list (saved no-label list or a label's list): kept for good.
  const logBox = el('div', { class: 'devlog-box' });
  let logFor = '';
  async function loadLog(force) {
    const key = savedId ? `list:${savedId}` : shipId ? `label:${shipId}` : '';
    if (!force && key === logFor) return;
    logFor = key;
    if (!key || opts.linked) { logBox.replaceChildren(); return; }
    const [source, ref] = key.split(':');
    try {
      const entries = await api('GET', `/api/device-log?source=${source}&ref=${ref}`);
      if (logFor !== key) return;
      logBox.replaceChildren(el('details', { class: 'devlog' }, el('summary', {}, `Change log (${entries.length})`),
        entries.length ? el('div', {}, ...entries.map((e) => deviceLogItem(e, h, { compact: true })))
          : el('p', { class: 'small muted' }, 'No changes logged yet (changes are logged from now on).')));
    } catch { /* log is extra */ }
  }

  root.replaceChildren(
    opts.intro ? el('p', { class: 'muted small' }, opts.intro) : '',
    el('div', { class: 'grid' }, woLabel, custLabel), fordLabel, opts.linked ? linkedNote : '', drop, el('p', { class: 'small devlist-type' }, startTyping), msgs, preview, editTools, el('div', { class: 'row wrap' }, dl, editBtn, saveBtn, remove), logBox);

  // Linked (New shipment): the Order # is Ship to's. On its own tab: only what is in the box.
  const woValue = () => (opts.linked ? cleanWo(woFallback()) : cleanWo(wo.value));
  let lastPrefill = null;
  const custValue = () => (opts.linked ? '' : cleanWo(cust.value));
  const fileName = () => `${woValue()} - Devices.xlsx`;

  function render() {
    clear(msgs); clear(preview);
    linkedNote.textContent = 'Same Order # as in Ship to; the file is named after it.';
    if (opts.linked) { if (document.activeElement !== wo) wo.value = woFallback() || ''; }
    else if (list && wo.value !== (list.wo || '') && document.activeElement !== wo) wo.value = list.wo || '';
    drop.classList.toggle('hidden', !!list);
    startTyping.parentNode.classList.toggle('hidden', !!list || !!opts.linked);
    editTools.classList.toggle('hidden', !list || !!opts.linked || !editing);
    if (editBtn) { editBtn.classList.toggle('hidden', !list); editBtn.textContent = editing ? 'Done editing' : 'Edit devices'; } // New shipment: just the export, no edit tools
    remove.classList.toggle('hidden', !list);
    dl.classList.toggle('hidden', !list);
    dl.disabled = !(list && woValue());
    dl.textContent = woValue() ? `Download “${fileName()}”` : 'Download device list';
    if (saveBtn) { saveBtn.classList.toggle('hidden', !list); saveBtn.disabled = !(list && woValue()); }
    loadLog();
    if (!list) return;
    if (!opts.linked) drawAdd();
    if ((savedId || shipId) && dirty) msgs.append(msg('info', 'Changes not saved yet: click Save (or Download, which saves too).'));
    for (const w of list.warnings || []) msgs.append(msg('warn', w));
    if (!woValue()) msgs.append(msg('info', 'Enter the Order # to download.'));
    // Device type from the serial's prefix: shown here only, never added to the file.
    const sIdx = list.columns.indexOf('Serial Number');
    const serials = sIdx >= 0 ? list.rows.map((r) => r[sIdx]) : [];
    const tbl = table([...list.columns, 'Type (from prefix)', ...(editing ? [''] : [])], list.rows.map((r, i) => el('tr', {}, ...r.map((v) => el('td', {}, v)),
      el('td', { class: 'muted' }, sIdx >= 0 ? deviceFromSerial(r[sIdx]) || '?' : ''),
      editing ? el('td', {}, el('button', { class: 'x', type: 'button', title: 'Remove this device', 'aria-label': `Remove ${r[0] || r[1]}`, onclick: () => {
        list.rows.splice(i, 1); list.warnings = []; dirty = true; addMsg.textContent = `Removed ${r[0] || r[1]}.`; changed();
      } }, '×')) : '')));
    const types = typeSummary(serials);
    const summary = `${list.rows.length} device${list.rows.length === 1 ? '' : 's'}${types ? ` (${types})` : ''}${list.file_name ? ` from ${list.file_name}` : ''}`;
    const { unknown } = countByType(serials);
    if (unknown.length) {
      const pre = [...new Set(unknown.map((s) => s.slice(0, 5).toUpperCase()))].slice(0, 6).join(', ');
      msgs.append(msg('info', `${unknown.length} serial${unknown.length === 1 ? '' : 's'} with a prefix not in Settings → Serial prefixes (${pre}…). Add it there to name the device type.`));
    }
    preview.append(opts.compact
      ? el('details', { class: 'devlist' }, el('summary', {}, summary, ' · show list'), tbl)
      : el('div', {}, el('p', { class: 'small muted' }, summary), tbl));
  }
  function changed() { render(); onChange(list); }

  // One device at a time: a box per column; Enter (or a scanner's Enter) moves on, the last one adds.
  function drawAdd() {
    const cols = list.columns;
    if (addBox.dataset.cols === cols.join('|')) return;
    addBox.dataset.cols = cols.join('|');
    const inputs = cols.map((c, i) => (addInputs[c] = el('input', { autocomplete: 'off', spellcheck: 'false', autocapitalize: 'characters', placeholder: c,
      'aria-label': c, enterkeyhint: i === cols.length - 1 ? 'done' : 'next',
      onkeydown: (e) => { if (e.key !== 'Enter') return; e.preventDefault(); if (i < cols.length - 1) inputs[i + 1].focus(); else addOne(); } })));
    addBox.replaceChildren(el('div', { class: 'small muted' }, 'Add one device (type or scan):'),
      el('div', { class: 'devlist-add-row' }, ...inputs, el('button', { class: 'btn small', type: 'button', onclick: addOne }, 'Add')));
  }
  function addOne() {
    const cols = list.columns;
    const row = cols.map((c) => addInputs[c].value.trim());
    if (!row[cols.indexOf('ID')] && !row[cols.indexOf('Serial Number')]) { addMsg.textContent = 'Enter at least the ID or Serial Number.'; addInputs.ID.focus(); return; }
    const r = mergeRows(list, cols, [row]);
    if (r.dup.length) { addMsg.textContent = `${r.dup[0]} is already in the list.`; return; }
    list = { ...r.list, warnings: [] }; dirty = true;
    addMsg.textContent = `Added ${row[0] || row[1]}${deviceFromSerial(row[cols.indexOf('Serial Number')]) ? ` (${deviceFromSerial(row[cols.indexOf('Serial Number')])})` : ''}.`;
    for (const c of cols) addInputs[c].value = '';
    changed(); addInputs.ID.focus();
  }
  // Another portal export into this list.
  moreFile.addEventListener('change', () => busy(moreBtn, async () => {
    const f = moreFile.files[0]; moreFile.value = '';
    if (!f) return;
    const form = new FormData(); form.append('file', f, f.name);
    const r = await api('POST', '/api/device-list', undefined, { form });
    const m = mergeRows(list, r.columns, r.rows);
    list = { ...m.list, warnings: [], file_name: [list.file_name, f.name].filter(Boolean).join(' + ') }; dirty = true;
    addMsg.textContent = `Added ${m.added} device${m.added === 1 ? '' : 's'} from ${f.name}${m.dup.length ? `; ${m.dup.length} already in the list, skipped` : ''}.`;
    changed();
  }).catch((e) => { addMsg.textContent = e.message; }));

  async function load(f) {
    if (!f) return;
    const form = new FormData();
    form.append('file', f, f.name);
    try {
      const r = await api('POST', '/api/device-list', undefined, { form });
      list = { wo: cleanWo(wo.value), columns: r.columns, rows: r.rows, warnings: r.warnings, file_name: r.file_name || f.name };
      changed();
    } catch (e) { render(); msgs.append(msg('bad', e.message)); }
  }

  file.addEventListener('change', () => { load(file.files[0]); file.value = ''; });
  ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, () => drop.classList.remove('over')));
  drop.addEventListener('drop', (e) => { e.preventDefault(); load(e.dataTransfer.files[0]); });
  // Enter in the Order # box does nothing (no form to submit, nothing to clear).
  wo.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); wo.blur(); } });
  wo.addEventListener('input', () => {
    if (opts.linked && opts.setOrder) opts.setOrder(wo.value);
    if (list) { list.wo = cleanWo(wo.value); changed(); } else render();
  });
  cust.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); cust.blur(); } });
  cust.addEventListener('input', () => render());
  // Suggest the saved customers' company names.
  if (!opts.linked) api('GET', '/api/customers').then((r) => {
    const names = [...new Set((r.customers || r || []).map((c) => c.company || c.name).filter(Boolean))].sort();
    custList.replaceChildren(...names.map((n) => el('option', { value: n })));
  }).catch(() => {});
  remove.addEventListener('click', () => {
    if (opts.confirmRemove && !confirm(opts.confirmRemove)) return;
    editing = false; list = null; savedId = null; shipId = null; dirty = false; if (!opts.linked) { wo.value = ''; cust.value = ''; ford.checked = fordDefault(); lastPrefill = cleanWo(woFallback()); } showNoLabelFields(true); changed();
  });
  // Customer and Ford box belong to no-label lists only (a label's customer is its Ship to).
  function showNoLabelFields(on) { if (custLabel) custLabel.classList.toggle('hidden', !on); if (fordLabel) fordLabel.classList.toggle('hidden', !on); }
  dl.addEventListener('click', (e) => busy(e.target, async () => {
    const res = await fetch('/api/device-list/xlsx', {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ device_list: { ...list, wo: woValue() } }),
    });
    if (!res.ok) { let m = `Download failed (${res.status})`; try { m = (await res.json()).error || m; } catch { /* not json */ } throw new Error(m); }
    const url = URL.createObjectURL(await res.blob());
    const a = el('a', { href: url, download: fileName() });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
    if (opts.linked) { toast(`Downloaded ${fileName()}`); return; }
    await save();
    toast(`Downloaded and saved ${fileName()}`);
  }));
  // Device list tab: keep the list with its Order # and customer (downloading saves it too).
  async function save() {
    if (shipId) {
      const r = await api('PUT', `/api/shipments/${shipId}/device-list`, { device_list: list.rows.length ? { wo: woValue(), columns: list.columns, rows: list.rows, file_name: list.file_name || '' } : null });
      dirty = false; render(); loadLog(true);
      opts.onSaved?.(r);
      return r;
    }
    const r = await api('POST', '/api/device-lists', { id: savedId, device_list: { ...list, wo: woValue(), customer: custValue(), ford: ford.checked } });
    savedId = r.id; dirty = false; render(); loadLog(true);
    opts.onSaved?.(r);
    return r;
  }
  if (saveBtn) saveBtn.addEventListener('click', (e) => busy(e.target, async () => { await save(); toast(`Saved ${woValue()}${custValue() ? ` · ${custValue()}` : ''}`); }));

  render();
  return {
    get: () => (list ? { ...list, wo: woValue() } : null),
    set: (l) => { list = l && l.rows?.length ? { ...l } : null; if (!opts.linked) wo.value = list?.wo || ''; render(); },
    refresh: render,
    /** Own tab: put the open shipment's Order # in the box once (real text you can change or clear). */
    prefill: () => {
      const v = cleanWo(woFallback());
      if (!opts.linked && v && v !== lastPrefill && !wo.value.trim() && !list) { wo.value = v; }
      lastPrefill = v;
      render();
    },
    focus: () => wo.focus(),
    /** A new, empty list (forgets the saved one that was open). */
    reset: () => {
      editing = false; list = null; savedId = null; shipId = null; dirty = false; showNoLabelFields(true);
      if (!opts.linked) { wo.value = ''; cust.value = ''; ford.checked = fordDefault(); lastPrefill = null; }
      addMsg.textContent = ''; render();
    },
    /** Open a saved list to look at, change or download again. */
    open: (s) => {
      list = { wo: s.wo, columns: s.columns, rows: s.rows, warnings: [], file_name: s.file_name };
      editing = false; savedId = s.id; shipId = null; showNoLabelFields(true); dirty = false; wo.value = s.wo; cust.value = s.customer || ''; ford.checked = !!s.ford; lastPrefill = cleanWo(woFallback());
      changed();
    },
    /** Change the list saved with a label (History): Save puts it back on that shipment. */
    openShipment: (s) => {
      const d = s.device_list;
      const w = cleanWo(s.order_number || d?.wo || '');
      list = d?.rows?.length ? { wo: w, columns: d.columns, rows: d.rows.map((r) => [...r]), warnings: [], file_name: d.file_name || '' } : null;
      editing = false; savedId = null; shipId = s.id; dirty = false; wo.value = w; cust.value = ''; showNoLabelFields(false); lastPrefill = cleanWo(woFallback());
      addMsg.textContent = ''; changed();
    },
  };
}

/**
 * Device lists made without a label (Ford, freight…), kept in History.
 * initDeviceListEditor() mounts the full editor in `root` (opened from History's
 * "+ Device list (no label)" or an entry's Open). extra.onSaved(list) after a save.
 */
export function initDeviceListEditor(h, root, extra = {}) {
  return mountDeviceList(root, h, {
    ...extra,
    intro: 'For devices shipped without a label from here (Ford, freight…). Add the BeWhere portal export (or type or scan devices in) and download “Order# - Devices.xlsx” with only ID, Serial Number and SIM (plus External Serial Number when the devices have one). It is saved in History with its Order #, customer and whether it is a Ford customer.',
  });
}

const day = (ms) => new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });

/** One saved no-label device list as a History entry. o: { isAdmin(), onOpen(s), onDeleted(), more(items) } */
export function deviceListItem(s, h, o = {}) {
  const { el, api, busy, toast } = h;
  const name = `${s.wo} - Devices.xlsx`;
  const time = new Date(s.updated_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const del = o.isAdmin?.() ? el('button', { class: 'danger', type: 'button', onclick: (e) => busy(e.target, async () => {
    if (!confirm(`Delete the device list ${s.wo}${s.customer ? ` (${s.customer})` : ''}? Its devices stay in the Device log.`)) return;
    await api('DELETE', `/api/device-lists/${s.id}`); toast('Deleted'); o.onDeleted?.();
  }) }, 'Delete') : null;
  return el('div', { class: 'list-item hrow devlist-row' },
    el('div', { class: 'top' },
      el('span', { class: 'hrow-title' }, el('span', { class: 'status nolabel' }, 'No label'), ' ', el('strong', {}, `Order ${s.wo}`),
        s.customer ? el('span', { class: 'muted small' }, ` · ${s.customer}`) : '', s.ford ? el('span', { class: 'rma-tag devlist-ford-tag' }, 'Ford') : ''),
      el('span', { class: 'muted small' }, time)),
    el('div', { class: 'muted small' }, `Device list · ${s.count} device${s.count === 1 ? '' : 's'}${s.types ? ` (${s.types})` : ''}${s.updated_by ? ` · ${s.updated_by}` : ''}`),
    s.match ? el('div', { class: 'small' }, 'Found: ', el('b', {}, s.match)) : '',
    el('div', { class: 'hrow-actions' },
      el('button', { class: 'btn small', type: 'button', onclick: (e) => busy(e.target, async () => o.onOpen?.(await api('GET', `/api/device-lists/${s.id}`))) }, 'Open'),
      el('a', { class: 'btn small', href: `/api/device-lists/${s.id}/devices.xlsx`, download: name }, 'Download'),
      o.more ? o.more([del]) : del));
}

const LOG_WORDS = {
  created: ['New list', 'added'], added: ['Added', 'added'], removed: ['Removed', 'removed'],
  deleted: ['List deleted', 'deleted'], label_bought: ['Label bought', 'shipped'],
  label_voided: ['Label voided', 'voided'], label_deleted: ['Voided label deleted', 'deleted'],
};
const when = (ms) => new Date(ms).toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });

/** One device log entry: when, who, what happened, to which list, and the devices (show/hide). */
export function deviceLogItem(e, h, o = {}) {
  const { el, table } = h;
  const [word, cls] = LOG_WORDS[e.action] || [e.action, ''];
  const n = e.devices.length;
  const sIdx = e.columns.indexOf('Serial Number');
  const types = sIdx >= 0 ? typeSummary(e.devices.map((r) => r[sIdx])) : '';
  const what = `${n} device${n === 1 ? '' : 's'}${types ? ` (${types})` : ''}`;
  const list = n ? el('details', { class: 'devlog-devices' }, el('summary', {}, n <= 3 ? e.devices.map((r) => r[0] || r[1]).join(', ') : 'show devices'),
    table(e.columns, e.devices.map((r) => el('tr', {}, r.map((v) => el('td', {}, v)))))) : '';
  return el('div', { class: o.compact ? 'devlog-row compact' : 'list-item devlog-row' },
    el('div', { class: 'grow' },
      el('div', { class: 'top' },
        el('span', {}, el('span', { class: `status devlog-${cls}` }, word), ' ',
          o.compact ? '' : el('b', {}, `Order ${e.wo || '—'}`), o.compact || !e.customer ? '' : ` · ${e.customer}`,
          o.compact ? '' : el('span', { class: 'muted small' }, e.source === 'label' ? ' · with a label' : ' · no label')),
        el('span', { class: 'muted small' }, `${when(e.at)}${e.user ? ` · ${e.user}` : ''}`)),
      el('div', { class: 'small' }, what), list));
}
