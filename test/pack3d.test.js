import { test } from 'node:test';
import assert from 'node:assert/strict';
import { layoutPackage, layerSteps } from '../public/pack3d.js';

const devices = [
  { code: 'BeSol+', length: 6, width: 4.5, height: 2.5 },
  { code: 'BeTen', length: 6, width: 2.75, height: 1.7 },
  { code: 'NoSize', length: null, width: null, height: null },
];
const inside = (p, b) => p.x >= 0 && p.y >= 0 && p.z >= 0 && p.x + p.l <= b.l + 1e-6 && p.y + p.w <= b.w + 1e-6 && p.z + p.h <= b.h + 1e-6;
const noOverlap = (ps) => ps.every((a, i) => ps.every((b, j) => i === j || !(a.x < b.x + b.l - 1e-6 && b.x < a.x + a.l - 1e-6 && a.y < b.y + b.w - 1e-6 && b.y < a.y + a.w - 1e-6 && a.z < b.z + b.h - 1e-6 && b.z < a.z + a.h - 1e-6)));

test('one device type: neat grid, bottom layer first', () => {
  const L = layoutPackage({ length: 12, width: 9, height: 6, contents: [{ device: 'BeSol+', quantity: 6 }] }, devices);
  assert.equal(L.placed.length, 6);
  assert.equal(L.unplaced, 0);
  assert.ok(L.placed.every((p) => inside(p, L.box)) && noOverlap(L.placed));
  const steps = layerSteps(L, devices);
  // 12×9×6 box: all 6 fit standing on end in one layer (4 across × 2 deep holds 8).
  assert.equal(steps.length, 1);
  assert.match(steps[0].text, /^Bottom layer: 6 BeSol\+, standing on end/);
  // A flat box: two layers lying flat, 2 × 2 on the bottom.
  const F = layoutPackage({ length: 12, width: 9, height: 5, contents: [{ device: 'BeSol+', quantity: 6 }] }, devices);
  const fs = layerSteps(F, devices);
  assert.equal(fs.length, 2);
  assert.match(fs[0].text, /^Bottom layer: 4 BeSol\+ \(2 across × 2 deep\), lying flat/);
  assert.match(fs[1].text, /^Layer 2: 2 BeSol\+/);
});

test('mixed devices fit without overlapping', () => {
  const L = layoutPackage({ length: 12, width: 9, height: 6, contents: [{ device: 'BeSol+', quantity: 3 }, { device: 'BeTen', quantity: 4 }] }, devices);
  assert.equal(L.placed.length + L.unplaced, 7);
  assert.equal(L.unplaced, 0);
  assert.ok(L.placed.every((p) => inside(p, L.box)) && noOverlap(L.placed));
});

test('too many for the box: the rest are counted, never drawn outside it', () => {
  const L = layoutPackage({ length: 6, width: 4.5, height: 2.5, contents: [{ device: 'BeSol+', quantity: 2 }] }, devices);
  assert.equal(L.placed.length, 1);
  assert.equal(L.unplaced, 1);
});

test('devices without a size are listed, not drawn', () => {
  const L = layoutPackage({ length: 12, width: 9, height: 6, contents: [{ device: 'NoSize', quantity: 2 }] }, devices);
  assert.deepEqual(L.missing, ['NoSize']);
  assert.equal(L.placed.length, 0);
});
