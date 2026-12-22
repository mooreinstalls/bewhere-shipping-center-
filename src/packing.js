// Packing calculator. Uses ONLY the box inventory and factory cartons.
//
// Order of preference for each package:
//   1. Full factory cartons (known dimensions and weight) — unless boxes_only
//   2. Confirmed packing rules (single-device and saved mixed-device corrections)
//   3. Computed fit in an inventory box / partial factory carton (marked "verify")
// Every package carries up to 3 box options with the best one preselected.
// The result is a suggestion: every package can be overridden before rating.

export const MODES = ['auto', 'factory_only', 'boxes_only'];
// Poly bag (padded mailer): suggested first whenever the devices fit in one.
export const POLY_BAG = { length: 13, width: 11, height: 2, tare: 0.05 };

const round1 = (n) => Math.ceil(n * 10) / 10;
const vol = (o) => o.length * o.width * o.height;
const dimsTxt = (o) => `${o.length}×${o.width}×${o.height}`;
const dimKey = (o) => [o.length, o.width, o.height].map(Number).sort((a, b) => b - a).join('x');

function orientations([a, b, c]) {
  return [[a, b, c], [a, c, b], [b, a, c], [b, c, a], [c, a, b], [c, b, a]];
}

/** How many identical items fit in a box using a simple aligned grid (best single orientation). */
export function gridCapacity(box, item) {
  const B = [box.length, box.width, box.height];
  let best = 0;
  for (const [x, y, z] of orientations([item.length, item.width, item.height])) {
    const n = Math.floor(B[0] / x) * Math.floor(B[1] / y) * Math.floor(B[2] / z);
    if (n > best) best = n;
  }
  return best;
}

export function resolveDevice(name, devices) {
  if (!name) return null;
  const norm = (s) => String(s).toLowerCase().replace(/[^a-z0-9+]/g, '');
  const n = norm(name);
  for (const d of devices) {
    if (norm(d.code) === n) return d;
    if ((d.aliases || []).some((a) => norm(a) === n)) return d;
  }
  return null;
}

const contentsMap = (contents) => Object.fromEntries(contents.map((c) => [c.device, c.quantity]));
const itemsWeight = (contents, devMap) => contents.reduce((s, c) => s + devMap[c.device].weight * c.quantity, 0);
const itemsVolume = (contents, devMap) => contents.reduce((s, c) => s + vol(devMap[c.device]) * c.quantity, 0);
const sameContents = (a, b) => {
  const ka = Object.keys(a); const kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => a[k] === b[k]);
};

function cartonTare(carton, devMap) {
  if (carton.weight == null) return null;
  const t = carton.weight - devMap[carton.device].weight * carton.quantity;
  return t > 0 ? t : 0;
}

/**
 * All box options able to hold `contents` (one package), best first.
 * Each option: { length,width,height, source, note, weight, weight_estimated, fill }
 */
export function boxOptions(contents, catalog, settings, mode, devMap) {
  const tare = settings.box_tare_lb ?? 0.3;
  const map = contentsMap(contents);
  const codes = Object.keys(map);
  const single = codes.length === 1 ? codes[0] : null;
  const qty = single ? map[single] : null;
  const itemsW = itemsWeight(contents, devMap);
  const itemsV = itemsVolume(contents, devMap);
  const opts = [];
  const add = (box, source, note, rank, weightOverride, boxTare = tare) => {
    const known = weightOverride != null;
    opts.push({
      length: box.length, width: box.width, height: box.height, source, note, rank,
      weight: known ? weightOverride : round1(itemsW + boxTare),
      weight_estimated: !known,
      fill: Math.round((itemsV / vol(box)) * 100),
    });
  };

  if (mode !== 'factory_only') {
    // Poly bag: the devices lie flat in one layer-grid inside 13 × 11 × 2.
    const bagShare = codes.reduce((t, c) => {
      const cap = gridCapacity(POLY_BAG, devMap[c]);
      return t + (cap ? map[c] / cap : Infinity);
    }, 0);
    if (bagShare <= 1 && mode !== 'boxes_only') add(POLY_BAG, 'polybag', 'Poly bag 13 × 11 × 2', -0.5, null, POLY_BAG.tare);
    // Confirmed rules.
    if (single) {
      for (const r of catalog.rules.filter((r) => r.device === single && r.max_quantity >= qty)) {
        const exact = r.max_quantity === qty && r.confirmed_weight != null;
        add({ length: r.box_length, width: r.box_width, height: r.box_height }, 'rule', r.note || 'Confirmed packing rule', 0, exact ? r.confirmed_weight : null);
      }
    }
    for (const r of catalog.mixed_rules || []) {
      const ok = codes.every((c) => (r.contents[c] || 0) >= map[c]);
      if (!ok) continue;
      const exact = sameContents(r.contents, map) && r.confirmed_weight != null;
      add({ length: r.box_length, width: r.box_width, height: r.box_height }, 'rule', r.note || 'Confirmed mixed packing', 0, exact ? r.confirmed_weight : null);
    }
    // Computed fits in inventory boxes.
    for (const b of catalog.boxes) {
      let fits;
      if (single) fits = gridCapacity(b, devMap[single]) >= qty;
      else {
        // Volume with slack AND the sum of each device's share of the box's grid capacity ≤ 1.
        const share = codes.reduce((t, c) => {
          const cap = gridCapacity(b, devMap[c]);
          return t + (cap ? map[c] / cap : Infinity);
        }, 0);
        fits = vol(b) >= itemsV * (settings.dunnage_factor ?? 1.25) && share <= 1;
      }
      if (fits) add(b, 'computed', single ? 'Computed fit — verify before shipping' : 'Mixed devices, estimated by volume — verify', 1);
    }
  }

  if (mode !== 'boxes_only' && single) {
    // Factory carton (full or partial) for that device.
    for (const c of catalog.cartons.filter((c) => c.device === single && c.quantity >= qty)) {
      const full = c.quantity === qty;
      const t = cartonTare(c, devMap);
      const w = full && c.weight != null ? c.weight : (t != null ? round1(itemsW + t) : null);
      add(c, full ? 'carton' : 'carton-partial',
        full ? (c.weight != null ? 'Full factory carton' : 'Full factory carton — weight TBD; weigh it')
          : 'Partial factory carton — weigh it',
        full ? -1 : 2, full && c.weight != null ? w : null);
      if (!full && w != null) opts[opts.length - 1].weight = w; // estimate, still flagged
    }
  }

  // Best first: confirmed > computed > partial carton; within a group smallest box.
  opts.sort((a, b) => a.rank - b.rank || vol(a) - vol(b));
  const seen = new Set();
  return opts.filter((o) => (seen.has(dimKey(o)) ? false : seen.add(dimKey(o))));
}

/** Largest number of `device` one package can hold, with the option that does it. */
function maxPerPackage(device, catalog, settings, mode, devMap) {
  let best = { cap: 0, box: null };
  if (mode !== 'factory_only') {
    for (const r of catalog.rules.filter((r) => r.device === device.code)) {
      if (r.max_quantity > best.cap) best = { cap: r.max_quantity };
    }
    for (const b of catalog.boxes) {
      const cap = gridCapacity(b, device);
      if (cap > best.cap) best = { cap };
    }
    const bag = mode === 'boxes_only' ? 0 : gridCapacity(POLY_BAG, device);
    if (bag > best.cap) best = { cap: bag };
  }
  if (mode !== 'boxes_only') {
    for (const c of catalog.cartons.filter((c) => c.device === device.code)) {
      if (c.quantity > best.cap) best = { cap: c.quantity };
    }
  }
  return best.cap;
}

function makePackage(contents, catalog, settings, mode, devMap, warnings) {
  const options = boxOptions(contents, catalog, settings, mode, devMap).slice(0, 3);
  if (!options.length) {
    warnings.push(`No ${mode === 'factory_only' ? 'factory carton' : 'box'} holds ${contents.map((c) => `${c.quantity} ${c.device}`).join(' + ')} — set the package by hand.`);
    return null;
  }
  const best = options[0];
  return {
    length: best.length, width: best.width, height: best.height,
    weight: best.weight, weight_estimated: best.weight_estimated,
    source: best.source, notes: [best.note],
    contents, options, selected_option: 0,
  };
}

function packSingle(device, qty, catalog, settings, mode, devMap, warnings) {
  const out = [];
  let remaining = qty;
  const cap = maxPerPackage(device, catalog, settings, mode, devMap);
  if (!cap) {
    warnings.push(`No ${mode === 'factory_only' ? 'factory carton' : 'box'} fits a ${device.code}.`);
    return out;
  }
  // Fill the biggest packages first, then fit the remainder in the best box.
  while (remaining > cap) {
    const p = makePackage([{ device: device.code, quantity: cap }], catalog, settings, mode, devMap, warnings);
    if (!p) return out;
    out.push(p);
    remaining -= cap;
  }
  const p = makePackage([{ device: device.code, quantity: remaining }], catalog, settings, mode, devMap, warnings);
  if (p) out.push(p);
  return out;
}

/**
 * @param items  [{ device: 'BeSol+', quantity: 3 }]  (device may be an alias)
 * @param mode   'auto' | 'factory_only' | 'boxes_only'
 * @returns { packages, warnings }
 */
export function suggestPackages(items, catalog, settings = {}, mode = 'auto') {
  if (!MODES.includes(mode)) mode = 'auto';
  const warnings = [];
  const devMap = Object.fromEntries(catalog.devices.map((d) => [d.code, d]));
  const totals = {};
  for (const it of items) {
    const d = resolveDevice(it.device, catalog.devices);
    const q = Math.floor(Number(it.quantity));
    if (!d) { warnings.push(`Unknown device "${it.device}" — add the package manually.`); continue; }
    if (!(q > 0)) { warnings.push(`Missing quantity for ${d.code}.`); continue; }
    totals[d.code] = (totals[d.code] || 0) + q;
  }

  const packages = [];
  const leftovers = {};

  // 1. Full factory cartons.
  for (const [code, q] of Object.entries(totals)) {
    let rem = q;
    const carton = mode === 'boxes_only' ? null : catalog.cartons.find((c) => c.device === code);
    if (carton && q >= carton.quantity) {
      const n = Math.floor(q / carton.quantity);
      for (let i = 0; i < n; i++) {
        const p = makePackage([{ device: code, quantity: carton.quantity }], catalog, settings, mode, devMap, warnings);
        if (p) packages.push(p);
      }
      rem = q - n * carton.quantity;
    }
    if (rem > 0) leftovers[code] = rem;
  }

  // 2. Leftovers: try one mixed package (not possible in factory-only mode).
  const codes = Object.keys(leftovers);
  if (codes.length > 1 && mode !== 'factory_only') {
    const contents = codes.map((c) => ({ device: c, quantity: leftovers[c] }));
    const opts = boxOptions(contents, catalog, settings, mode, devMap);
    if (opts.length) {
      packages.push(makePackage(contents, catalog, settings, mode, devMap, warnings));
      codes.length = 0;
    }
  }
  for (const c of codes) packages.push(...packSingle(devMap[c], leftovers[c], catalog, settings, mode, devMap, warnings));
  // Data sanity: confirmed boxes/cartons that hold more device volume than they have
  // mean the device dimensions in Settings are probably too large (e.g. retail box size).
  for (const p of packages) {
    const opt = p.options?.[p.selected_option ?? 0];
    if (opt && opt.fill > 100 && (opt.source === 'rule' || opt.source === 'carton')) {
      const msg = `${p.contents.map((c) => c.device).join('/')}: device dimensions × quantity exceed the ${dimsTxt(opt)} box volume (${opt.fill}%). Check the device dimensions in Settings.`;
      if (!warnings.includes(msg)) warnings.push(msg);
    }
  }
  return { packages, warnings };
}
