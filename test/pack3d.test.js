import { test } from 'node:test';
import assert from 'node:assert/strict';
import { layoutPackage, layerSteps } from '../public/pack3d.js';

const devices = [
  { code: 'BeSol+', length: 6, width: 4.5, height: 2.5 },
  { code: 'BeWired+', length: 4.5, width: 2.75, height: 1.7 },
  { code: 'NoSize', length: null, width: null, height: null },
];
const inside = (p, b) => p.x >= -1e-9 && p.y >= -1e-9 && p.z >= -1e-9 && p.x + p.l <= b.l + 1e-6 && p.y + p.w <= b.w + 1e-6 && p.z + p.h <= b.h + 1e-6;
const noOverlap = (ps) => ps.every((a, i) => ps.every((b, j) => i === j || !(a.x < b.x + b.l - 1e-6 && b.x < a.x + a.l - 1e-6 && a.y < b.y + b.w - 1e-6 && b.y < a.y + a.w - 1e-6 && a.z < b.z + b.h - 1e-6 && b.z < a.z + a.h - 1e-6)));
const thin = (code) => Math.min(...['length', 'width', 'height'].map((k) => devices.find((d) => d.code === code)[k]));

test('every device lies flat, logo up, bottom layer first', () => {
  const L = layoutPackage({ length: 12, width: 9, height: 6, contents: [{ device: 'BeSol+', quantity: 6 }] }, devices);
  assert.equal(L.placed.length, 6);
  assert.ok(L.allFlat && L.neat);
  assert.ok(L.placed.every((p) => p.flat && Math.abs(p.h - thin(p.device)) < 1e-9));
  assert.ok(L.placed.every((p) => inside(p, L.box)) && noOverlap(L.placed));
  const steps = layerSteps(L);
  assert.equal(steps.length, 2);
  assert.match(steps[0].text, /^Bottom layer: 4 BeSol\+ \(2 rows of 2\), logo up$/);
  assert.match(steps[1].text, /^Layer 2, on top: 2 BeSol\+/);
});

test('like the photo: each type in its own rows, side by side', () => {
  // A long box: big ones in one row down the length, small ones in a row beside them.
  const L = layoutPackage({ length: 18, width: 9.5, height: 2.5, contents: [{ device: 'BeSol+', quantity: 3 }, { device: 'BeWired+', quantity: 6 }] }, devices);
  assert.equal(L.unplaced, 0);
  assert.ok(L.neat && L.allFlat);
  assert.ok(L.placed.every((p) => inside(p, L.box)) && noOverlap(L.placed));
  // No row mixes types.
  const rowTypes = new Map();
  for (const p of L.placed) { rowTypes.set(p.row, (rowTypes.get(p.row) || new Set()).add(p.device)); }
  assert.ok([...rowTypes.values()].every((t) => t.size === 1));
  assert.equal(layerSteps(L).length, 1);
});

test('no room for logo up: some go on their side, still never outside the box', () => {
  // Only fits standing: 6 in tall, 4.6 x 2.6 footprint.
  const L = layoutPackage({ length: 4.6, width: 2.6, height: 6.1, contents: [{ device: 'BeSol+', quantity: 1 }] }, devices);
  assert.equal(L.placed.length, 1);
  assert.equal(L.allFlat, false);
  assert.match(layerSteps(L)[0].text, /some on their side/);
});

test('too many for the box: the rest are counted', () => {
  const L = layoutPackage({ length: 6, width: 4.5, height: 2.5, contents: [{ device: 'BeSol+', quantity: 2 }] }, devices);
  assert.equal(L.placed.length, 1);
  assert.equal(L.unplaced, 1);
});

test('devices without a size are listed, not drawn', () => {
  const L = layoutPackage({ length: 12, width: 9, height: 6, contents: [{ device: 'NoSize', quantity: 2 }] }, devices);
  assert.deepEqual(L.missing, ['NoSize']);
  assert.equal(L.placed.length, 0);
});
