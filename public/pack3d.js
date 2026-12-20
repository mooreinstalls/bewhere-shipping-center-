// 3D packing view: shows how a package's devices sit in its box, layer by layer.
//
// layoutPackage() works out a position for every device:
//  - one device type: the same aligned grid the packing calculator counts with
//    (the orientation that fits the most), filled from the bottom layer up;
//  - mixed devices: biggest first, each at the lowest free corner it fits.
// It is a guide, not a guarantee: a confirmed packing done by hand may differ.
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

/** How a device lies, from which of its own sides is up. */
function lying(dev, h) {
  const dims = [Number(dev.length), Number(dev.width), Number(dev.height)];
  const sorted = [...dims].sort((a, b) => a - b);
  if (Math.abs(h - sorted[0]) < EPS) return 'lying flat';
  if (Math.abs(h - sorted[2]) < EPS) return 'standing on end';
  return 'on its side';
}

function gridLayout(box, dev, qty) {
  let best = null;
  for (const [l, w, h] of orientations(Number(dev.length), Number(dev.width), Number(dev.height))) {
    const nx = Math.floor(box.l / l + EPS); const ny = Math.floor(box.w / w + EPS); const nz = Math.floor(box.h / h + EPS);
    const cap = nx * ny * nz;
    if (!cap) continue;
    // Most that fit; then fewest layers (fuller bottom layer); then flattest.
    const layers = Math.ceil(Math.min(qty, cap) / (nx * ny));
    if (!best || cap > best.cap || (cap === best.cap && (layers < best.layers || (layers === best.layers && h < best.h)))) best = { l, w, h, nx, ny, nz, cap, layers };
  }
  if (!best || best.cap < qty) return null;
  const placed = [];
  for (let i = 0; i < qty; i++) {
    const per = best.nx * best.ny;
    const z = Math.floor(i / per); const r = i % per;
    placed.push({ device: dev.code, x: (r % best.nx) * best.l, y: Math.floor(r / best.nx) * best.w, z: z * best.h, l: best.l, w: best.w, h: best.h });
  }
  return placed;
}

const lexLess = (a, b) => { for (let i = 0; i < a.length; i++) { if (a[i] < b[i] - EPS) return true; if (a[i] > b[i] + EPS) return false; } return false; };

function pointLayout(box, list) {
  const placed = []; let points = [{ x: 0, y: 0, z: 0 }]; let unplaced = 0;
  for (const dev of list) {
    let pick = null;
    for (const p of points) {
      for (const [l, w, h] of orientations(Number(dev.length), Number(dev.width), Number(dev.height))) {
        const c = { x: p.x, y: p.y, z: p.z, l, w, h };
        if (c.x + l > box.l + EPS || c.y + w > box.w + EPS || c.z + h > box.h + EPS) continue;
        if (placed.some((q) => overlap(c, q))) continue;
        // Lowest, then back, then left; flattest orientation first.
        const key = [c.z, c.y, c.x, h];
        if (!pick || lexLess(key, pick.key)) pick = { c, key };
      }
    }
    if (!pick) { unplaced++; continue; }
    const c = { device: dev.code, ...pick.c };
    placed.push(c);
    points = points.filter((p) => !(p.x >= c.x - EPS && p.x < c.x + c.l - EPS && p.y >= c.y - EPS && p.y < c.y + c.w - EPS && p.z >= c.z - EPS && p.z < c.z + c.h - EPS));
    points.push({ x: c.x + c.l, y: c.y, z: c.z }, { x: c.x, y: c.y + c.w, z: c.z }, { x: c.x, y: c.y, z: c.z + c.h });
  }
  return { placed, unplaced };
}

/**
 * pkg: { length, width, height, contents: [{ device, quantity }] }; devices: catalog devices.
 * → { box: {l,w,h}, placed: [{device,x,y,z,l,w,h}], unplaced, missing: [codes without sizes] }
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
    groups.push({ dev: d, q });
  }
  if (!(box.l > 0 && box.w > 0 && box.h > 0) || !groups.length) return { box, placed: [], unplaced: 0, missing };
  if (groups.length === 1) {
    const g = gridLayout(box, groups[0].dev, groups[0].q);
    if (g) return { box, placed: g, unplaced: 0, missing };
  }
  const list = groups.sort((a, b) => b.dev.length * b.dev.width * b.dev.height - a.dev.length * a.dev.width * a.dev.height)
    .flatMap((g) => Array(g.q).fill(g.dev));
  return { box, ...pointLayout(box, list), missing };
}

/** Layers bottom to top, each with what goes in it in plain words. */
export function layerSteps(layout, devices) {
  const byCode = Object.fromEntries((devices || []).map((d) => [d.code, d]));
  const zs = [...new Set(layout.placed.map((p) => Math.round(p.z * 1000) / 1000))].sort((a, b) => a - b);
  return zs.map((z, i) => {
    const items = layout.placed.filter((p) => Math.abs(p.z - z) < 1e-3);
    const groups = new Map();
    for (const p of items) {
      const k = `${p.device}|${p.l}|${p.w}|${p.h}`;
      if (!groups.has(k)) groups.set(k, { p, n: 0, xs: new Set(), ys: new Set() });
      const g = groups.get(k); g.n++; g.xs.add(p.x); g.ys.add(p.y);
    }
    const parts = [...groups.values()].map(({ p, n, xs, ys }) => {
      const grid = xs.size * ys.size === n && n > 1 ? ` (${xs.size} across × ${ys.size} deep)` : '';
      return `${n} ${p.device}${grid}, ${lying(byCode[p.device] || p, p.h)}`;
    });
    return { z, index: i, count: items.length, text: `${i === 0 ? 'Bottom layer' : `Layer ${i + 1}`}: ${parts.join(' + ')}` };
  });
}

// ---------- drawing ----------
const shade = (hex, f) => {
  const n = parseInt(hex.slice(1), 16);
  const c = [n >> 16, (n >> 8) & 255, n & 255].map((v) => Math.max(0, Math.min(255, Math.round(v * f))));
  return `rgb(${c.join(',')})`;
};

/** Draw the package into `root`. el = the app's element helper. Returns { destroy }. */
export function mount3d(root, pkg, devices, el) {
  const layout = layoutPackage(pkg, devices);
  const steps = layerSteps(layout, devices);
  const codes = [...new Set(layout.placed.map((p) => p.device))];
  const color = Object.fromEntries(codes.map((c, i) => [c, COLORS[i % COLORS.length]]));
  const canvas = el('canvas', { class: 'pack3d-canvas', role: 'img', 'aria-label': 'Packing view of the box and devices. Drag to turn it.' });
  const slider = el('input', { type: 'range', min: '1', max: String(Math.max(1, steps.length)), value: String(Math.max(1, steps.length)), 'aria-label': 'Layers shown' });
  const stepText = el('div', { class: 'pack3d-step' });
  const list = el('ol', { class: 'pack3d-steps' }, steps.map((s) => el('li', {}, s.text)));
  const legend = el('div', { class: 'pack3d-legend' }, codes.map((c) => { const sw = el('i'); sw.style.background = color[c]; return el('span', {}, sw, c); }));
  const notes = [];
  if (layout.missing.length) notes.push(`No size saved for ${[...new Set(layout.missing)].join(', ')} (Settings → Devices), so ${layout.missing.length === 1 ? 'it is' : 'they are'} not drawn.`);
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
    const maxZ = steps[shown - 1]?.z ?? Infinity;
    const items = layout.placed.filter((p) => p.z <= maxZ + 1e-3);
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
    const order = items.map((c) => ({ c, d: P(c.x + c.l / 2, c.y + c.w / 2, c.z + c.h / 2).d })).sort((a, b) => b.d - a.d);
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
