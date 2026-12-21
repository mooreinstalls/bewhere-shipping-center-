// Device list module: turns the device export from the BeWhere portal into the
// small file used to assign devices to a customer account.
// Mounted at /api (behind sign-in) by server.js.
import express from 'express';
import multer from 'multer';
import { isSheet, isOldXls, readSheetTabs } from './sheet.js';
import { makeXlsx } from './xlsxwrite.js';
import { db, getShipment, updateShipment } from './db.js';
import { requireAdmin } from './auth.js';
import { typeSummary } from '../public/prefixes.js';
import { serialPrefixes } from './prefixes.js';
import { logListChange, logDevices } from './devicelog.js';

// Device lists made on the Device list tab, kept with their Order # and customer
// so they can be found again (also by a device's ID, serial or SIM).
db.exec(`
CREATE TABLE IF NOT EXISTS device_lists (
  id INTEGER PRIMARY KEY,
  wo TEXT NOT NULL,
  customer TEXT NOT NULL DEFAULT '',
  columns TEXT NOT NULL,
  rows TEXT NOT NULL,
  file_name TEXT,
  created_at INTEGER NOT NULL, created_by TEXT,
  updated_at INTEGER NOT NULL, updated_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_device_lists_time ON device_lists(updated_at);
`);
// Ford is a reseller: the box says whether the customer is one of Ford's.
try { db.exec('ALTER TABLE device_lists ADD COLUMN ford INTEGER NOT NULL DEFAULT 0'); } catch (e) { if (!/duplicate column/i.test(e.message)) throw e; }

export const deviceListRouter = express.Router();
const bad = (msg) => Object.assign(new Error(msg), { status: 400 });
const wrap = (fn) => (req, res, next) => { try { fn(req, res); } catch (e) { next(e); } };

// Upload the device export from the BeWhere portal; get back only the columns
// the device-assignment template needs: ID, Serial Number, SIM, and External
// Serial Number (that one only when at least one device has a value).
const DEVICE_COLS = [
  { name: 'ID', re: /^\s*(device\s*)?id\s*$/i, always: true },
  { name: 'Serial Number', re: /^\s*serial\s*(number|no\.?|#)?\s*$/i, always: true },
  { name: 'SIM', re: /^\s*(sim|iccid|sim\s*(number|iccid|#))\s*$/i, always: true },
  { name: 'External Serial Number', re: /^\s*external\s*serial\s*(number|no\.?|#)?\s*$/i, always: false },
];
const sheetUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024, files: 1 },
  fileFilter: (_req, f, cb) => cb(null, isSheet(f) || isOldXls(f)) });

export function buildDeviceList(file) {
  if (!file) throw bad('Add the device export from the BeWhere portal (.xlsx or .csv).');
  if (isOldXls(file)) throw bad('That is the old Excel format (.xls). Open it, use File → Save As → Excel Workbook (.xlsx), and add that file.');
  const tabs = readSheetTabs(file);
  for (const tab of tabs) {
    const h = tab.rows.findIndex((r) => DEVICE_COLS.slice(0, 2).every((c) => r.some((x) => c.re.test(x))));
    if (h < 0) continue;
    const idx = DEVICE_COLS.map((c) => tab.rows[h].findIndex((x) => c.re.test(x)));
    const data = tab.rows.slice(h + 1)
      .map((r) => idx.map((i) => (i >= 0 ? String(r[i] ?? '').trim() : '')))
      .filter((r) => r[0] || r[1]);
    const keep = DEVICE_COLS.map((c, i) => c.always || data.some((r) => r[i]));
    const columns = DEVICE_COLS.filter((_, i) => keep[i]).map((c) => c.name);
    const rows = data.map((r) => r.filter((_, i) => keep[i]));
    const warnings = [];
    DEVICE_COLS.forEach((c, i) => { if (c.always && idx[i] < 0) warnings.push(`No "${c.name}" column found in the export; that column is left empty.`); });
    const missing = data.filter((r) => !r[0] || !r[1] || (idx[2] >= 0 && !r[2])).length;
    if (missing) warnings.push(`${missing} device(s) are missing an ID, Serial Number or SIM.`);
    const seen = new Set(); const dups = new Set();
    for (const r of data) { if (r[0] && seen.has(r[0])) dups.add(r[0]); seen.add(r[0]); }
    if (dups.size) warnings.push(`Listed more than once: ${[...dups].slice(0, 10).join(', ')}`);
    return { columns, rows, warnings, sheet: tab.name };
  }
  throw bad('Could not find the "ID" and "Serial Number" columns. Use the device export from the BeWhere portal.');
}
const cleanWo = (v) => String(v || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 60);
const ALLOWED = DEVICE_COLS.map((c) => c.name);

/** A device list sent by the browser (or saved in a draft), checked and trimmed. null if empty. */
export function cleanDeviceList(v) {
  if (!v || typeof v !== 'object' || !Array.isArray(v.columns) || !Array.isArray(v.rows)) return null;
  const columns = v.columns.map(String).filter((c) => ALLOWED.includes(c)).slice(0, ALLOWED.length);
  if (!columns.includes('ID') || columns.length !== v.columns.length) return null;
  const rows = v.rows.slice(0, 2000).filter(Array.isArray)
    .map((r) => columns.map((_, i) => String(r[i] ?? '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 64)))
    .filter((r) => r.some(Boolean));
  if (!rows.length) return null;
  const out = { wo: cleanWo(v.wo), columns, rows, file_name: String(v.file_name || '').slice(0, 120) };
  // Customer name and Ford box (Device list tab only): kept with the saved list, never in the file.
  if (cleanWo(v.customer)) out.customer = cleanWo(v.customer);
  if (v.ford) out.ford = true;
  return out;
}

function sendXlsx(res, list, wo) {
  const buf = makeXlsx([list.columns, ...list.rows], {
    sheetName: 'ag-grid', widths: list.columns.map((c) => (c === 'Serial Number' || c === 'SIM' ? 24 : c === 'ID' ? 20 : 26)),
  });
  const name = `${wo} - Devices.xlsx`;
  res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.set('Content-Disposition', `attachment; filename="${name.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`);
  res.set('Cache-Control', 'no-store');
  res.send(buf);
}

// Preview an upload (JSON), or download it straight away (?format=xlsx).
deviceListRouter.post('/device-list', sheetUpload.single('file'), wrap((req, res) => {
  const list = buildDeviceList(req.file);
  const wo = cleanWo(req.body?.wo);
  if (req.query.format !== 'xlsx') return res.json({ ...list, wo, file_name: req.file.originalname });
  if (!wo) throw bad('Enter the Order # first.');
  sendXlsx(res, list, wo);
}));

// Download a list the browser already has (e.g. restored from a draft).
deviceListRouter.post('/device-list/xlsx', wrap((req, res) => {
  const list = cleanDeviceList(req.body?.device_list);
  if (!list) throw bad('No devices to download.');
  if (!list.wo) throw bad('Enter the Order # first.');
  sendXlsx(res, list, list.wo);
}));

// ---------- saved device lists ----------
const savedRow = (r, full) => {
  const out = { id: r.id, wo: r.wo, customer: r.customer, ford: !!r.ford, file_name: r.file_name, created_at: r.created_at, created_by: r.created_by, updated_at: r.updated_at, updated_by: r.updated_by };
  const rows = JSON.parse(r.rows || '[]');
  out.count = rows.length;
  const sIdx = JSON.parse(r.columns || '[]').indexOf('Serial Number');
  if (sIdx >= 0) out.types = typeSummary(rows.map((x) => x[sIdx]), serialPrefixes());
  if (full) Object.assign(out, { columns: JSON.parse(r.columns || '[]'), rows });
  return out;
};
const getSaved = (id) => db.prepare('SELECT * FROM device_lists WHERE id=?').get(id);

// Save (or update, with id) a list: { id?, device_list: { wo, customer, columns, rows, file_name } }.
deviceListRouter.post('/device-lists', wrap((req, res) => {
  const list = cleanDeviceList(req.body?.device_list);
  if (!list) throw bad('No devices to save.');
  if (!list.wo) throw bad('Enter the Order # first.');
  const now = Date.now(); const who = req.user?.username || '';
  const vals = [list.wo, list.customer || '', list.ford ? 1 : 0, JSON.stringify(list.columns), JSON.stringify(list.rows), list.file_name || ''];
  const id = Number(req.body?.id) || 0;
  const old = id ? getSaved(id) : null;
  if (old) {
    logListChange({ user: who, source: 'list', refId: id, wo: list.wo, customer: list.customer,
      before: { columns: JSON.parse(old.columns || '[]'), rows: JSON.parse(old.rows || '[]') }, after: list });
    db.prepare('UPDATE device_lists SET wo=?, customer=?, ford=?, columns=?, rows=?, file_name=?, updated_at=?, updated_by=? WHERE id=?').run(...vals, now, who, id);
    return res.json(savedRow(getSaved(id)));
  }
  const r = db.prepare('INSERT INTO device_lists (wo, customer, ford, columns, rows, file_name, created_at, created_by, updated_at, updated_by) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run(...vals, now, who, now, who);
  logListChange({ user: who, source: 'list', refId: Number(r.lastInsertRowid), wo: list.wo, customer: list.customer, before: null, after: list });
  res.json(savedRow(getSaved(Number(r.lastInsertRowid))));
}));

// Newest first; ?q= matches the Order #, customer, or any device ID / serial / SIM in the list.
deviceListRouter.get('/device-lists', wrap((req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 80);
  // ?ford=1 only Ford customers, ?ford=0 only the others.
  const ford = req.query.ford === '1' ? ' AND ford=1' : req.query.ford === '0' ? ' AND ford=0' : '';
  const rows = q
    ? db.prepare(`SELECT * FROM device_lists WHERE (wo LIKE ? OR customer LIKE ? OR rows LIKE ?)${ford} ORDER BY updated_at DESC LIMIT 200`).all(`%${q}%`, `%${q}%`, `%${q}%`)
    : db.prepare(`SELECT * FROM device_lists WHERE 1=1${ford} ORDER BY updated_at DESC LIMIT 200`).all();
  res.json(rows.map((r) => {
    const out = savedRow(r);
    // Which device matched, so a scanned serial shows where it went.
    if (q) {
      const hit = JSON.parse(r.rows || '[]').find((row) => row.some((v) => String(v).toLowerCase().includes(q.toLowerCase())));
      if (hit) out.match = hit.filter(Boolean).join(' · ');
    }
    return out;
  }));
}));

deviceListRouter.get('/device-lists/:id', wrap((req, res) => {
  const r = getSaved(Number(req.params.id));
  if (!r) throw Object.assign(new Error('Not found'), { status: 404 });
  res.json(savedRow(r, true));
}));

deviceListRouter.get('/device-lists/:id/devices.xlsx', wrap((req, res) => {
  const r = getSaved(Number(req.params.id));
  if (!r) throw Object.assign(new Error('Not found'), { status: 404 });
  const l = savedRow(r, true);
  sendXlsx(res, l, l.wo);
}));

deviceListRouter.delete('/device-lists/:id', requireAdmin, wrap((req, res) => {
  const old = getSaved(Number(req.params.id));
  // Everything that was in it stays in the device log.
  if (old) logDevices({ user: req.user?.username, source: 'list', refId: old.id, wo: old.wo, customer: old.customer, action: 'deleted', columns: JSON.parse(old.columns || '[]'), rows: JSON.parse(old.rows || '[]') });
  db.prepare('DELETE FROM device_lists WHERE id=?').run(Number(req.params.id));
  res.json({ ok: true });
}));

export const labelCustomer = (s) => s?.recipient?.company || s?.recipient?.name || '';

// The device list attached to a shipment.
deviceListRouter.get('/shipments/:id/devices.xlsx', wrap((req, res) => {
  const s = getShipment(Number(req.params.id));
  const list = s?.device_list;
  if (!list?.rows?.length) throw Object.assign(new Error('This shipment has no device list.'), { status: 404 });
  sendXlsx(res, list, cleanWo(s.order_number) || list.wo || `Shipment ${s.id}`);
}));

// Attach, replace or remove (device_list: null) the list on a shipment, also after the label is bought.
deviceListRouter.put('/shipments/:id/device-list', wrap((req, res) => {
  const s = getShipment(Number(req.params.id));
  if (!s) throw Object.assign(new Error('Not found'), { status: 404 });
  const list = req.body?.device_list == null ? null : cleanDeviceList(req.body.device_list);
  if (req.body?.device_list != null && !list) throw bad('That device list is empty or not valid.');
  // Labels already bought: every change is logged (quotes log when the label is bought).
  if (['purchased', 'voided'].includes(s.status)) logListChange({ user: req.user?.username, source: 'label', refId: s.id, wo: list?.wo || s.order_number, customer: labelCustomer(s), before: s.device_list, after: list });
  res.json(updateShipment(s.id, { device_list: list }));
}));
