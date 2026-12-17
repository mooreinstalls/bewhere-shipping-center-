// Customs card on New shipment / Return label. Shown only when the package
// crosses a border (e.g. devices going to BeWhere in Canada). Lines are filled
// from the devices on the shipment and each device's customs defaults in
// Settings → Devices; anything can be changed here for this shipment.
// The server checks everything again (src/customs.js); nothing is guessed.
//
// mountCustoms(root, h, hooks) — hooks:
//   catalog() → cfg.catalog            items()  → ship.items
//   kind() → 'outbound' | 'return'     orderNumber() → Order # on the screen
//   fromCountry(), toCountry()         user() → signed-in name
//   onChange()                         rates must be compared again

const TYPES = [
  ['RETURN_MERCHANDISE', 'Returned goods (repair / warranty / RMA)'],
  ['MERCHANDISE', 'Merchandise (sold goods)'],
  ['SAMPLE', 'Sample'],
  ['GIFT', 'Gift'],
  ['DOCUMENTS', 'Documents'],
  ['OTHER', 'Other'],
];
const round = (n, d = 2) => Math.round(n * 10 ** d) / 10 ** d;

export function mountCustoms(root, h, hooks) {
  const { el, clear } = h;
  let state = null; // { contents_type, contents_explanation, non_delivery, signer, duties, aes_itn, items, edited }
  let autoKey = '';
  let shown = false;

  const needed = () => (hooks.fromCountry() || 'US') !== (hooks.toCountry() || 'US');
  const legs = () => (hooks.kind() === 'return'
    ? { origin: hooks.toCountry() || 'US', dest: hooks.fromCountry() || 'US' }
    : { origin: hooks.fromCountry() || 'US', dest: hooks.toCountry() || 'US' });

  /** Lines built from the devices on the shipment and their defaults in Settings. */
  function autoLines() {
    const devs = new Map((hooks.catalog()?.devices || []).map((d) => [d.code, d]));
    return hooks.items().filter((i) => i.device && Number(i.quantity) > 0).map((i) => {
      const d = devs.get(i.device) || {};
      const q = Number(i.quantity);
      return {
        device: i.device,
        description: d.customs_description || '',
        tariff_number: d.hs_code || '',
        origin_country: d.origin_country || '',
        quantity: q,
        value: d.customs_value ? round(d.customs_value * q) : '',
        weight: d.weight ? round(d.weight * q, 3) : '',
      };
    });
  }
  const itemsKey = () => JSON.stringify(hooks.items().filter((i) => i.device && Number(i.quantity) > 0).map((i) => [i.device, Number(i.quantity)]));

  function fresh() {
    const rma = /^(RMA|BATCH)-/i.test(hooks.orderNumber() || '');
    return {
      contents_type: hooks.kind() === 'return' || rma ? 'RETURN_MERCHANDISE' : 'MERCHANDISE',
      contents_explanation: '', non_delivery: 'RETURN', signer: hooks.user() || '', duties: 'recipient', aes_itn: '',
      items: autoLines(), edited: false,
    };
  }

  const changed = () => { hooks.onChange(); };

  function render() {
    clear(root);
    if (!state) return;
    const { origin, dest } = legs();
    const field = (label, node, cls = '') => el('label', { class: cls }, label, node);
    const sel = (opts, value, on) => el('select', { onchange: (e) => { on(e.target.value); changed(); } },
      opts.map(([v, t]) => el('option', { value: v, selected: v === value }, t)));
    const inp = (value, on, attrs = {}) => el('input', { value: value ?? '', autocomplete: 'off', ...attrs,
      oninput: (e) => { on(e.target.value); if (e.target.value && Number(e.target.value) !== 0) e.target.classList.remove('missing'); changed(); } });

    const explain = field('Explain the contents', inp(state.contents_explanation, (v) => { state.contents_explanation = v; }), 'cus-wide');
    explain.classList.toggle('hidden', state.contents_type !== 'OTHER');
    const total = () => state.items.reduce((t, i) => t + (Number(i.value) || 0), 0);
    const totalEl = el('span', { class: 'muted small' });
    const aesWrap = field('AES ITN (US export filing, X + 14 digits)', inp(state.aes_itn, (v) => { state.aes_itn = v.trim().toUpperCase(); }, { placeholder: 'X20261217123456' }), 'cus-wide');
    const updateTotals = () => {
      totalEl.textContent = `Declared value: $${total().toFixed(2)} USD`;
      aesWrap.classList.toggle('hidden', !(origin === 'US' && dest !== 'CA' && state.items.some((i) => Number(i.value) > 2500)));
    };

    const lines = el('div');
    const drawLines = () => {
      clear(lines);
      state.items.forEach((it, n) => {
        const set = (k, conv = (v) => v) => (v) => { it[k] = conv(v); state.edited = true; updateTotals(); };
        lines.append(el('div', { class: 'cus-line' },
          field(`Description${it.device ? ` (${it.device})` : ''}`, inp(it.description, set('description'), { placeholder: 'e.g. GPS tracking device', class: it.description ? '' : 'missing' }), 'cus-desc'),
          field('HS / tariff code', inp(it.tariff_number, set('tariff_number'), { inputmode: 'decimal', placeholder: 'From BeWhere' }), 'cus-hs'),
          field('Made in', inp(it.origin_country, set('origin_country', (v) => v.trim().toUpperCase()), { maxlength: 2, placeholder: 'CN', class: it.origin_country ? '' : 'missing' }), 'cus-made'),
          field('Qty', inp(it.quantity, set('quantity'), { type: 'number', min: 1, inputmode: 'numeric' }), 'cus-qty'),
          field('Value USD (line total)', inp(it.value, set('value'), { type: 'number', min: 0, step: '0.01', inputmode: 'decimal', class: Number(it.value) > 0 ? '' : 'missing' }), 'cus-val'),
          field('Weight lb (line total)', inp(it.weight, set('weight'), { type: 'number', min: 0, step: '0.01', inputmode: 'decimal', class: Number(it.weight) > 0 ? '' : 'missing' }), 'cus-wt'),
          el('button', { class: 'x', type: 'button', 'aria-label': 'Remove customs line', onclick: () => { state.items.splice(n, 1); state.edited = true; drawLines(); changed(); } }, '×')));
      });
      if (!state.items.length) lines.append(el('p', { class: 'muted small' }, 'No lines yet. Add devices in step 3, or add a line by hand.'));
      updateTotals();
    };
    drawLines();

    root.append(
      el('p', { class: 'muted small' }, `This package crosses a border (${origin} → ${dest}), so UPS/FedEx need a customs declaration. Shippo makes the commercial invoice from it; print it with the label. Red fields are required.`),
      el('div', { class: 'cus-top' },
        field('What is in the box', sel(TYPES, state.contents_type, (v) => { state.contents_type = v; explain.classList.toggle('hidden', v !== 'OTHER'); })),
        field('Certified by (your full name)', inp(state.signer, (v) => { state.signer = v; })),
        explain,
        field('If it can\u2019t be delivered', sel([['RETURN', 'Return it to us'], ['ABANDON', 'Abandon it']], state.non_delivery, (v) => { state.non_delivery = v; })),
        field('Duties and taxes', sel([['recipient', 'Recipient pays'], ['sender', 'We pay (DDP)']], state.duties, (v) => { state.duties = v; })),
        aesWrap),
      el('h3', {}, 'What is in the box'),
      lines,
      el('div', { class: 'row wrap' },
        el('button', { class: 'btn small', type: 'button', onclick: () => { state.items.push({ description: '', tariff_number: '', origin_country: '', quantity: 1, value: '', weight: '' }); state.edited = true; drawLines(); changed(); } }, '+ Add line'),
        el('button', { class: 'btn small ghost', type: 'button', onclick: () => { state.items = autoLines(); state.edited = false; autoKey = itemsKey(); drawLines(); changed(); } }, 'Refill from devices'),
        totalEl),
      el('p', { class: 'muted small' }, 'Descriptions, HS codes, made-in countries and unit values for each device are kept in Settings → Devices (admin).'));
  }

  /** Call after anything that may change whether customs is needed or which devices ship. */
  function refresh() {
    const need = needed();
    root.closest('.card')?.classList.toggle('hidden', !need);
    if (!need) { shown = false; return; }
    if (!state) { state = fresh(); autoKey = itemsKey(); render(); shown = true; return; }
    // Devices changed and lines were not edited by hand: rebuild them.
    const key = itemsKey();
    if (key !== autoKey && !state.edited) { state.items = autoLines(); autoKey = key; render(); return; }
    if (!shown) { render(); shown = true; }
  }

  return {
    refresh,
    /** For the rate request: null when no border is crossed. */
    get: () => (needed() && state ? { ...state, items: state.items.map(({ device, ...i }) => i) } : null),
    /** Everything (also when hidden) for drafts. */
    snapshot: () => (state ? { ...state, items: state.items.map((i) => ({ ...i })) } : null),
    set: (c) => {
      state = c && typeof c === 'object' ? { ...fresh(), ...c, items: Array.isArray(c.items) ? c.items.map((i) => ({ ...i })) : [], edited: c.edited ?? true } : null;
      autoKey = itemsKey(); shown = false; refresh();
    },
  };
}
