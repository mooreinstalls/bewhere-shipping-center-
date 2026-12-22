import { test } from 'node:test';
import assert from 'node:assert/strict';
import { suggestPackages, gridCapacity, resolveDevice } from '../src/packing.js';
import { DEFAULT_DEVICES, DEFAULT_CARTONS, DEFAULT_BOXES, DEFAULT_RULES } from '../src/seed.js';

const catalog = {
  devices: DEFAULT_DEVICES,
  cartons: DEFAULT_CARTONS.map((c, i) => ({ id: i + 1, ...c })),
  boxes: DEFAULT_BOXES.map((b, i) => ({ id: i + 1, ...b })),
  rules: DEFAULT_RULES.map((r, i) => ({
    id: i + 1, device: r.device, max_quantity: r.max_quantity,
    box_length: r.box[0], box_width: r.box[1], box_height: r.box[2], note: r.note, confirmed_weight: null,
  })),
  mixed_rules: [],
};
const settings = { box_tare_lb: 0.3, dunnage_factor: 1.25 };
const dims = (p) => [p.length, p.width, p.height].join('x');

test('aliases resolve for packaging', () => {
  assert.equal(resolveDevice('B4 BeSol+', catalog.devices).code, 'BeSol+');
  assert.equal(resolveDevice('B4 BeTen+', catalog.devices).code, 'BeTen');
  assert.equal(resolveDevice('bemini', catalog.devices).code, 'BeMini');
  assert.equal(resolveDevice('Widget', catalog.devices), null);
});

test('confirmed rule: 15 BeSol+ -> 16x10x6', () => {
  const { packages } = suggestPackages([{ device: 'BeSol+', quantity: 15 }], catalog, settings);
  assert.equal(packages.length, 1);
  assert.equal(dims(packages[0]), '16x10x6');
  assert.equal(packages[0].source, 'rule');
});

test('confirmed rule: 12 and 10 BeSol+ -> 16x10x6', () => {
  for (const q of [10, 12]) {
    const { packages } = suggestPackages([{ device: 'B4 BeSol+', quantity: q }], catalog, settings);
    assert.equal(dims(packages[0]), '16x10x6');
    assert.equal(packages[0].source, 'rule');
  }
});

test('confirmed rule: 20 BeTen -> 15x12x4', () => {
  const { packages } = suggestPackages([{ device: 'BeTen', quantity: 20 }], catalog, settings);
  assert.equal(packages.length, 1);
  assert.equal(dims(packages[0]), '15x12x4');
});

test('full factory cartons first, remainder in boxes', () => {
  const { packages } = suggestPackages([{ device: 'BeTen', quantity: 45 }], catalog, settings);
  assert.equal(packages[0].source, 'carton');
  assert.equal(packages[0].weight, 23);
  assert.equal(packages[1].contents[0].quantity, 5);
});

test('BeMini carton weight is TBD -> flagged as estimated', () => {
  const { packages } = suggestPackages([{ device: 'BeMini', quantity: 30 }], catalog, settings);
  assert.equal(packages[0].source, 'carton');
  assert.equal(packages[0].weight_estimated, true);
});

test('single small device gets a poly bag, or a computed box in Regular boxes mode', () => {
  assert.equal(suggestPackages([{ device: 'BeBat', quantity: 1 }], catalog, settings).packages[0].source, 'polybag');
  const { packages } = suggestPackages([{ device: 'BeBat', quantity: 1 }], catalog, settings, 'boxes_only');
  assert.equal(packages.length, 1);
  assert.equal(packages[0].source, 'computed');
  assert.ok(gridCapacity(packages[0], DEFAULT_DEVICES[3]) >= 1);
});

test('mixed order estimate', () => {
  const { packages, warnings } = suggestPackages(
    [{ device: 'BeSol+', quantity: 2 }, { device: 'BeMini', quantity: 3 }], catalog, settings);
  assert.equal(warnings.length, 0);
  assert.ok(packages.length >= 1);
});

test('unknown devices produce a warning, not a guess', () => {
  const { packages, warnings } = suggestPackages([{ device: 'Mystery', quantity: 2 }], catalog, settings);
  assert.equal(packages.length, 0);
  assert.equal(warnings.length, 1);
});

test('new confirmed rules: 7 BeMini -> 10x6x4, 4 BeSol+ -> 10x8x5', () => {
  let { packages } = suggestPackages([{ device: 'BeMini', quantity: 7 }], catalog, settings, 'boxes_only');
  assert.equal(dims(packages[0]), '10x6x4');
  assert.equal(packages[0].source, 'rule');
  ({ packages } = suggestPackages([{ device: 'BeSol+', quantity: 4 }], catalog, settings));
  assert.equal(dims(packages[0]), '10x8x5');
});

test('up to three options, best preselected', () => {
  const { packages } = suggestPackages([{ device: 'BeSol+', quantity: 4 }], catalog, settings);
  assert.ok(packages[0].options.length >= 2 && packages[0].options.length <= 3);
  assert.equal(packages[0].selected_option, 0);
  assert.equal(dims(packages[0].options[0]), dims(packages[0]));
});

test('factory_only mode uses only cartons', () => {
  const { packages } = suggestPackages([{ device: 'BeTen', quantity: 10 }], catalog, settings, 'factory_only');
  assert.equal(packages.length, 1);
  assert.equal(dims(packages[0]), '18x12.5x7');
  assert.equal(packages[0].source, 'carton-partial');
});

test('boxes_only mode never uses cartons', () => {
  const { packages } = suggestPackages([{ device: 'BeTen', quantity: 40 }], catalog, settings, 'boxes_only');
  assert.ok(packages.length >= 1);
  assert.ok(packages.every((p) => !p.source.startsWith('carton')));
  assert.equal(packages.reduce((s, p) => s + p.contents[0].quantity, 0), 40);
});

test('large order splits into several packages with all units accounted for', () => {
  const { packages } = suggestPackages([{ device: 'BeSol+', quantity: 57 }], catalog, settings);
  assert.equal(packages.reduce((s, p) => s + p.contents[0].quantity, 0), 57);
  assert.ok(packages.filter((p) => p.source === 'carton').length === 2);
});

test('saved mixed correction wins and uses confirmed weight when exact', () => {
  const cat = { ...catalog, mixed_rules: [{ id: 1, contents: { 'BeSol+': 2, BeMini: 3 }, box_length: 10, box_width: 8, box_height: 6, note: 'saved', confirmed_weight: 2.9 }] };
  const { packages } = suggestPackages([{ device: 'BeSol+', quantity: 2 }, { device: 'BeMini', quantity: 3 }], cat, settings);
  assert.equal(dims(packages[0]), '10x8x6');
  assert.equal(packages[0].weight, 2.9);
  assert.equal(packages[0].weight_estimated, false);
});

test('poly bag first when the devices fit flat in 13x11x2', () => {
  let { packages } = suggestPackages([{ device: 'BeMini', quantity: 7 }], catalog, settings);
  assert.equal(dims(packages[0]), '13x11x2');
  assert.equal(packages[0].source, 'polybag');
  assert.equal(packages[0].weight_estimated, true);
  assert.ok(packages[0].options.some((o) => o.source === 'rule'), 'the confirmed box is still offered');
  // BeSol+ (2.5 in thick) never goes in a 2 in bag.
  ({ packages } = suggestPackages([{ device: 'BeSol+', quantity: 1 }], catalog, settings));
  assert.notEqual(packages[0].source, 'polybag');
  // Factory cartons only: no bags.
  ({ packages } = suggestPackages([{ device: 'BeMini', quantity: 3 }], catalog, settings, 'factory_only'));
  assert.ok(packages.every((p) => p.source !== 'polybag'));
});
