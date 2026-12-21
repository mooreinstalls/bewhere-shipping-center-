import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'devlog-'));
const { diffDevices, logListChange } = await import('../src/devicelog.js');
const { db } = await import('../src/db.js');

const cols = ['ID', 'Serial Number', 'SIM'];
test('diffDevices finds added and removed devices by ID', () => {
  const d = diffDevices({ columns: cols, rows: [['a1', 'S1', ''], ['A2', 'S2', '']] }, { columns: cols, rows: [['A1', 'S1', 'x'], ['A3', 'S3', '']] });
  assert.deepEqual(d.added.map((r) => r[0]), ['A3']);
  assert.deepEqual(d.removed.map((r) => r[0]), ['A2']);
});
test('log entries are written and locked', () => {
  logListChange({ user: 'u', source: 'list', refId: 1, wo: 'W1', before: null, after: { columns: cols, rows: [['A1', 'S1', '']] } });
  logListChange({ user: 'u', source: 'list', refId: 1, wo: 'W1', before: { columns: cols, rows: [['A1', 'S1', '']] }, after: { columns: cols, rows: [['A2', 'S2', '']] } });
  const rows = db.prepare('SELECT action FROM device_log ORDER BY id').all().map((r) => r.action);
  assert.deepEqual(rows, ['created', 'added', 'removed']);
  assert.throws(() => db.prepare('DELETE FROM device_log').run(), /cannot be deleted/);
  assert.throws(() => db.prepare("UPDATE device_log SET user='x'").run(), /cannot be changed/);
});
