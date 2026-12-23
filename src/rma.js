// RMA module: track devices customers send back (return merchandise
// authorizations) from request to close. Mounted at /api (behind sign-in) by
// server.js. Return labels and replacement shipments are linked to an RMA by
// using the RMA # as the shipment's Order #, so their tracking shows here
// without a separate link table.
import express from 'express';
import multer from 'multer';
import { db, rowToShipment } from './db.js';
import { requireAdmin } from './auth.js';
import { rmaIssueLabel, rmaBatchLabel } from './rmalabel.js';
import { makeXlsx } from './xlsxwrite.js';

db.exec(`
CREATE TABLE IF NOT EXISTS rmas (
  id INTEGER PRIMARY KEY,
  rma_number TEXT NOT NULL UNIQUE COLLATE NOCASE,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  created_by TEXT, updated_by TEXT,
  opened_on TEXT NOT NULL,          -- YYYY-MM-DD
  closed_on TEXT,                   -- YYYY-MM-DD, set when the RMA reaches "closed"
  stage TEXT NOT NULL DEFAULT 'received',
  stage_at TEXT NOT NULL DEFAULT '{}', -- {stage: ms} first time each step was reached
  customer TEXT NOT NULL DEFAULT '{}', -- address fields, same shape as a shipment recipient
  order_number TEXT,                -- the customer's original order, if known
  items TEXT NOT NULL DEFAULT '[]', -- one per device: [{serial, device, result, finding}]
  reason TEXT,                      -- what the customer reported
  resolution TEXT,                  -- outcome agreed with BeWhere support
  inbound_tracking TEXT,            -- typed by hand when the customer used their own label
  ivan_notes TEXT,                 -- only when Ivan was brought in
  notes TEXT,
  log TEXT NOT NULL DEFAULT '[]'    -- [{t, by, m}]
);
CREATE INDEX IF NOT EXISTS idx_rma_stage ON rmas(stage, opened_on);
`);
for (const sql of [
  // urgent | normal | later ("can wait": collect and ship with the next batch)
  "ALTER TABLE rmas ADD COLUMN priority TEXT NOT NULL DEFAULT 'normal'",
  // Several RMAs shipped together in one box share a batch number (BATCH-2026-0001),
  // used as the shipment's Order #, which links the label back to each of them.
  'ALTER TABLE rmas ADD COLUMN batch TEXT',
  // What BeWhere asked for (their email, pasted), e.g. "is it repairable or damaged?"
  'ALTER TABLE rmas ADD COLUMN request TEXT',
  // Tags beside the steps: device not here yet, and Ivan helping.
  'ALTER TABLE rmas ADD COLUMN awaiting INTEGER NOT NULL DEFAULT 0',
  'ALTER TABLE rmas ADD COLUMN ivan INTEGER NOT NULL DEFAULT 0',
]) {
  try { db.exec(sql); } catch (e) { if (!/duplicate column/i.test(e.message)) throw e; }
}
// Dec 2026: steps cut to Received → Inspected → Sent to BeWhere → Closed.
// Older RMAs move over once: Expected becomes the "Not arrived yet" tag,
// Inspecting is still Received (not done), With Ivan becomes the Ivan tag.
for (const r of db.prepare("SELECT id, stage, stage_at FROM rmas WHERE stage IN ('expected','inspecting','ivan')").all()) {
  const at = JSON.parse(r.stage_at || '{}');
  let stage = r.stage; let awaiting = 0; let ivan = 0;
  if (stage === 'expected') { stage = 'received'; awaiting = 1; delete at.received; }
  else if (stage === 'inspecting') stage = 'received';
  else if (stage === 'ivan') { stage = at.reported ? 'reported' : 'inspected'; ivan = 1; if (!at.inspected) at.inspected = at.ivan || Date.now(); }
  delete at.expected; delete at.inspecting; delete at.ivan;
  db.prepare('UPDATE rmas SET stage=?, stage_at=?, awaiting=MAX(awaiting,?), ivan=MAX(ivan,?) WHERE id=?').run(stage, JSON.stringify(at), awaiting, ivan, r.id);
}

// Workflow: device comes back from a BeWhere customer → inspected → result sent
// to BeWhere support → (Ivan brought in only when more help is needed) → closed.
export const STAGES = ['received', 'inspected', 'reported', 'closed'];
export const STAGE_NAMES = {
  received: 'Received', inspected: 'Inspected', reported: 'Sent to BeWhere', closed: 'Closed',
};
export const RESULTS = ['', 'Repairable - can go back to client', 'Damaged - not repairable', 'No fault found', 'Faulty', 'Physical damage', 'Battery issue', 'Needs more help'];
export const PRIORITIES = ['urgent', 'normal', 'later'];
const ADDRESS_FIELDS = ['name', 'company', 'street1', 'street2', 'city', 'state', 'zip', 'country', 'phone', 'email'];
const JSON_COLS = ['customer', 'items', 'log', 'stage_at'];

export const rmaRouter = express.Router();
const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });
const wrap = (fn) => (req, res) => Promise.resolve().then(() => fn(req, res)).catch((e) => {
  const status = e.status && e.status >= 400 && e.status < 600 ? e.status : 500;
  if (status >= 500) console.error(e);
  res.status(status).json({ error: e.message || 'Server error' });
});

const str = (v, max = 500) => String(v ?? '').trim().slice(0, max);
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

function rowToRma(row) {
  if (!row) return null;
  const out = { ...row };
  for (const c of JSON_COLS) out[c] = JSON.parse(out[c] || (['customer', 'stage_at'].includes(c) ? '{}' : '[]'));
  return out;
}

export function cleanRma(b) {
  const customer = {};
  for (const f of ADDRESS_FIELDS) customer[f] = str(b.customer?.[f], 200);
  const seen = new Set();
  const items = (Array.isArray(b.items) ? b.items : []).slice(0, 500)
    .map((i) => ({ serial: str(i.serial, 80), device: str(i.device, 80), result: RESULTS.includes(i.result) ? i.result : '', finding: str(i.finding, 1000) }))
    .filter((i) => i.serial || i.device || i.finding);
  for (const i of items) {
    if (!i.serial) continue;
    const k = i.serial.toUpperCase();
    if (seen.has(k)) throw bad(`Serial ${i.serial} is listed twice.`);
    seen.add(k);
  }
  const stage = STAGES.includes(b.stage) ? b.stage : 'received';
  // Only the RMA / case number given by BeWhere or typed in: never made up here.
  if (!str(b.rma_number, 40)) throw bad('Enter the RMA or case number.');
  const opened = /^\d{4}-\d{2}-\d{2}$/.test(b.opened_on || '') ? b.opened_on : today();
  const received = /^\d{4}-\d{2}-\d{2}$/.test(b.received_on || '') ? b.received_on : '';
  if (received && received > today()) throw bad('The received date is in the future.');
  // received_on is not a column: save() turns it into the Received step's date.
  return {
    received_on: received,
    rma_number: str(b.rma_number, 40),
    opened_on: opened,
    stage,
    customer,
    order_number: str(b.order_number, 80),
    items,
    reason: str(b.reason, 500),
    resolution: str(b.resolution, 500),
    inbound_tracking: str(b.inbound_tracking, 80),
    ivan_notes: str(b.ivan_notes, 5000),
    priority: PRIORITIES.includes(b.priority) ? b.priority : 'normal',
    batch: str(b.batch, 40).toUpperCase(),
    request: str(b.request, 10000),
    awaiting: b.awaiting ? 1 : 0,
    ivan: b.ivan ? 1 : 0,
    notes: str(b.notes, 5000),
  };
}

export function getRma(id) { return rowToRma(db.prepare('SELECT * FROM rmas WHERE id=?').get(id)); }

/** Labels made in the app for this RMA (Order # = RMA #). */
function linkedShipments(rmaNumber, batch = '') {
  return db.prepare(`SELECT * FROM shipments WHERE (order_number = ? COLLATE NOCASE OR (? <> '' AND order_number = ? COLLATE NOCASE))
    AND status IN ('purchased','voided') ORDER BY COALESCE(purchased_at, created_at)`).all(rmaNumber, batch || '', batch || '').map(rowToShipment)
    .map((s) => ({
      id: s.id, kind: s.kind, status: s.status, carrier: s.carrier, service: s.service,
      tracking_number: s.tracking_number, tracking_url: s.tracking_url, tracking_status: s.tracking_status,
      tracking_updated_at: s.tracking_updated_at, purchased_at: s.purchased_at, delivered_at: s.delivered_at,
      test_mode: s.test_mode, delivery: s.delivery,
    }));
}
// Photos per device (kept in the database with the RMA); the list shows how many per serial.
db.exec(`
CREATE TABLE IF NOT EXISTS rma_photos (
  id INTEGER PRIMARY KEY, rma_id INTEGER NOT NULL, serial TEXT NOT NULL DEFAULT '',
  mime TEXT NOT NULL, size INTEGER NOT NULL, data BLOB NOT NULL,
  created_at INTEGER NOT NULL, created_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_rma_photos_rma ON rma_photos(rma_id);
`);
const photoList = (rmaId) => db.prepare('SELECT id, serial, mime, size, created_at, created_by FROM rma_photos WHERE rma_id=? ORDER BY id').all(rmaId);
const withLinks = (r) => (r ? { ...r, shipments: linkedShipments(r.rma_number, r.batch), photos: photoList(r.id) } : r);

export function listRmas({ q = '', stage = '', priority = '' } = {}) {
  const where = [];
  const args = [];
  if (PRIORITIES.includes(priority)) { where.push('priority = ?'); args.push(priority); }
  if (stage === 'open') where.push("stage <> 'closed'");
  else if (STAGES.includes(stage)) { where.push('stage = ?'); args.push(stage); }
  else if (stage === 'awaiting' || stage === 'ivan') where.push(`${stage} = 1 AND stage <> 'closed'`);
  if (q) {
    where.push('(rma_number LIKE ? OR order_number LIKE ? OR customer LIKE ? OR items LIKE ? OR inbound_tracking LIKE ? OR notes LIKE ? OR ivan_notes LIKE ? OR batch LIKE ? OR request LIKE ?)');
    const like = `%${q}%`;
    args.push(like, like, like, like, like, like, like, like, like);
  }
  return db.prepare(`SELECT * FROM rmas ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY (stage = 'closed'), (priority = 'urgent') DESC, opened_on DESC, id DESC LIMIT 500`).all(...args).map(rowToRma).map(withLinks);
}

export function rmaCounts() {
  const counts = Object.fromEntries(STAGES.map((s) => [s, 0]));
  for (const r of db.prepare('SELECT stage, COUNT(*) n FROM rmas GROUP BY stage').all()) counts[r.stage] = r.n;
  const tags = db.prepare("SELECT SUM(awaiting) a, SUM(ivan) i FROM rmas WHERE stage <> 'closed'").get();
  counts.awaiting = tags.a || 0; counts.ivan = tags.i || 0;
  return counts;
}

const dayKey = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

function save(id, input, user) {
  const { received_on: receivedOn, ...data } = input;
  const now = Date.now();
  const who = user?.username || '';
  const old = id ? getRma(id) : null;
  if (id && !old) throw bad('RMA not found.', 404);
  const clash = db.prepare('SELECT id FROM rmas WHERE rma_number = ? COLLATE NOCASE').get(data.rma_number);
  if (clash && clash.id !== id) throw bad(`${data.rma_number} is already used by another RMA.`, 409);

  const log = old ? old.log : [];
  if (!old) log.push({ t: now, by: who, m: `Opened as ${STAGE_NAMES[data.stage]}` });
  else if (old.stage !== data.stage) log.push({ t: now, by: who, m: `${STAGE_NAMES[old.stage]} → ${STAGE_NAMES[data.stage]}` });
  // Moving past Received means the device is here.
  if (data.stage !== 'received') data.awaiting = 0;
  if (old && old.awaiting && !data.awaiting) log.push({ t: now, by: who, m: 'Device arrived' });
  if (old && !old.awaiting && data.awaiting) log.push({ t: now, by: who, m: 'Marked not arrived yet' });
  if (old && !old.ivan && data.ivan) log.push({ t: now, by: who, m: 'Ivan brought in' });
  if (old && old.ivan && !data.ivan) log.push({ t: now, by: who, m: 'Ivan no longer needed' });
  const stageAt = { ...(old?.stage_at || {}) };
  if (!stageAt[data.stage]) stageAt[data.stage] = now;
  // Skipped steps on the main path count as done now (e.g. Received when an RMA is
  // created straight into Inspected), so the step bar and CSV have their dates.
  for (const s of STAGES.slice(0, Math.max(0, STAGES.indexOf(data.stage === 'closed' ? 'reported' : data.stage)))) if (!stageAt[s]) stageAt[s] = now;
  // Going back a step (a mistake, or more work needed) clears the later steps' dates.
  const at = STAGES.indexOf(data.stage);
  for (const s of STAGES.slice(at + 1)) delete stageAt[s];
  // Not arrived yet: no Received date until it is here.
  if (data.awaiting) delete stageAt.received;
  // A new RMA for a device that arrived earlier (date from BeWhere's email or typed
  // as Opened): Received is that day, not the day it was entered.
  if (!old && stageAt.received && data.opened_on < today()) {
    const [y, m, d] = data.opened_on.split('-').map(Number);
    stageAt.received = new Date(y, m - 1, d, 12).getTime();
  }
  // Received date typed in (fix it after the fact): that day at noon.
  if (receivedOn && stageAt.received && dayKey(stageAt.received) !== receivedOn) {
    const [y, m, d] = receivedOn.split('-').map(Number);
    stageAt.received = new Date(y, m - 1, d, 12).getTime();
    if (old) log.push({ t: now, by: who, m: `Received date changed to ${receivedOn}` });
  }
  let closed = old?.closed_on || null;
  if (data.stage === 'closed' && old?.stage !== 'closed') closed = today();
  if (data.stage !== 'closed') closed = null;

  const row = { ...data, stage_at: stageAt, closed_on: closed, log: log.slice(-200), updated_at: now, updated_by: who };
  const cols = Object.keys(row);
  const vals = Object.values(row).map((v) => (v !== null && typeof v === 'object' ? JSON.stringify(v) : v));
  if (old) {
    db.prepare(`UPDATE rmas SET ${cols.map((c) => `${c}=?`).join(',')} WHERE id=?`).run(...vals, id);
    return getRma(id);
  }
  const r = db.prepare(`INSERT INTO rmas(${[...cols, 'created_at', 'created_by'].join(',')}) VALUES(${[...cols, 1, 2].map(() => '?').join(',')})`)
    .run(...vals, now, who);
  return getRma(Number(r.lastInsertRowid));
}

// ---------- routes ----------
rmaRouter.get('/rmas', wrap((req, res) => {
  res.json({ rmas: listRmas({ q: str(req.query.q, 100), stage: str(req.query.stage, 20), priority: str(req.query.priority, 10) }), counts: rmaCounts(), stages: STAGES, stage_names: STAGE_NAMES });
}));
// One line per device, so the file can be sorted and filtered by serial or result.
rmaRouter.get('/rmas.csv', wrap((_req, res) => {
  const head = ['RMA #', 'Priority', 'Batch', 'Stage', 'Not arrived yet', 'Ivan helping', 'Opened', 'Received', 'Inspected', 'Sent to BeWhere', 'Closed', 'Company', 'Contact', 'Original order #',
    'Customer reported', 'Serial', 'Device', 'Result', 'Finding', 'Outcome', 'Return tracking', 'Ivan notes', 'Notes'];
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const day = (ms) => (ms ? new Date(ms).toISOString().slice(0, 10) : '');
  const lines = [head.map(q).join(',')];
  for (const r of db.prepare('SELECT * FROM rmas ORDER BY id').all().map(rowToRma)) {
    const links = linkedShipments(r.rma_number, r.batch).filter((s) => s.status === 'purchased' && s.kind === 'return');
    const inbound = [r.inbound_tracking, ...links.map((s) => s.tracking_number)].filter(Boolean).join(' ');
    const a = r.stage_at || {};
    for (const i of r.items.length ? r.items : [{}]) {
      lines.push([r.rma_number, r.priority, r.batch, STAGE_NAMES[r.stage], r.awaiting ? 'yes' : '', r.ivan ? 'yes' : '', r.opened_on, day(a.received), day(a.inspected), day(a.reported), r.closed_on,
        r.customer.company, r.customer.name, r.order_number, r.reason, i.serial, i.device, i.result, i.finding,
        r.resolution, inbound, r.ivan_notes, r.notes].map(q).join(','));
    }
  }
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="rmas-${today()}.csv"`);
  res.send('\uFEFF' + lines.join('\r\n'));
}));
// ---------- shipping several RMAs together ----------
export function nextBatchNumber(year = new Date().getFullYear()) {
  const rows = db.prepare('SELECT DISTINCT batch FROM rmas WHERE batch LIKE ?').all(`BATCH-${year}-%`);
  let n = 0;
  for (const r of rows) { const m = /^BATCH-\d{4}-(\d+)$/i.exec(r.batch); if (m) n = Math.max(n, Number(m[1])); }
  return `BATCH-${year}-${String(n + 1).padStart(4, '0')}`;
}
const idList = (v) => [...new Set(String(v || '').split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 200);

// Put the chosen RMAs in one batch (a new number, or the one they already share).
rmaRouter.post('/rmas/batch', wrap((req, res) => {
  const ids = idList((req.body?.ids || []).join(','));
  if (ids.length < 1) throw bad('Pick the RMAs to ship together.');
  const rmas = ids.map(getRma).filter(Boolean);
  if (rmas.length !== ids.length) throw bad('One of those RMAs no longer exists. Reload the list.');
  const existing = [...new Set(rmas.map((r) => r.batch).filter(Boolean))];
  // Reuse a batch only when every picked RMA is already in that same batch.
  const batch = existing.length === 1 && rmas.every((r) => r.batch === existing[0]) ? existing[0] : nextBatchNumber();
  const who = req.user?.username || '';
  const now = Date.now();
  db.exec('BEGIN');
  try {
    for (const r of rmas) {
      if (r.batch === batch) continue;
      const log = [...r.log, { t: now, by: who, m: `Shipping with ${batch} (${rmas.length} RMAs)${r.batch ? `, was ${r.batch}` : ''}` }].slice(-200);
      db.prepare('UPDATE rmas SET batch=?, log=?, updated_at=?, updated_by=? WHERE id=?').run(batch, JSON.stringify(log), now, who, r.id);
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  res.json({ batch, rmas: ids.map(getRma) });
}));

// One PDF for a box holding several RMAs: a cover list, then each RMA's issue sheet.
rmaRouter.get('/rmas/issue-labels', wrap(async (req, res) => {
  const ids = idList(req.query.ids);
  const rmas = ids.map(getRma).filter(Boolean);
  if (!rmas.length) throw bad('Pick the RMAs to print.');
  const batch = [...new Set(rmas.map((r) => r.batch).filter(Boolean))];
  const title = batch.length === 1 && rmas.every((r) => r.batch === batch[0]) ? batch[0] : `${rmas.length} RMAs`;
  const body = await rmaBatchLabel(rmas, title);
  const name = `${title.replace(/[\\/:*?"<>|]/g, '')} - issues.pdf`;
  if (req.query.view) res.set('Content-Disposition', `inline; filename="${name}"`);
  else res.attachment(name);
  res.removeHeader('Content-Security-Policy');
  res.type('application/pdf').set('Cache-Control', 'private, no-store').send(body);
}));

rmaRouter.get('/rmas/:id', wrap((req, res) => {
  const r = withLinks(getRma(Number(req.params.id)));
  if (!r) throw bad('RMA not found.', 404);
  res.json(r);
}));
// 4×6 issue label for the thermal printer: ?per=device gives one label per device.
rmaRouter.get('/rmas/:id/issue-label', wrap(async (req, res) => {
  const r = getRma(Number(req.params.id));
  if (!r) throw bad('RMA not found.', 404);
  const perDevice = req.query.per === 'device';
  const body = await rmaIssueLabel(r, { perDevice });
  const name = `${r.rma_number.replace(/[\\/:*?"<>|]/g, '')} - issues${perDevice ? ' per device' : ''}.pdf`;
  if (req.query.view) res.set('Content-Disposition', `inline; filename="${name}"`);
  else res.attachment(name);
  res.removeHeader('Content-Security-Policy'); // a PDF, not a page: let the browser's PDF viewer run
  res.type('application/pdf').set('Cache-Control', 'private, no-store').send(body);
}));
rmaRouter.post('/rmas', wrap((req, res) => res.json(withLinks(save(null, cleanRma(req.body || {}), req.user)))));
rmaRouter.put('/rmas/:id', wrap((req, res) => res.json(withLinks(save(Number(req.params.id), cleanRma(req.body || {}), req.user)))));
// Move to another stage without sending the whole RMA (the "Next stage" button).
rmaRouter.post('/rmas/:id/stage', wrap((req, res) => {
  const r = getRma(Number(req.params.id));
  if (!r) throw bad('RMA not found.', 404);
  if (!STAGES.includes(req.body?.stage)) throw bad('Unknown stage.');
  res.json(withLinks(save(r.id, cleanRma({ ...r, stage: req.body.stage }), req.user)));
}));
// Switch a tag on or off: { awaiting: bool } (device not here yet) or { ivan: bool }.
rmaRouter.post('/rmas/:id/tag', wrap((req, res) => {
  const r = getRma(Number(req.params.id));
  if (!r) throw bad('RMA not found.', 404);
  const b = req.body || {};
  const patch = {};
  if ('awaiting' in b) patch.awaiting = !!b.awaiting;
  if ('ivan' in b) patch.ivan = !!b.ivan;
  // Arrived: back on Received with today's date.
  const stage = patch.awaiting === false ? 'received' : r.stage;
  res.json(withLinks(save(r.id, cleanRma({ ...r, ...patch, stage }), req.user)));
}));

// ---------- Excel list of an RMA's devices: "CASE# - Devices.xlsx" ----------
// ID and SIM come from the device list the serial shipped with (a label's or a no-label list), when known.
function knownDevice(serial) {
  const like = `%${serial}%`;
  const lists = [
    ...db.prepare('SELECT device_list AS l FROM shipments WHERE device_list LIKE ? ORDER BY created_at DESC LIMIT 5').all(like).map((x) => x.l && JSON.parse(x.l)),
    ...db.prepare('SELECT columns, rows FROM device_lists WHERE rows LIKE ? ORDER BY updated_at DESC LIMIT 5').all(like).map((x) => ({ columns: JSON.parse(x.columns || '[]'), rows: JSON.parse(x.rows || '[]') })),
  ].filter(Boolean);
  for (const l of lists) {
    const c = (n) => (l.columns || []).indexOf(n);
    const row = (l.rows || []).find((r) => String(r[c('Serial Number')] ?? '').toUpperCase() === serial.toUpperCase());
    if (row) return { id: row[c('ID')] ?? '', sim: row[c('SIM')] ?? '' };
  }
  return { id: '', sim: '' };
}
rmaRouter.get('/rmas/:id/devices.xlsx', wrap((req, res) => {
  const r = getRma(Number(req.params.id));
  if (!r) throw bad('RMA not found.', 404);
  const head = ['ID', 'Serial Number', 'SIM', 'Device', 'Result', 'What we found'];
  const rows = r.items.map((i) => { const k = i.serial ? knownDevice(i.serial) : { id: '', sim: '' }; return [k.id, i.serial, k.sim, i.device, i.result || 'Not inspected yet', i.finding]; });
  const buf = makeXlsx([head, ...rows], { sheetName: 'Devices', widths: [20, 24, 24, 22, 32, 40] });
  const name = `${r.rma_number.replace(/[\\/:*?"<>|]/g, '')} - Devices.xlsx`;
  res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.set('Content-Disposition', `attachment; filename="${name.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`);
  res.set('Cache-Control', 'no-store');
  res.send(buf);
}));

// ---------- log entries typed by hand ("Emailed BeWhere support on Dec 22") ----------
const addLog = (r, entry) => {
  const log = [...r.log, entry].sort((a, b) => a.t - b.t).slice(-200);
  db.prepare('UPDATE rmas SET log=?, updated_at=?, updated_by=? WHERE id=?').run(JSON.stringify(log), Date.now(), entry.by, r.id);
};
rmaRouter.post('/rmas/:id/log', wrap((req, res) => {
  const r = getRma(Number(req.params.id));
  if (!r) throw bad('RMA not found.', 404);
  const m = str(req.body?.m, 500);
  if (!m) throw bad('Write what happened.');
  const on = str(req.body?.on, 10);
  if (on && (!/^\d{4}-\d{2}-\d{2}$/.test(on) || on > today())) throw bad('Pick a date that is today or earlier.');
  const now = Date.now();
  // A past day is logged at noon of that day; today at the current time.
  const [y, mo, d] = (on || '').split('-').map(Number);
  const t = on && on !== today() ? new Date(y, mo - 1, d, 12).getTime() : now;
  addLog(r, { t, by: req.user?.username || '', m, manual: true, ...(t !== now ? { logged: now } : {}) });
  res.json(withLinks(getRma(r.id)));
}));

// ---------- photos per device ----------
const photoUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 12 * 1024 * 1024, files: 10 },
  fileFilter: (_req, f, cb) => cb(null, /^image\/(jpeg|png|webp|gif|heic|heif)$/.test(f.mimetype)) });
rmaRouter.post('/rmas/:id/photos', photoUpload.array('photo', 10), wrap((req, res) => {
  const r = getRma(Number(req.params.id));
  if (!r) throw bad('RMA not found.', 404);
  if (!req.files?.length) throw bad('Add a photo (JPEG, PNG, WebP or HEIC).');
  const serial = str(req.body?.serial, 60);
  const now = Date.now(); const who = req.user?.username || '';
  const ins = db.prepare('INSERT INTO rma_photos (rma_id, serial, mime, size, data, created_at, created_by) VALUES (?,?,?,?,?,?,?)');
  for (const f of req.files) ins.run(r.id, serial, f.mimetype, f.size, f.buffer, now, who);
  addLog(getRma(r.id), { t: now, by: who, m: `${req.files.length === 1 ? 'Photo' : `${req.files.length} photos`} added${serial ? ` for ${serial}` : ''}` });
  res.json(withLinks(getRma(r.id)));
}));
rmaRouter.get('/rma-photos/:pid', wrap((req, res) => {
  const p = db.prepare('SELECT mime, data FROM rma_photos WHERE id=?').get(Number(req.params.pid));
  if (!p) throw bad('Photo not found.', 404);
  res.type(p.mime).set('Cache-Control', 'private, max-age=86400').send(Buffer.from(p.data));
}));
rmaRouter.delete('/rma-photos/:pid', wrap((req, res) => {
  const p = db.prepare('SELECT id, rma_id, serial FROM rma_photos WHERE id=?').get(Number(req.params.pid));
  if (!p) throw bad('Photo not found.', 404);
  db.prepare('DELETE FROM rma_photos WHERE id=?').run(p.id);
  const r = getRma(p.rma_id);
  if (r) addLog(r, { t: Date.now(), by: req.user?.username || '', m: `Photo removed${p.serial ? ` (${p.serial})` : ''}` });
  res.json(withLinks(getRma(p.rma_id)));
}));

// Only admins delete, so a mis-tap by staff can't lose a return's history.
rmaRouter.delete('/rmas/:id', requireAdmin, wrap((req, res) => {
  db.prepare('DELETE FROM rma_photos WHERE rma_id=?').run(Number(req.params.id));
  db.prepare('DELETE FROM rmas WHERE id=?').run(Number(req.params.id));
  res.json({ ok: true });
}));
