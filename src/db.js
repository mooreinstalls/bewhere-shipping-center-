import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { deliveryState } from '../public/dates.js';
import {
  DEFAULT_ADDRESSES, DEFAULT_DEVICES, DEFAULT_CARTONS, DEFAULT_BOXES,
  DEFAULT_RULES, DEFAULT_SETTINGS,
  BEWIRED,
} from './seed.js';

const DATA_DIR = process.env.DATA_DIR || path.resolve('data');
fs.mkdirSync(DATA_DIR, { recursive: true });

export const db = new DatabaseSync(process.env.DB_PATH || path.join(DATA_DIR, 'shipping.db'));
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

db.exec(`
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'shipper', -- admin | shipper
  active INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
  user_id INTEGER, username TEXT NOT NULL DEFAULT '', role TEXT NOT NULL DEFAULT 'shipper'
);
CREATE TABLE IF NOT EXISTS devices (
  code TEXT PRIMARY KEY, length REAL, width REAL, height REAL, weight REAL,
  aliases TEXT NOT NULL DEFAULT '[]', battery_info TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS cartons (
  id INTEGER PRIMARY KEY, device TEXT NOT NULL, quantity INTEGER NOT NULL,
  length REAL, width REAL, height REAL, weight REAL
);
CREATE TABLE IF NOT EXISTS boxes (
  id INTEGER PRIMARY KEY, length REAL NOT NULL, width REAL NOT NULL, height REAL NOT NULL,
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS packing_rules (
  id INTEGER PRIMARY KEY, device TEXT NOT NULL, max_quantity INTEGER NOT NULL,
  box_length REAL NOT NULL, box_width REAL NOT NULL, box_height REAL NOT NULL,
  note TEXT NOT NULL DEFAULT '', confirmed_weight REAL
);
-- Confirmed box for a specific mix of devices (saved from the calculator).
CREATE TABLE IF NOT EXISTS mixed_rules (
  id INTEGER PRIMARY KEY, contents TEXT NOT NULL, -- {"BeSol+":2,"BeMini":3}
  box_length REAL NOT NULL, box_width REAL NOT NULL, box_height REAL NOT NULL,
  note TEXT NOT NULL DEFAULT '', confirmed_weight REAL
);
CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY, created_at INTEGER NOT NULL, order_number TEXT,
  raw_text TEXT, extraction TEXT, recipient TEXT, items TEXT
);
-- A quote is a shipment that was rated but not purchased; buying it turns
-- status into 'purchased'. One table keeps history in one place.
CREATE TABLE IF NOT EXISTS shipments (
  id INTEGER PRIMARY KEY,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  status TEXT NOT NULL,             -- quote | purchased | voided | error
  kind TEXT NOT NULL DEFAULT 'outbound', -- outbound | return
  order_number TEXT, reference TEXT,
  recipient TEXT NOT NULL, sender TEXT NOT NULL, return_address TEXT,
  parcels TEXT NOT NULL, items TEXT,
  shippo_shipment_id TEXT, rates TEXT, rated_at INTEGER,
  selected_rate TEXT,
  shippo_transaction_id TEXT, carrier TEXT, service TEXT, amount TEXT, currency TEXT,
  tracking_number TEXT, tracking_url TEXT, label_url TEXT, label_file_type TEXT,
  tracking_status TEXT, tracking_updated_at INTEGER,
  test_mode INTEGER NOT NULL DEFAULT 1,
  related_shipment_id INTEGER, notes TEXT,
  verification TEXT, created_by TEXT
);
-- Unfinished New shipment / Return label screens, saved automatically so
-- work survives sign-out, a closed tab or a different computer.
CREATE TABLE IF NOT EXISTS drafts (
  id INTEGER PRIMARY KEY,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  created_by TEXT, updated_by TEXT,
  title TEXT, data TEXT NOT NULL
);
-- Address book: customers saved by hand or automatically when a label is bought.
CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, last_used_at INTEGER,
  created_by TEXT,
  name TEXT, company TEXT, street1 TEXT, street2 TEXT, city TEXT, state TEXT, zip TEXT,
  country TEXT, phone TEXT, email TEXT, notes TEXT
);
CREATE INDEX IF NOT EXISTS idx_ship_status ON shipments(status, created_at);
CREATE INDEX IF NOT EXISTS idx_ship_tracking ON shipments(tracking_number);
`);

// Columns added after the first release (safe to run every start).
for (const sql of [
  'ALTER TABLE shipments ADD COLUMN tracking_eta INTEGER',
  'ALTER TABLE shipments ADD COLUMN delivered_at INTEGER',
  // Device list (portal export → ID / Serial / SIM) attached to the order.
  'ALTER TABLE shipments ADD COLUMN device_list TEXT',
  // Staff PIN sign-in: PIN = last 4 digits of the cell phone.
  'ALTER TABLE users ADD COLUMN phone TEXT',
  'ALTER TABLE users ADD COLUMN pin_hash TEXT',
  'ALTER TABLE users ADD COLUMN pin_failures INTEGER NOT NULL DEFAULT 0',
  'ALTER TABLE users ADD COLUMN pin_locked_until INTEGER',
  // When the label was bought (Home totals count by this, not by when the quote was made).
  'ALTER TABLE shipments ADD COLUMN purchased_at INTEGER',
  // Day the package will be handed to the carrier (YYYY-MM-DD); empty = today.
  'ALTER TABLE shipments ADD COLUMN ship_date TEXT',
  // Carrier's first scan (pickup); the delivery due date counts from here.
  'ALTER TABLE shipments ADD COLUMN shipped_at INTEGER',
  // "Clear delay" pressed: stop showing this label as delayed.
  'ALTER TABLE shipments ADD COLUMN delay_cleared_at INTEGER',
  // Service fee (per package × packages) added on top of the postage, fixed at purchase.
  'ALTER TABLE shipments ADD COLUMN service_fee REAL',
  // Customs declaration for shipments that cross a border (src/customs.js).
  'ALTER TABLE shipments ADD COLUMN customs TEXT',
  // Customs defaults per device, used to fill in the declaration.
  'ALTER TABLE devices ADD COLUMN customs_description TEXT',
  'ALTER TABLE devices ADD COLUMN hs_code TEXT',
  'ALTER TABLE devices ADD COLUMN origin_country TEXT',
  'ALTER TABLE devices ADD COLUMN customs_value REAL',
]) {
  try { db.exec(sql); } catch (e) { if (!/duplicate column/i.test(e.message)) throw e; }
}
// Labels bought before purchased_at existed: the purchase time is the moment the
// box checks were confirmed (verification.at), stored at purchase.
db.exec(`UPDATE shipments SET purchased_at = COALESCE(json_extract(verification, '$.at'), rated_at, created_at)
  WHERE purchased_at IS NULL AND status IN ('purchased', 'voided')`);

export function getSetting(key) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? JSON.parse(row.value) : undefined;
}
export function setSetting(key, value) {
  db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
    .run(key, JSON.stringify(value));
}

function seed() {
  if (getSetting('seeded')) return;
  db.exec('BEGIN');
  try {
    for (const [k, v] of Object.entries(DEFAULT_ADDRESSES)) setSetting(`address.${k}`, v);
    for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) setSetting(k, v);
    const dev = db.prepare('INSERT INTO devices(code,length,width,height,weight,aliases) VALUES(?,?,?,?,?,?)');
    for (const d of DEFAULT_DEVICES) dev.run(d.code, d.length, d.width, d.height, d.weight, JSON.stringify(d.aliases));
    const car = db.prepare('INSERT INTO cartons(device,quantity,length,width,height,weight) VALUES(?,?,?,?,?,?)');
    for (const c of DEFAULT_CARTONS) car.run(c.device, c.quantity, c.length, c.width, c.height, c.weight);
    const box = db.prepare('INSERT INTO boxes(length,width,height) VALUES(?,?,?)');
    for (const b of DEFAULT_BOXES) box.run(b.length, b.width, b.height);
    const rule = db.prepare('INSERT INTO packing_rules(device,max_quantity,box_length,box_width,box_height,note) VALUES(?,?,?,?,?,?)');
    for (const r of DEFAULT_RULES) rule.run(r.device, r.max_quantity, ...r.box, r.note);
    setSetting('seeded', true);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
seed();
// Devices added after a database was first set up: once each, only when no
// device already has that name or alias (anything edited in Settings stays).
for (const d of [BEWIRED]) {
  const key = `added_device.${d.code}`;
  if (getSetting(key)) continue;
  const norm = (s) => String(s).toLowerCase().replace(/[^a-z0-9+]/g, '');
  const taken = db.prepare('SELECT code, aliases FROM devices').all()
    .some((r) => norm(r.code) === norm(d.code) || JSON.parse(r.aliases || '[]').some((a) => norm(a) === norm(d.code)));
  if (!taken) db.prepare('INSERT INTO devices(code,length,width,height,weight,aliases) VALUES(?,?,?,?,?,?)').run(d.code, d.length, d.width, d.height, d.weight, JSON.stringify(d.aliases));
  setSetting(key, true);
}

// ---------- catalog helpers ----------
export function listDevices() {
  return db.prepare('SELECT * FROM devices ORDER BY code').all()
    .map((d) => ({ ...d, aliases: JSON.parse(d.aliases) }));
}
export function listCartons() { return db.prepare('SELECT * FROM cartons ORDER BY device').all(); }
export function listBoxes(activeOnly = true) {
  return db.prepare(`SELECT * FROM boxes ${activeOnly ? 'WHERE active=1' : ''} ORDER BY length*width*height`).all();
}
export function listRules() { return db.prepare('SELECT * FROM packing_rules ORDER BY device, max_quantity').all(); }
export function listMixedRules() {
  return db.prepare('SELECT * FROM mixed_rules ORDER BY id').all().map((r) => ({ ...r, contents: JSON.parse(r.contents) }));
}

export function catalog() {
  return { devices: listDevices(), cartons: listCartons(), boxes: listBoxes(), rules: listRules(), mixed_rules: listMixedRules() };
}

// ---------- shipments ----------
const JSON_COLS = ['recipient', 'sender', 'return_address', 'parcels', 'items', 'rates', 'selected_rate', 'verification', 'device_list', 'customs'];

export function rowToShipment(row) {
  if (!row) return null;
  const out = { ...row };
  for (const c of JSON_COLS) if (out[c] != null) out[c] = JSON.parse(out[c]);
  out.test_mode = !!out.test_mode;
  out.delivery = deliveryState(out);
  return out;
}

export function insertShipment(s) {
  const now = Date.now();
  const cols = ['created_at', 'updated_at', ...Object.keys(s)];
  const vals = [now, now, ...Object.values(s).map((v) => (v !== null && typeof v === 'object' ? JSON.stringify(v) : v))];
  const r = db.prepare(`INSERT INTO shipments(${cols.join(',')}) VALUES(${cols.map(() => '?').join(',')})`).run(...vals);
  return getShipment(Number(r.lastInsertRowid));
}

export function updateShipment(id, patch) {
  const keys = Object.keys(patch);
  if (!keys.length) return getShipment(id);
  const vals = Object.values(patch).map((v) => (v !== null && typeof v === 'object' ? JSON.stringify(v) : v));
  db.prepare(`UPDATE shipments SET ${keys.map((k) => `${k}=?`).join(',')}, updated_at=? WHERE id=?`)
    .run(...vals, Date.now(), id);
  return getShipment(id);
}

export function getShipment(id) {
  return rowToShipment(db.prepare('SELECT * FROM shipments WHERE id=?').get(id));
}

/** Home screen totals, counted over every label (not just the latest 100 records). */
export function homeStats({ startToday, startWeek, startMonth }) {
  const one = (sql, ...a) => db.prepare(sql).get(...a);
  return {
    labels_today: one("SELECT COUNT(*) n FROM shipments WHERE status='purchased' AND purchased_at >= ?", startToday).n,
    labels_week: one("SELECT COUNT(*) n FROM shipments WHERE status='purchased' AND purchased_at >= ?", startWeek).n,
    fees_month: one("SELECT COALESCE(SUM(service_fee), 0) t FROM shipments WHERE status='purchased' AND test_mode=0 AND purchased_at >= ?", startMonth).t,
    postage_month: one("SELECT COALESCE(SUM(CAST(amount AS REAL)), 0) t FROM shipments WHERE status='purchased' AND test_mode=0 AND purchased_at >= ?", startMonth).t,
    open_quotes: one("SELECT COUNT(*) n FROM shipments WHERE status='quote'").n,
    // Labels that may still be moving (for In transit / Delayed): bought in the last 60 days, not delivered.
    active: db.prepare(`SELECT * FROM shipments WHERE status='purchased' AND purchased_at >= ?
      AND COALESCE(tracking_status,'') NOT IN ('DELIVERED') ORDER BY purchased_at DESC`).all(Date.now() - 60 * 86400_000).map(rowToShipment),
    recent: db.prepare(`SELECT * FROM shipments WHERE status IN ('purchased','voided')
      ORDER BY COALESCE(purchased_at, created_at) DESC LIMIT 6`).all().map(rowToShipment),
  };
}

export function searchShipments({ status, q, limit = 100 } = {}) {
  const where = [];
  const args = [];
  if (status) { where.push('status = ?'); args.push(status); }
  if (q) {
    // device_list: a serial / ID / SIM scanned into the search finds the label it went out with.
    where.push('(tracking_number LIKE ? OR order_number LIKE ? OR reference LIKE ? OR recipient LIKE ? OR device_list LIKE ?)');
    const like = `%${q}%`;
    args.push(like, like, like, like, like);
  }
  const sql = `SELECT * FROM shipments ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY created_at DESC LIMIT ?`;
  return db.prepare(sql).all(...args, Math.min(Number(limit) || 100, 500)).map(rowToShipment);
}
