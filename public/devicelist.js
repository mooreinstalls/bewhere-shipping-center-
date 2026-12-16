// Device list: the BeWhere portal's device export → "WO# - Devices.xlsx" with
// only the columns needed to assign devices to a customer account
// (ID, Serial Number, SIM, and External Serial Number when filled in).
//
// mountDeviceList() builds the panel inside `root`. It is used on its own tab
// and on the New shipment page, where the list is saved with the order and the
// file is named after the order's Order #: with opts.linked the Order # box
// here and the one in Ship to are the same value (opts.setOrder writes it back).

const cleanWo = (v) => String(v || '').replace(/[\\/:*?"<>|]/g, '').replace(/\s+/g, ' ').trim();

export function mountDeviceList(root, h, opts = {}) {
  const { $, el, clear, msg, table, busy, api, toast } = h;
  const woFallback = opts.woFallback || (() => '');
  const onChange = opts.onChange || (() => {});
  let list = opts.initial || null;

  const wo = el('input', { autocomplete: 'off', placeholder: 'e.g. 131' });
  const file = el('input', { type: 'file', accept: '.xlsx,.csv,.xls,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv' });
  const drop = el('label', { class: 'dropzone' }, file,
    el('svg', { class: 'ico' }), // icon filled below (createElement can't build SVG <use>)
    el('span', {}, el('b', {}, 'Add the portal device export'), ' (.xlsx or .csv)', el('br'), el('small', { class: 'muted' }, 'or drag it here')));
  drop.querySelector('svg').outerHTML = '<svg class="ico"><use href="#i-upload"/></svg>';
  const msgs = el('div');
  const preview = el('div');
  const dl = el('button', { class: 'btn primary', type: 'button' }, 'Download device list');
  const remove = el('button', { class: 'btn', type: 'button' }, opts.removeLabel || 'Start over');
  const woLabel = el('label', { class: 'span2 wo-label' }, 'Order #', wo);
  const linkedNote = el('p', { class: 'small muted' });

  root.replaceChildren(
    opts.intro ? el('p', { class: 'muted small' }, opts.intro) : '',
    el('div', { class: 'grid' }, woLabel), opts.linked ? linkedNote : '', drop, msgs, preview, el('div', { class: 'row wrap' }, dl, remove));

  // Linked (New shipment): the Order # is Ship to's. On its own tab: only what is in the box.
  const woValue = () => (opts.linked ? cleanWo(woFallback()) : cleanWo(wo.value));
  let lastPrefill = null;
  const fileName = () => `${woValue()} - Devices.xlsx`;

  function render() {
    clear(msgs); clear(preview);
    linkedNote.textContent = 'Same Order # as in Ship to; the file is named after it.';
    if (opts.linked) { if (document.activeElement !== wo) wo.value = woFallback() || ''; }
    else if (list && wo.value !== (list.wo || '') && document.activeElement !== wo) wo.value = list.wo || '';
    drop.classList.toggle('hidden', !!list);
    remove.classList.toggle('hidden', !list);
    dl.classList.toggle('hidden', !list);
    dl.disabled = !(list && woValue());
    dl.textContent = woValue() ? `Download “${fileName()}”` : 'Download device list';
    if (!list) return;
    for (const w of list.warnings || []) msgs.append(msg('warn', w));
    if (!woValue()) msgs.append(msg('info', 'Enter the Order # to download.'));
    const tbl = table(list.columns, list.rows.map((r) => el('tr', {}, r.map((v) => el('td', {}, v)))));
    const summary = `${list.rows.length} device${list.rows.length === 1 ? '' : 's'}${list.file_name ? ` from ${list.file_name}` : ''}`;
    preview.append(opts.compact
      ? el('details', { class: 'devlist' }, el('summary', {}, summary, ' · show list'), tbl)
      : el('div', {}, el('p', { class: 'small muted' }, summary), tbl));
  }
  function changed() { render(); onChange(list); }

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
  remove.addEventListener('click', () => {
    if (opts.confirmRemove && !confirm(opts.confirmRemove)) return;
    list = null; if (!opts.linked) { wo.value = ''; lastPrefill = cleanWo(woFallback()); } changed();
  });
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
    toast(`Downloaded ${fileName()}`);
  }));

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
  };
}

/** The Device list tab. */
export function initDeviceList(h, extra = {}) {
  const panel = mountDeviceList(h.$('#devicesMount'), h, {
    ...extra,
    intro: 'Make the device list for assigning devices to a customer account. Export the devices from the BeWhere portal, add the export here, and download “Order# - Devices.xlsx” with only ID, Serial Number and SIM (plus External Serial Number when the devices have one). To keep it with an order, use the Device list button on New shipment.',
  });
  return panel;
}
