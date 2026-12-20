// 3D packing view: shows how a package's devices sit in its box, layer by layer.
//
// layoutPackage() works out a position for every device the way they are
// packed here (and how customers like to open them):
//  - every device box lies flat, logo up (its biggest side on top);
//  - each device type keeps to its own neat rows, side by side;
//  - the bottom layer is filled first, the next layer goes straight on top.
// When that cannot hold everything, it keeps the logo up where it can and puts
// a few on their side to fit (fine, and it says how many). It is a guide.
//
// mount3d(root, pkg, devices) draws it on a <canvas> (no libraries): drag to
// turn it, the slider builds it up one layer at a time, with plain-words steps.

const EPS = 1e-6;
const COLORS = ['#7c4dff', '#00a3a3', '#f08c00', '#d6336c', '#2f9e44', '#1c7ed6', '#a87b00', '#5f3dc4'];

function orientations(l, w, h) {
  const all = [[l, w, h], [l, h, w], [w, l, h], [w, h, l], [h, l, w], [h, w, l]];
  const seen = new Set();
  return all.filter((o) => { const k = o.join('x'); return seen.has(k) ? false : seen.add(k); });
}
const overlap = (a, b) => a.x < b.x + b.l - EPS && b.x < a.x + a.l - EPS && a.y < b.y + b.w - EPS && b.y < a.y + a.w - EPS && a.z < b.z + b.h - EPS && b.z < a.z + a.h - EPS;
const sides = (d) => [Number(d.length), Number(d.width), Number(d.height)].sort((a, b) => b - a); // [long, mid, thin]

/**
 * Neat rows of each type. A row runs along one side of the box, stacked as high
 * as the box allows; rows sit side by side across the other side, each type
 * together. As many rows as possible lie flat (logo up); when the box needs it,
 * the rest of that type go in rows on their side next to them.
 * Tries rows along the length and along the width and keeps the plan with the
 * most logos up, then the lowest stacks, then the least room used.
 */
function rowLayout(box, groups) {
  let best = null;
  for (const along of ['l', 'w']) {
    const runLen = along === 'l' ? box.l : box.w;
    const across = along === 'l' ? box.w : box.l;
    // Every way one type can fill its rows: { width, flat, high, rows: [{u,v,h,perLevel,levels,flat,count}] }.
    const perType = groups.map((g) => {
      const thin = sides(g.dev)[2];
      const ors = orientations(Number(g.dev.length), Number(g.dev.width), Number(g.dev.height)).map(([u, v, h]) => {
        const perLevel = Math.floor(runLen / u + EPS); const levels = Math.floor(box.h / h + EPS);
        return { u, v, h, perLevel, levels, per: perLevel * levels, flat: Math.abs(h - thin) < EPS };
      }).filter((o) => o.per > 0);
      const flats = ors.filter((o) => o.flat); const others = ors.filter((o) => !o.flat);
      const opts = [];
      const rowsOf = (o, n) => { // n devices in rows of o, bottom level of every row first
        const rows = Math.ceil(n / o.per); const high = Math.ceil(n / (rows * o.perLevel));
        return { rows, high };
      };
      for (const f of flats) {
        // All flat.
        const a = rowsOf(f, g.q);
        opts.push({ width: a.rows * f.v, flat: g.q, high: a.high, parts: [{ o: f, n: g.q, ...a }] });
        // k flat rows, the rest on their side.
        for (const o of others) {
          for (let k = 1; k * f.per < g.q; k++) {
            const nf = k * f.per; const b = rowsOf(o, g.q - nf); const fa = rowsOf(f, nf);
            opts.push({ width: k * f.v + b.rows * o.v, flat: nf, high: Math.max(fa.high * f.h, b.high * o.h) / f.h, parts: [{ o: f, n: nf, ...fa }, { o, n: g.q - nf, ...b }] });
          }
        }
      }
      for (const o of others) { const a = rowsOf(o, g.q); opts.push({ width: a.rows * o.v, flat: 0, high: a.high, parts: [{ o, n: g.q, ...a }] }); }
      return opts;
    });
    if (perType.some((o) => !o.length)) continue;
    // Best combination (few types, so try them all; cap the work).
    let pick = null; let tries = 0;
    const walk = (t, chosen, width) => {
      if (width > across + EPS || tries > 20000) return;
      if (t === perType.length) {
        tries++;
        const flat = chosen.reduce((s, c) => s + c.flat, 0); const high = Math.max(...chosen.map((c) => c.high));
        const score = [-flat, high, width];
        if (!pick || lexLess(score, pick.score)) pick = { chosen: [...chosen], score };
        return;
      }
      for (const o of perType[t]) { chosen.push(o); walk(t + 1, chosen, width + o.width); chosen.pop(); }
    };
    walk(0, [], 0);
    if (!pick) continue;
    // Spare room: an extra row for a type when that lowers its stack.
    let used = pick.score[2];
    for (const c of pick.chosen) for (const pt of c.parts) {
      while (pt.high > 1 && used + pt.o.v <= across + EPS) {
        const rows = pt.rows + 1; const high = Math.ceil(pt.n / (rows * pt.o.perLevel));
        if (high >= pt.high) break;
        Object.assign(pt, { rows, high }); used += pt.o.v;
      }
    }
    const flatAll = pick.chosen.reduce((s, c) => s + c.flat, 0);
    const maxH = Math.max(...pick.chosen.flatMap((c) => c.parts.map((pt) => pt.high * pt.o.h)));
    const score = [-flatAll, maxH, used];
    if (!best || lexLess(score, best.score)) best = { along, chosen: pick.chosen, score };
  }
  if (!best) return null;
  const placed = []; let offset = 0; let rowId = 0;
  best.chosen.forEach((c, t) => {
    for (const pt of c.parts) {
      const { o } = pt; let n = 0;
      for (let lv = 0; lv < pt.high && n < pt.n; lv++) {
        for (let r = 0; r < pt.rows && n < pt.n; r++) {
          for (let i = 0; i < o.perLevel && n < pt.n; i++, n++) {
            const runPos = i * o.u; const acrossPos = offset + r * o.v;
            const base = { device: groups[t].dev.code, z: lv * o.h, h: o.h, level: lv, row: `${t}-${rowId + r}`, flat: o.flat };
            placed.push(best.along === 'l' ? { ...base, x: runPos, y: acrossPos, l: o.u, w: o.v } : { ...base, x: acrossPos, y: runPos, l: o.v, w: o.u });
          }
        }
      }
      offset += pt.rows * o.v; rowId += pt.rows;
    }
  });
  return placed;
}

const lexLess = (a, b) => { for (let i = 0; i < a.length; i++) { if (a[i] < b[i] - EPS) return true; if (a[i] > b[i] + EPS) return false; } return false; };

/** Fallback: biggest first, each at the lowest free corner; flatOnly keeps every logo up. */
function pointLayout(box, list, flatOnly) {
  const placed = []; let points = [{ x: 0, y: 0, z: 0 }]; let unplaced = 0;
  for (const dev of list) {
    let pick = null;
    const thin = sides(dev)[2];
    for (const p of points) {
      for (const [l, w, h] of orientations(Number(dev.length), Number(dev.width), Number(dev.height))) {
        if (flatOnly && Math.abs(h - thin) > EPS) continue;
        const c = { x: p.x, y: p.y, z: p.z, l, w, h };
        if (c.x + l > box.l + EPS || c.y + w > box.w + EPS || c.z + h > box.h + EPS) continue;
        if (placed.some((q) => overlap(c, q))) continue;
        const key = [c.z, h, c.y, c.x];
        if (!pick || lexLess(key, pick.key)) pick = { c, key };
      }
    }
    if (!pick) { unplaced++; continue; }
    const c = { device: dev.code, ...pick.c, flat: Math.abs(pick.c.h - thin) < EPS };
    placed.push(c);
    points = points.filter((p) => !(p.x >= c.x - EPS && p.x < c.x + c.l - EPS && p.y >= c.y - EPS && p.y < c.y + c.w - EPS && p.z >= c.z - EPS && p.z < c.z + c.h - EPS));
    points.push({ x: c.x + c.l, y: c.y, z: c.z }, { x: c.x, y: c.y + c.w, z: c.z }, { x: c.x, y: c.y, z: c.z + c.h });
  }
  // Levels by height in the box, for the layer slider.
  const zs = [...new Set(placed.map((p) => Math.round(p.z * 1000) / 1000))].sort((a, b) => a - b);
  for (const p of placed) p.level = zs.indexOf(Math.round(p.z * 1000) / 1000);
  return { placed, unplaced };
}

/**
 * pkg: { length, width, height, contents: [{ device, quantity }] }; devices: catalog devices.
 * → { box: {l,w,h}, placed: [{device,x,y,z,l,w,h,level,flat}], unplaced, missing, neat, allFlat }
 */
export function layoutPackage(pkg, devices) {
  const box = { l: Number(pkg.length), w: Number(pkg.width), h: Number(pkg.height) };
  const byCode = Object.fromEntries((devices || []).map((d) => [d.code, d]));
  const missing = []; const groups = [];
  for (const c of pkg.contents || []) {
    const d = byCode[c.device];
    const q = Math.floor(Number(c.quantity)) || 0;
    if (!q) continue;
    if (!d || !(Number(d.length) > 0 && Number(d.width) > 0 && Number(d.height) > 0)) { missing.push(c.device); continue; }
    const g = groups.find((x) => x.dev.code === d.code);
    if (g) g.q += q; else groups.push({ dev: d, q });
  }
  const empty = { box, placed: [], unplaced: 0, missing, neat: true, allFlat: true };
  if (!(box.l > 0 && box.w > 0 && box.h > 0) || !groups.length) return empty;
  // Biggest device first (it goes in the first rows).
  groups.sort((a, b) => sides(b.dev)[0] * sides(b.dev)[1] - sides(a.dev)[0] * sides(a.dev)[1]);
  const rows = rowLayout(box, groups);
  if (rows) return { box, placed: rows, unplaced: 0, missing, neat: true, allFlat: rows.every((p) => p.flat) };
  const list = groups.flatMap((g) => Array(g.q).fill(g.dev));
  const flat = pointLayout(box, list, true);
  if (!flat.unplaced) return { box, ...flat, missing, neat: false, allFlat: true };
  const any = pointLayout(box, list, false);
  const r = any.unplaced < flat.unplaced ? any : flat;
  return { box, ...r, missing, neat: false, allFlat: r.placed.every((p) => p.flat) };
}

/** Layers bottom to top, each with what goes in it in plain words. */
export function layerSteps(layout) {
  const levels = [...new Set(layout.placed.map((p) => p.level ?? 0))].sort((a, b) => a - b);
  return levels.map((lv, i) => {
    const items = layout.placed.filter((p) => (p.level ?? 0) === lv);
    const byType = new Map();
    for (const p of items) {
      if (!byType.has(p.device)) byType.set(p.device, { n: 0, rows: new Map(), flat: true });
      const g = byType.get(p.device); g.n++; g.flat = g.flat && p.flat;
      if (p.row != null) g.rows.set(p.row, (g.rows.get(p.row) || 0) + 1);
    }
    const parts = [...byType].map(([code, g]) => {
      const counts = [...g.rows.values()];
      const rowTxt = counts.length ? (counts.length === 1 ? `1 row of ${counts[0]}` : counts.every((c) => c === counts[0]) ? `${counts.length} rows of ${counts[0]}` : `${counts.length} rows`) : '';
      return `${g.n} ${code}${rowTxt ? ` (${rowTxt})` : ''}${g.flat ? '' : ', some on their side'}`;
    });
    const allFlat = [...byType.values()].every((g) => g.flat);
    return { level: lv, index: i, count: items.length, text: `${i === 0 ? 'Bottom layer' : `Layer ${i + 1}, on top`}: ${parts.join(' + ')}${allFlat ? ', logo up' : ''}` };
  });
}

// ---------- drawing ----------
/**
 * Far to near for boxes that do not overlap: one is behind another when they are
 * apart along an axis and it is on the far side (dir: how depth grows along x, y, z).
 * Picks, each time, a box with nothing left behind it.
 */
function drawOrder(items, dir) {
  const lo = (p) => [p.x, p.y, p.z]; const hi = (p) => [p.x + p.l, p.y + p.w, p.z + p.h];
  const behind = (a, b) => { // a must be drawn before b
    for (let k = 0; k < 3; k++) {
      if (Math.abs(dir[k]) < 1e-9) continue;
      if (hi(a)[k] <= lo(b)[k] + EPS) return dir[k] > 0 ? false : true; // a on the low side
      if (hi(b)[k] <= lo(a)[k] + EPS) return dir[k] > 0;
    }
    return false;
  };
  const left = [...items]; const out = [];
  while (left.length) {
    let i = left.findIndex((a) => !left.some((b) => b !== a && behind(b, a)));
    if (i < 0) i = 0; // a cycle (should not happen): draw something
    out.push(left.splice(i, 1)[0]);
  }
  return out;
}
const shade = (hex, f) => {
  const n = parseInt(hex.slice(1), 16);
  const c = [n >> 16, (n >> 8) & 255, n & 255].map((v) => Math.max(0, Math.min(255, Math.round(v * f))));
  return `rgb(${c.join(',')})`;
};

/** Draw the package into `root`. el = the app's element helper. Returns { destroy }. */
export function mount3d(root, pkg, devices, el) {
  const layout = layoutPackage(pkg, devices);
  const steps = layerSteps(layout);
  const codes = [...new Set(layout.placed.map((p) => p.device))];
  const color = Object.fromEntries(codes.map((c, i) => [c, COLORS[i % COLORS.length]]));
  const canvas = el('canvas', { class: 'pack3d-canvas', role: 'img', 'aria-label': 'Packing view of the box and devices. Drag to turn it.' });
  const slider = el('input', { type: 'range', min: '1', max: String(Math.max(1, steps.length)), value: String(Math.max(1, steps.length)), 'aria-label': 'Layers shown' });
  const stepText = el('div', { class: 'pack3d-step' });
  const list = el('ol', { class: 'pack3d-steps' }, steps.map((s) => el('li', {}, s.text)));
  const legend = el('div', { class: 'pack3d-legend' }, el('span', { class: 'muted' }, el('b', { class: 'pack3d-logo' }), 'logo'), codes.map((c) => { const sw = el('i'); sw.style.background = color[c]; return el('span', {}, sw, c); }));
  const notes = [];
  if (layout.missing.length) notes.push(`No size saved for ${[...new Set(layout.missing)].join(', ')} (Settings → Devices), so ${layout.missing.length === 1 ? 'it is' : 'they are'} not drawn.`);
  const onSide = layout.placed.filter((p) => !p.flat).length;
  const info = onSide ? `Logo up where it fits; ${onSide} on ${onSide === 1 ? 'its' : 'their'} side to fit this box.` : '';
  if (!onSide && layout.placed.length && !layout.neat) notes.push('Logo up, but the types could not each keep to their own rows in this box.');
  if (layout.unplaced) notes.push(`${layout.unplaced} device${layout.unplaced === 1 ? '' : 's'} did not fit in this simple layout. The box may still work packed by hand; check it.`);
  if (!layout.placed.length && !notes.length) notes.push('Enter the box size and what goes in it to see the packing.');
  root.replaceChildren(
    el('div', { class: 'pack3d' },
      el('div', { class: 'pack3d-view' }, canvas,
        el('div', { class: 'pack3d-hint small muted' }, 'Drag to turn · ', el('button', { type: 'button', class: 'linkish', onclick: () => { yaw = -0.6; pitch = 0.5; draw(); } }, 'Reset view'))),
      el('div', { class: 'pack3d-side' },
        legend,
        steps.length > 1 ? el('label', { class: 'small' }, 'Build it up one layer at a time', slider) : '',
        stepText,
        steps.length ? list : '',
        info ? el('p', { class: 'small muted' }, info) : '',
        ...notes.map((n) => el('p', { class: 'small pack3d-note' }, n)),
        el('p', { class: 'small muted' }, `Box ${layout.box.l} × ${layout.box.w} × ${layout.box.h} in (L × W × H). A guide: a confirmed packing may be done differently.`))));

  let yaw = -0.6; let pitch = 0.5;
  const ctx = canvas.getContext('2d');
  function draw() {
    const dpr = window.devicePixelRatio || 1;
    const W = canvas.clientWidth || 360; const H = canvas.clientHeight || 280;
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const { l, w, h } = layout.box;
    if (!(l > 0 && w > 0 && h > 0)) return;
    const shown = Number(slider.value);
    const maxLevel = steps[shown - 1]?.level ?? Infinity;
    const items = layout.placed.filter((p) => (p.level ?? 0) <= maxLevel);
    // Centre the box, turn it (yaw round the vertical, then pitch), project.
    const cy = Math.cos(yaw); const sy = Math.sin(yaw); const cp = Math.cos(pitch); const sp = Math.sin(pitch);
    const rot = (x, y, z) => {
      x -= l / 2; y -= w / 2; z -= h / 2;
      const x1 = x * cy - y * sy; const y1 = x * sy + y * cy; // ground plane
      // Looking down into the box from the front: back (y1+) is higher on screen; d grows away from the viewer.
      return { x: x1, y: -z * cp - y1 * sp, d: y1 * cp - z * sp };
    };
    const diag = Math.hypot(l, w, h);
    const scale = Math.min(W, H) * 0.82 / diag;
    const P = (x, y, z) => { const r = rot(x, y, z); return { x: W / 2 + r.x * scale, y: H / 2 + r.y * scale, d: r.d }; };
    const corners = (c) => [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]].map(([a, b, d]) => P(c.x + a * c.l, c.y + b * c.w, c.z + d * c.h));
    const FACES = [[0, 1, 2, 3, 0.55], [4, 5, 6, 7, 1], [0, 1, 5, 4, 0.8], [3, 2, 6, 7, 0.7], [0, 3, 7, 4, 0.65], [1, 2, 6, 5, 0.75]];
    const boxC = corners({ x: 0, y: 0, z: 0, l, w, h });
    const edges = [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]];
    const line = (a, b, style, width = 1) => { ctx.strokeStyle = style; ctx.lineWidth = width; ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); };
    // Floor of the box, then the far edges.
    ctx.fillStyle = 'rgba(140,110,60,.10)';
    ctx.beginPath(); [0, 1, 2, 3].forEach((i, k) => (k ? ctx.lineTo(boxC[i].x, boxC[i].y) : ctx.moveTo(boxC[i].x, boxC[i].y))); ctx.closePath(); ctx.fill();
    const mid = (e) => (boxC[e[0]].d + boxC[e[1]].d) / 2;
    const centerD = boxC.reduce((s, c) => s + c.d, 0) / 8;
    for (const e of edges) if (mid(e) >= centerD - EPS) line(boxC[e[0]], boxC[e[1]], 'rgba(120,90,40,.45)');
    // Devices, far to near; each face drawn if it faces the viewer.
    const order = drawOrder(items, [sy * cp, cy * cp, -sp]).map((c) => ({ c }));
    for (const { c } of order) {
      const pts = corners(c);
      const faces = FACES.map(([a, b, cc, d, f]) => ({ q: [pts[a], pts[b], pts[cc], pts[d]], f }))
        .filter(({ q }) => ((q[1].x - q[0].x) * (q[2].y - q[0].y) - (q[1].y - q[0].y) * (q[2].x - q[0].x)) !== 0)
        .sort((A, B) => B.q.reduce((s, p) => s + p.d, 0) - A.q.reduce((s, p) => s + p.d, 0));
      for (const { q, f } of faces) {
        ctx.beginPath(); q.forEach((p, k) => (k ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y))); ctx.closePath();
        ctx.fillStyle = shade(color[c.device], f); ctx.fill();
        ctx.strokeStyle = 'rgba(0,0,0,.35)'; ctx.lineWidth = 0.8; ctx.stroke();
      }
      // Logo on the top of a box lying flat: a dark bar along its long side.
      if (c.flat) {
        const cx = c.x + c.l / 2; const cyy = c.y + c.w / 2; const top = c.z + c.h;
        const [a1, b1] = c.l >= c.w ? [P(cx - c.l * 0.28, cyy, top), P(cx + c.l * 0.28, cyy, top)] : [P(cx, cyy - c.w * 0.28, top), P(cx, cyy + c.w * 0.28, top)];
        line(a1, b1, 'rgba(20,20,30,.55)', Math.max(1.5, scale * 0.35));
      }
    }
    // Near edges of the box on top.
    for (const e of edges) if (mid(e) < centerD - EPS) line(boxC[e[0]], boxC[e[1]], 'rgba(120,90,40,.9)', 1.6);
    const s = steps[shown - 1];
    stepText.textContent = s ? `Showing ${shown === steps.length ? 'all layers' : `layers 1–${shown}`} · ${items.length} of ${layout.placed.length} devices` : '';
    [...list.children].forEach((li, i) => li.classList.toggle('done', i < shown));
  }
  slider.addEventListener('input', draw);
  let drag = null;
  canvas.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY, yaw, pitch }; canvas.setPointerCapture(e.pointerId); });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag) return;
    yaw = drag.yaw + (e.clientX - drag.x) * 0.01;
    pitch = Math.max(0.05, Math.min(1.45, drag.pitch + (e.clientY - drag.y) * 0.01));
    draw();
  });
  const end = () => { drag = null; };
  canvas.addEventListener('pointerup', end); canvas.addEventListener('pointercancel', end);
  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => draw()) : null;
  ro?.observe(canvas);
  requestAnimationFrame(draw);
  return { destroy: () => ro?.disconnect(), layout, steps };
}
