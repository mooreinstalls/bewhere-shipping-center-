// Device change log: every device added to or taken off a device list (no-label
// lists and the lists saved with labels), labels bought / voided / deleted with
// their devices, and deleted lists with everything that was in them.
// Entries are only ever added: there is no route that changes or deletes them.
import express from 'express';
import { db } from './db.js';

db.exec(`
CREATE TABLE IF NOT EXISTS device_log (
  id INTEGER PRIMARY KEY,
  at INTEGER NOT NULL,
  user TEXT,
  source TEXT NOT NULL,          -- list (no label) | label (shipment)
  ref_id INTEGER,                -- device_lists.id or shipments.id
  wo TEXT, customer TEXT,
  action TEXT NOT NULL,          -- created | added | removed | deleted | label_bought | label_voided | label_deleted
  columns TEXT, devices TEXT     -- the devices this entry is about (rows)
);
CREATE INDEX IF NOT EXISTS idx_device_log_ref ON device_log(source, ref_id, at);
CREATE INDEX IF NOT EXISTS idx_device_log_at ON device_log(at);
`);
// Locked: the database itself refuses to change or delete a log entry.
db.exec(`
CREATE TRIGGER IF NOT EXISTS device_log_no_update BEFORE UPDATE ON device_log BEGIN SELECT RAISE(ABORT, 'The device log cannot be changed'); END;
CREATE TRIGGER IF NOT EXISTS device_log_no_delete BEFORE DELETE ON device_log BEGIN SELECT RAISE(ABORT, 'The device log cannot be deleted'); END;
`);

/** A device's identity in a list: its ID, else its serial, else the whole row. */
export function deviceKey(columns, row) {
  const i = columns.indexOf('ID'); const s = columns.indexOf('Serial Number');
  const k = (i >= 0 && row[i]) || (s >= 0 && row[s]) || row.join('|');
  return String(k).trim().toUpperCase();
}

/** What changed between two lists ({columns, rows} or null): { added: rows, removed: rows }. */
export function diffDevices(before, after) {
  const keys = (l) => new Map((l?.rows || []).map((r) => [deviceKey(l.columns, r), r]));
  const a = keys(before); const b = keys(after);
  return {
    added: [...b].filter(([k]) => !a.has(k)).map(([, r]) => r),
    removed: [...a].filter(([k]) => !b.has(k)).map(([, r]) => r),
  };
}

const ins = db.prepare('INSERT INTO device_log (at, user, source, ref_id, wo, customer, action, columns, devices) VALUES (?,?,?,?,?,?,?,?,?)');
export function logDevices({ user, source, refId, wo, customer, action, columns, rows }) {
  if (!rows?.length && !['created', 'deleted', 'label_deleted'].includes(action)) return;
  ins.run(Date.now(), user || '', source, refId ?? null, wo || '', customer || '', action, JSON.stringify(columns || []), JSON.stringify(rows || []));
}

/** Log a list's change from `before` to `after` (either may be null). */
export function logListChange({ user, source, refId, wo, customer, before, after }) {
  const base = { user, source, refId, wo, customer };
  if (!before?.rows?.length && after?.rows?.length && source === 'list') {
    logDevices({ ...base, action: 'created', columns: after.columns, rows: after.rows });
    return;
  }
  const { added, removed } = diffDevices(before, after);
  if (added.length) logDevices({ ...base, action: 'added', columns: after.columns, rows: added });
  if (removed.length) logDevices({ ...base, action: 'removed', columns: before.columns, rows: removed });
}

const row = (r) => ({ ...r, columns: JSON.parse(r.columns || '[]'), devices: JSON.parse(r.devices || '[]') });

export const deviceLogRouter = express.Router();
// ?source=list|label&ref=ID: one list's log. ?q=: Order #, customer, user or any device ID / serial / SIM.
deviceLogRouter.get('/device-log', (req, res) => {
  const where = []; const args = [];
  if (['list', 'label'].includes(req.query.source)) { where.push('source=?'); args.push(req.query.source); }
  if (req.query.ref) { where.push('ref_id=?'); args.push(Number(req.query.ref)); }
  const q = String(req.query.q || '').trim().slice(0, 80);
  if (q) { where.push('(wo LIKE ? OR customer LIKE ? OR user LIKE ? OR devices LIKE ?)'); args.push(...Array(4).fill(`%${q}%`)); }
  const rows = db.prepare(`SELECT * FROM device_log${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY at DESC, id DESC LIMIT 500`).all(...args);
  res.json(rows.map(row));
});
