import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeRows } from '../public/devicelist.js';

const base = { wo: 'WO-1', columns: ['ID', 'Serial Number', 'SIM'], rows: [['D1', 'BSPAC1', '891'], ['D2', 'BSPAC2', '892']] };

test('adds new devices, skips ones already in the list', () => {
  const r = mergeRows(base, ['ID', 'Serial Number', 'SIM'], [['D2', 'BSPAC2', '892'], ['d3', 'BTWAC3', '893']]);
  assert.equal(r.added, 1);
  assert.deepEqual(r.dup, ['D2']);
  assert.deepEqual(r.list.rows.map((x) => x[0]), ['D1', 'D2', 'd3']);
  assert.equal(base.rows.length, 2); // the original list is not changed
});

test('an export with External Serial Number adds that column', () => {
  const r = mergeRows(base, ['ID', 'Serial Number', 'SIM', 'External Serial Number'], [['D4', 'BSPAC4', '894', 'EXT4']]);
  assert.deepEqual(r.list.columns, ['ID', 'Serial Number', 'SIM', 'External Serial Number']);
  assert.deepEqual(r.list.rows[0], ['D1', 'BSPAC1', '891', '']);
  assert.deepEqual(r.list.rows[2], ['D4', 'BSPAC4', '894', 'EXT4']);
});

test('a row with no ID and no serial is ignored', () => {
  assert.equal(mergeRows(base, ['ID', 'Serial Number', 'SIM'], [['', '', '999']]).added, 0);
});
