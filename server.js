import crypto from 'node:crypto';
import express from 'express';
import helmet from 'helmet';
import multer from 'multer';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  db, getSetting, setSetting, catalog, listDevices,
  insertShipment, updateShipment, getShipment, searchShipments, homeStats,
} from './src/db.js';
import { arrivalDate } from './public/dates.js';
import { PDFDocument } from 'pdf-lib';
import { pinLoginHandler, pinUsersHandler, pinFromPhone, loginHandler, logoutHandler, requireAuth, requireAdmin, currentUser, endSessionsFor, sameOrigin } from './src/auth.js';
import { hashPassword } from './src/password.js';
import * as shippo from './src/shippo.js';
import { suggestPackages, MODES } from './src/packing.js';
import { parseLabeled, extractWithAI, finalize, aiAvailable, REQUIRED_ADDRESS_FIELDS } from './src/extract.js';
import { extractText, getDocumentProxy } from 'unpdf';
import { isSheet, isOldXls, sheetToText, readSheetTabs } from './src/sheet.js';
import { deviceListRouter, cleanDeviceList, labelCustomer } from './src/devicelist.js';
import { deviceLogRouter, logDevices } from './src/devicelog.js';
import { prefixRouter, serialPrefixes } from './src/prefixes.js';
import { rmaRouter } from './src/rma.js';
import { cleanCustoms, customsWarnings, shippoCustoms, needsCustoms } from './src/customs.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      imgSrc: ["'self'", 'data:', 'blob:'],
      connectSrc: ["'self'"],
      frameSrc: ["'self'", 'blob:', 'https://*.goshippo.com', 'https://*.amazonaws.com'],
      objectSrc: ["'none'"],
      upgradeInsecureRequests: process.env.NODE_ENV === 'production' ? [] : null,
    },
  },
  strictTransportSecurity: process.env.NODE_ENV === 'production',
}));
app.use(express.json({ limit: '1mb' }));
app.use(sameOrigin);

// Redirect plain HTTP to HTTPS when deployed behind a proxy.
if (process.env.NODE_ENV === 'production') {
  app.use((req, res, next) => (req.secure || req.path === '/healthz' ? next() : res.redirect(301, `https://${req.headers.host}${req.originalUrl}`)));
}

app.get('/healthz', (_req, res) => res.json({ ok: true }));
app.use(express.static(path.join(__dirname, 'public'), { index: 'index.html', maxAge: 0 }));

// ---------- auth ----------
app.post('/api/login', loginHandler);
app.get('/api/pin-users', pinUsersHandler);
app.post('/api/pin-login', pinLoginHandler);

// One-time helper: turns a password into the ADMIN_PASSWORD_HASH value to paste
// into the host's settings. Only works while no admin password is configured,
// stores nothing, and never logs the password.
let setupCalls = 0;
setInterval(() => { setupCalls = 0; }, 60_000).unref();
app.post('/api/setup/hash', (req, res) => {
  if (process.env.ADMIN_PASSWORD_HASH) return res.status(403).json({ error: 'An admin password is already configured.' });
  if (++setupCalls > 10) return res.status(429).json({ error: 'Too many requests. Wait a minute.' });
  const pw = req.body?.password;
  if (typeof pw !== 'string' || pw.length < 5) return res.status(400).json({ error: 'Use at least 5 characters.' });
  res.set('Cache-Control', 'no-store').json({ hash: hashPassword(pw) });
});
app.post('/api/logout', logoutHandler);
app.get('/api/me', (req, res) => {
  const u = currentUser(req);
  res.json({
    authenticated: !!u, user: u ? { username: u.username, role: u.role } : null,
    login_configured: !!(process.env.ADMIN_USERNAME && process.env.ADMIN_PASSWORD_HASH),
  });
});
// Shippo "track_updated" webhook: Shippo pushes each carrier scan here for
// free, so statuses change within minutes instead of once a day. Set
// SHIPPO_WEBHOOK_TOKEN on Render and add this URL in Shippo → Settings →
// Webhooks: https://<your site>/api/shippo/track-webhook/<token>
app.post('/api/shippo/track-webhook/:token', (req, res) => {
  const want = String(process.env.SHIPPO_WEBHOOK_TOKEN || '');
  const got = String(req.params.token || '');
  const ok = want.length >= 16 && got.length === want.length
    && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want));
  if (!ok) return res.status(404).json({ error: 'Not found' });
  try {
    const d = req.body?.data || {};
    const num = String(d.tracking_number || '').trim();
    const status = String(d.tracking_status?.status || '').toUpperCase();
    if (num && /^[A-Z_]{3,20}$/.test(status)) {
      const row = db.prepare("SELECT id FROM shipments WHERE tracking_number = ? AND status = 'purchased'").get(num);
      if (row) {
        const ms = (v) => (v ? new Date(v).getTime() || null : null);
        const patch = { tracking_status: status, tracking_updated_at: Date.now() };
        if (d.eta) patch.tracking_eta = ms(d.eta);
        const first = firstScan(d.tracking_history, status, d.tracking_status?.status_date);
        if (first) patch.shipped_at = first;
        if (status === 'DELIVERED') patch.delivered_at = ms(d.tracking_status?.status_date) || Date.now();
        updateShipment(row.id, patch);
      }
    }
  } catch (e) { console.warn(`track webhook: ${e.message}`); }
  res.json({ ok: true });
});

app.use('/api', requireAuth);

/** When the carrier first scanned the package (pickup), from its tracking events; null if not yet. */
function firstScan(history, status, statusDate) {
  const moving = (st) => ['TRANSIT', 'DELIVERED', 'RETURNED', 'FAILURE'].includes(String(st || '').toUpperCase());
  const times = (Array.isArray(history) ? history : [])
    .filter((h) => moving(h.status) && (h.date || h.status_date))
    .map((h) => new Date(h.date || h.status_date).getTime()).filter(Number.isFinite);
  if (times.length) return Math.min(...times);
  return moving(status) && statusDate ? new Date(statusDate).getTime() || null : null;
}

// ---------- helpers ----------
const wrap = (fn) => (req, res) => Promise.resolve().then(() => fn(req, res)).catch((e) => {
  const status = e.status && e.status >= 400 && e.status < 600 ? e.status : 500;
  if (status >= 500) console.error(e);
  res.status(status).json({ error: e.message || 'Server error' });
});
const bad = (msg) => Object.assign(new Error(msg), { status: 400 });

const ADDRESS_FIELDS = ['name', 'company', 'street1', 'street2', 'city', 'state', 'zip', 'country', 'phone', 'email'];
function cleanAddress(a, { requireAll = true, label = 'Address' } = {}) {
  if (!a || typeof a !== 'object') throw bad(`${label} is missing.`);
  const out = {};
  for (const f of ADDRESS_FIELDS) out[f] = String(a[f] ?? '').trim().slice(0, 100);
  out.country = out.country.toUpperCase();
  if (requireAll) {
    const missing = REQUIRED_ADDRESS_FIELDS.filter((f) => !out[f]);
    if (missing.length) throw bad(`${label}: missing ${missing.join(', ')}. Missing address details are never guessed — enter them.`);
  }
  return out;
}
/**
 * UPS/FedEx need a phone number for the shipper. The number is never made up:
 * staff add it to the address (Settings → Addresses, or the "Other address" form).
 */
function needPhone(addr) {
  if (String(addr?.phone || '').replace(/\D/g, '').length >= 7) return;
  const saved = [getSetting('address.printed_sender'), getSetting('address.physical_origin')]
    .some((x) => x && x.street1 === addr?.street1 && x.zip === addr?.zip);
  const where = [addr?.company || addr?.name, addr?.city].filter(Boolean).join(', ') || 'the ship-from address';
  throw bad(saved
    ? `The ship-from address (${where}) has no phone number, and UPS/FedEx require one. An admin can add it in Settings → Addresses; then click Compare rates again.`
    : `The ship-from address (${where}) has no phone number, and UPS/FedEx require one. Add it under Ship from → Other address, then click Compare rates again.`);
}
/** A stored ship-from that is one of the saved addresses gets their current details (e.g. a phone added since). */
function currentSaved(addr) {
  for (const x of [getSetting('address.printed_sender'), getSetting('address.physical_origin')]) {
    if (x && addr && x.street1 === addr.street1 && x.zip === addr.zip) return x;
  }
  return addr;
}
function cleanParcels(parcels) {
  if (!Array.isArray(parcels) || !parcels.length) throw bad('Add at least one package.');
  if (parcels.length > 50) throw bad('Too many packages in one shipment (max 50).');
  return parcels.map((p, i) => {
    const o = {};
    for (const k of ['length', 'width', 'height', 'weight']) {
      const v = Number(p[k]);
      if (!(v > 0) || v > 500) throw bad(`Package ${i + 1}: ${k} must be a positive number.`);
      o[k] = Math.round(v * 100) / 100;
    }
    o.contents = Array.isArray(p.contents) ? p.contents.slice(0, 20).map((c) => ({ device: String(c.device || ''), quantity: Number(c.quantity) || 0 })) : [];
    return o;
  });
}
function cleanItems(items) {
  if (!Array.isArray(items)) return [];
  return items.slice(0, 50).map((i) => ({
    device: i.device ? String(i.device) : null,
    quantity: Number(i.quantity) > 0 ? Math.floor(Number(i.quantity)) : null,
    product_text: String(i.product_text || '').slice(0, 200),
  }));
}

function addresses() {
  const physical = getSetting('address.physical_origin');
  const printed = getSetting('address.printed_sender');
  const mode = getSetting('sender_mode');
  return mode === 'physical_origin'
    ? { from: physical, returnTo: physical, physical }
    // UPS/FedEx print the return address in the label's top-left corner, so it
    // must be the same as the printed sender or the label shows the wrong address.
    : { from: printed, returnTo: printed, physical };
}

// Per-shipment "ship from" choice. Default = the addresses in Settings.
// 'other' = a one-off address typed on the Ship screen (or picked from
// customers); undeliverable packages still go back to BeWhere unless
// return_to_other is ticked.
function chooseFrom(b, { isReturn = false } = {}) {
  const base = addresses();
  const sf = b.ship_from || {};
  if (sf.mode === 'physical') return isReturn ? { from: base.physical, returnTo: base.physical } : { from: base.physical, returnTo: base.physical };
  if (sf.mode === 'other') {
    const other = cleanAddress(sf.address, { label: isReturn ? 'Return-to address' : 'Ship-from address' });
    return { from: other, returnTo: other };
  }
  return isReturn ? { from: base.physical, returnTo: base.physical } : { from: base.from, returnTo: base.returnTo };
}

/** BeWhere's service fee per package (Settings). Shown on top of postage; Shippo never charges it. */
function serviceFeePerPackage() {
  const raw = getSetting('service_fee_per_package');
  const v = Number(raw);
  return raw != null && raw !== '' && Number.isFinite(v) && v >= 0 ? v : 3; // not set yet → $3
}

function testLabelsPurchased() {
  return db.prepare("SELECT COUNT(*) AS n FROM shipments WHERE status IN ('purchased','voided') AND test_mode = 1").get().n;
}
/** Test labels count toward the live-postage check even after they are cleared. */
const testLabelPassed = () => testLabelsPurchased() > 0 || !!getSetting('test_label_passed');

function settingsPayload() {
  return {
    test_mode: shippo.isTestMode(),
    shippo_configured: !!shippo.shippoKey(),
    ai_available: aiAvailable(),
    addresses: {
      physical_origin: getSetting('address.physical_origin'),
      printed_sender: getSetting('address.printed_sender'),
    },
    sender_mode: getSetting('sender_mode'),
    label_file_type: getSetting('label_file_type'),
    box_tare_lb: getSetting('box_tare_lb'),
    service_fee_per_package: serviceFeePerPackage(),
    dunnage_factor: getSetting('dunnage_factor'),
    carrier_accounts: getSetting('carrier_accounts') || [],
    carrier_preference: getSetting('carrier_preference') || 'cheapest',
    live_purchases_enabled: !!getSetting('live_purchases_enabled'),
    serial_prefixes: serialPrefixes(),
    test_labels_purchased: testLabelsPurchased(), test_label_passed: testLabelPassed(),
    catalog: catalog(),
  };
}

// ---------- config & settings ----------
app.get('/api/config', (req, res) => res.json({ ...settingsPayload(), user: { username: req.user.username, role: req.user.role } }));

// Admin: remove everything made with the Shippo TEST key (labels, quotes, failed tries).
// Live labels are never touched. Saved customers and drafts stay.
app.get('/api/admin/test-shipments', requireAdmin, wrap((_req, res) => {
  res.json(db.prepare("SELECT COUNT(*) AS n, SUM(status IN ('purchased','voided')) AS labels FROM shipments WHERE test_mode = 1").get());
}));
app.delete('/api/admin/test-shipments', requireAdmin, wrap((_req, res) => {
  if (testLabelsPurchased() > 0) setSetting('test_label_passed', true);
  const r = db.prepare('DELETE FROM shipments WHERE test_mode = 1').run();
  res.json({ deleted: r.changes });
}));

app.put('/api/settings', requireAdmin, wrap((req, res) => {
  const b = req.body || {};
  if (b.addresses?.physical_origin) setSetting('address.physical_origin', cleanAddress(b.addresses.physical_origin, { label: 'Physical origin' }));
  if (b.addresses?.printed_sender) setSetting('address.printed_sender', cleanAddress(b.addresses.printed_sender, { label: 'Printed sender' }));
  if (b.sender_mode) {
    if (!['printed_sender', 'physical_origin'].includes(b.sender_mode)) throw bad('Invalid sender mode.');
    setSetting('sender_mode', b.sender_mode);
  }
  if (b.label_file_type) {
    if (!['PDF_4x6', 'ZPLII', 'PNG'].includes(b.label_file_type)) throw bad('Invalid label format.');
    setSetting('label_file_type', b.label_file_type);
  }
  if (b.box_tare_lb != null) setSetting('box_tare_lb', Math.max(0, Number(b.box_tare_lb) || 0));
  if (b.service_fee_per_package != null && b.service_fee_per_package !== '') {
    const fee = Number(b.service_fee_per_package);
    if (!Number.isFinite(fee) || fee < 0 || fee > 100) throw bad('Service fee per package must be between $0 and $100.');
    setSetting('service_fee_per_package', Math.round(fee * 100) / 100);
  }
  if (b.dunnage_factor != null) setSetting('dunnage_factor', Math.min(3, Math.max(1, Number(b.dunnage_factor) || 1.25)));
  if (Array.isArray(b.carrier_accounts)) setSetting('carrier_accounts', b.carrier_accounts.map(String).slice(0, 20));
  if (b.carrier_account_names && typeof b.carrier_account_names === 'object' && !Array.isArray(b.carrier_account_names)) {
    const clean = {};
    for (const [k, v] of Object.entries(b.carrier_account_names).slice(0, 50)) {
      const name = String(v ?? '').trim().slice(0, 40);
      if (name) clean[String(k).slice(0, 64)] = name;
    }
    setSetting('carrier_account_names', clean);
  }
  if (b.carrier_preference) {
    if (!['cheapest', 'ups', 'fedex'].includes(b.carrier_preference)) throw bad('Invalid carrier preference.');
    setSetting('carrier_preference', b.carrier_preference);
  }
  if (b.live_purchases_enabled != null) {
    const on = !!b.live_purchases_enabled;
    if (on && !testLabelPassed()) throw bad('Buy at least one TEST label successfully before enabling live postage.');
    setSetting('live_purchases_enabled', on);
  }
  res.json(settingsPayload());
}));

// ---------- catalog editing ----------
const num = (v, name) => {
  const n = Number(v);
  if (!(n > 0)) throw bad(`${name} must be a positive number.`);
  return n;
};
const optNum = (v) => (v === '' || v == null ? null : Number(v) > 0 ? Number(v) : null);

app.put('/api/devices/:code', requireAdmin, wrap((req, res) => {
  const b = req.body || {};
  const code = String(req.params.code).trim().slice(0, 40);
  if (!code) throw bad('Device code required.');
  const aliases = Array.isArray(b.aliases) ? b.aliases.map((a) => String(a).trim()).filter(Boolean).slice(0, 20) : [];
  db.prepare(`INSERT INTO devices(code,length,width,height,weight,aliases,battery_info) VALUES(?,?,?,?,?,?,?)
    ON CONFLICT(code) DO UPDATE SET length=excluded.length,width=excluded.width,height=excluded.height,weight=excluded.weight,aliases=excluded.aliases,battery_info=excluded.battery_info`)
    .run(code, num(b.length, 'Length'), num(b.width, 'Width'), num(b.height, 'Height'), num(b.weight, 'Weight'), JSON.stringify(aliases), String(b.battery_info || '').slice(0, 300));
  // Customs defaults (only when sent, so older screens don't wipe them).
  if ('hs_code' in b || 'origin_country' in b || 'customs_description' in b || 'customs_value' in b) {
    const hs = String(b.hs_code || '').replace(/[^\d.]/g, '').slice(0, 20);
    const origin = String(b.origin_country || '').trim().toUpperCase();
    if (origin && !/^[A-Z]{2}$/.test(origin)) throw bad('Made in: use the 2-letter country code, e.g. CN, CA, US.');
    db.prepare('UPDATE devices SET customs_description=?, hs_code=?, origin_country=?, customs_value=? WHERE code=?')
      .run(String(b.customs_description || '').trim().slice(0, 100), hs, origin, optNum(b.customs_value), code);
  }
  res.json(catalog());
}));
app.delete('/api/devices/:code', requireAdmin, wrap((req, res) => {
  db.prepare('DELETE FROM devices WHERE code=?').run(req.params.code);
  res.json(catalog());
}));

app.post('/api/cartons', requireAdmin, wrap((req, res) => {
  const b = req.body || {};
  db.prepare('INSERT INTO cartons(device,quantity,length,width,height,weight) VALUES(?,?,?,?,?,?)')
    .run(String(b.device), Math.floor(num(b.quantity, 'Quantity')), num(b.length, 'Length'), num(b.width, 'Width'), num(b.height, 'Height'), optNum(b.weight));
  res.json(catalog());
}));
app.put('/api/cartons/:id', requireAdmin, wrap((req, res) => {
  const b = req.body || {};
  db.prepare('UPDATE cartons SET device=?,quantity=?,length=?,width=?,height=?,weight=? WHERE id=?')
    .run(String(b.device), Math.floor(num(b.quantity, 'Quantity')), num(b.length, 'Length'), num(b.width, 'Width'), num(b.height, 'Height'), optNum(b.weight), Number(req.params.id));
  res.json(catalog());
}));
app.delete('/api/cartons/:id', requireAdmin, wrap((req, res) => {
  db.prepare('DELETE FROM cartons WHERE id=?').run(Number(req.params.id));
  res.json(catalog());
}));

app.post('/api/boxes', requireAdmin, wrap((req, res) => {
  const b = req.body || {};
  db.prepare('INSERT INTO boxes(length,width,height) VALUES(?,?,?)').run(num(b.length, 'Length'), num(b.width, 'Width'), num(b.height, 'Height'));
  res.json(catalog());
}));
app.delete('/api/boxes/:id', requireAdmin, wrap((req, res) => {
  db.prepare('DELETE FROM boxes WHERE id=?').run(Number(req.params.id));
  res.json(catalog());
}));

app.post('/api/rules', requireAdmin, wrap((req, res) => {
  const b = req.body || {};
  db.prepare('INSERT INTO packing_rules(device,max_quantity,box_length,box_width,box_height,note,confirmed_weight) VALUES(?,?,?,?,?,?,?)')
    .run(String(b.device), Math.floor(num(b.max_quantity, 'Quantity')), num(b.box_length, 'Length'), num(b.box_width, 'Width'), num(b.box_height, 'Height'), String(b.note || '').slice(0, 200), optNum(b.confirmed_weight));
  res.json(catalog());
}));
app.delete('/api/mixed-rules/:id', requireAdmin, wrap((req, res) => {
  db.prepare('DELETE FROM mixed_rules WHERE id=?').run(Number(req.params.id));
  res.json(catalog());
}));

// Save a packing correction made in the calculator / ship screen.
// Any signed-in user may save one (they are the ones packing); admins can delete.
app.post('/api/corrections', wrap((req, res) => {
  const b = req.body || {};
  const contents = (Array.isArray(b.contents) ? b.contents : [])
    .map((c) => ({ device: String(c.device || ''), quantity: Math.floor(Number(c.quantity)) }))
    .filter((c) => c.device && c.quantity > 0);
  if (!contents.length) throw bad('Nothing to save: the package has no devices.');
  const codes = new Set(listDevices().map((d) => d.code));
  for (const c of contents) if (!codes.has(c.device)) throw bad(`Unknown device ${c.device}.`);
  const L = num(b.length, 'Length'); const W = num(b.width, 'Width'); const H = num(b.height, 'Height');
  const weight = optNum(b.weight);
  const who = req.user.username;
  const dimsTxt = `${L}×${W}×${H}`;
  if (contents.length === 1) {
    const c = contents[0];
    db.prepare('INSERT INTO packing_rules(device,max_quantity,box_length,box_width,box_height,note,confirmed_weight) VALUES(?,?,?,?,?,?,?)')
      .run(c.device, c.quantity, L, W, H, String(b.note || `Confirmed: ${c.quantity} ${c.device} fit in ${dimsTxt} (${who})`).slice(0, 200), weight);
  } else {
    const map = Object.fromEntries(contents.map((c) => [c.device, c.quantity]));
    const label = contents.map((c) => `${c.quantity} ${c.device}`).join(' + ');
    db.prepare('INSERT INTO mixed_rules(contents,box_length,box_width,box_height,note,confirmed_weight) VALUES(?,?,?,?,?,?)')
      .run(JSON.stringify(map), L, W, H, String(b.note || `Confirmed: ${label} fit in ${dimsTxt} (${who})`).slice(0, 200), weight);
  }
  res.json(catalog());
}));

// ---------- users ----------
app.get('/api/users', requireAdmin, (_req, res) => {
  res.json({
    users: db.prepare('SELECT id, username, role, active, created_at, phone, pin_failures, pin_locked_until FROM users ORDER BY username COLLATE NOCASE').all()
      .map((u) => ({ ...u, locked: u.pin_failures >= 10 || (u.pin_locked_until || 0) > Date.now() })),
    bootstrap_admin: process.env.ADMIN_USERNAME || null,
  });
});
function checkPassword(pw) {
  if (typeof pw !== 'string' || pw.length < 5) throw bad('Password must be at least 5 characters.');
  return pw;
}
function checkPhone(phone) {
  const p = String(phone || '').trim().slice(0, 30);
  if (!pinFromPhone(p)) throw bad('Enter the cell phone number (its last 4 digits are the PIN).');
  return p;
}
app.post('/api/users', requireAdmin, wrap((req, res) => {
  const b = req.body || {};
  const username = String(b.username || '').trim().replace(/\s+/g, ' ');
  if (!/^[A-Za-z0-9 ._@'-]{2,40}$/.test(username)) throw bad('Name: 2–40 letters, numbers, spaces, . _ @ \' -');
  if (process.env.ADMIN_USERNAME && username.toLowerCase() === process.env.ADMIN_USERNAME.toLowerCase()) throw bad('That name is the built-in admin.');
  const role = b.role === 'admin' ? 'admin' : 'shipper';
  let pwHash = '!'; let phone = null; let pinHash = null;
  if (role === 'admin') pwHash = hashPassword(checkPassword(b.password));
  else { phone = checkPhone(b.phone); pinHash = hashPassword(pinFromPhone(phone)); }
  try {
    db.prepare('INSERT INTO users(username,password_hash,role,active,created_at,phone,pin_hash) VALUES(?,?,?,1,?,?,?)')
      .run(username, pwHash, role, Date.now(), phone, pinHash);
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) throw bad('That name exists.');
    throw e;
  }
  res.json({ ok: true });
}));
app.put('/api/users/:id', requireAdmin, wrap((req, res) => {
  const id = Number(req.params.id);
  const u = db.prepare('SELECT * FROM users WHERE id=?').get(id);
  if (!u) throw Object.assign(new Error('Not found'), { status: 404 });
  const b = req.body || {};
  if (b.role) {
    const role = b.role === 'admin' ? 'admin' : 'shipper';
    if (role === 'admin' && (u.password_hash === '!' || !u.password_hash) && !b.password) throw bad('Set a password to make this person an admin.');
    if (role === 'shipper' && !u.pin_hash && !b.phone) throw bad('Enter a cell phone (for the PIN) to make this person staff.');
    db.prepare('UPDATE users SET role=? WHERE id=?').run(role, id);
  }
  if (b.active != null) db.prepare('UPDATE users SET active=? WHERE id=?').run(b.active ? 1 : 0, id);
  if (b.password) db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(hashPassword(checkPassword(b.password)), id);
  if (b.phone) {
    const phone = checkPhone(b.phone);
    db.prepare('UPDATE users SET phone=?, pin_hash=?, pin_failures=0, pin_locked_until=NULL WHERE id=?').run(phone, hashPassword(pinFromPhone(phone)), id);
  }
  if (b.unlock) db.prepare('UPDATE users SET pin_failures=0, pin_locked_until=NULL WHERE id=?').run(id);
  if (b.password || b.phone || b.role || b.active === false) endSessionsFor(id);
  res.json({ ok: true });
}));
app.delete('/api/users/:id', requireAdmin, wrap((req, res) => {
  const id = Number(req.params.id);
  endSessionsFor(id);
  db.prepare('DELETE FROM users WHERE id=?').run(id);
  res.json({ ok: true });
}));

app.delete('/api/rules/:id', requireAdmin, wrap((req, res) => {
  db.prepare('DELETE FROM packing_rules WHERE id=?').run(Number(req.params.id));
  res.json(catalog());
}));

// ---------- carrier accounts ----------
app.get('/api/carrier-accounts', requireAdmin, wrap(async (_req, res) => res.json(await shippo.listCarrierAccounts())));

// ---------- order intake ----------
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024, files: 12 },
  fileFilter: (_req, f, cb) => cb(null, ['application/pdf', 'image/jpeg', 'image/png', 'image/gif', 'image/webp'].includes(f.mimetype) || isSheet(f) || isOldXls(f)),
});

app.post('/api/extract', upload.array('files', 12), wrap(async (req, res) => {
  const pasted = String(req.body?.text || '').slice(0, 50_000);
  const uploads = req.files || [];
  if (!pasted.trim() && !uploads.length) throw bad('Paste an order or attach files first.');
  // Spreadsheets are turned into text and read like a pasted order.
  const sheetWarnings = [];
  const sheetTexts = [];
  for (const f of uploads) {
    if (isOldXls(f)) sheetWarnings.push(`${f.originalname}: old Excel format (.xls). Open it and use File → Save As → Excel Workbook (.xlsx), then add that file.`);
    else if (isSheet(f)) {
      try { sheetTexts.push(sheetToText(f)); } catch (e) { sheetWarnings.push(e.message); }
    }
  }
  // A look at each spreadsheet as it is (visible tabs, non-empty rows), to check the order against.
  const sheetPreviews = [];
  for (const f of uploads.filter((x) => isSheet(x) && !isOldXls(x))) {
    try {
      const tabs = readSheetTabs(f).map((t) => ({
        name: String(t.name || '').slice(0, 60),
        rows: (t.rows || []).map((r) => (r || []).slice(0, 15).map((v) => String(v ?? '').slice(0, 80)))
          .filter((r) => r.some((v) => v.trim())).slice(0, 80),
      })).filter((t) => t.rows.length).slice(0, 8);
      if (tabs.length) sheetPreviews.push({ file: f.originalname, tabs });
    } catch { /* already warned above */ }
  }
  const files = uploads.filter((f) => !isSheet(f) && !isOldXls(f));
  const text = [pasted, ...sheetTexts].filter((t) => t.trim()).join('\n\n').slice(0, 80_000);
  if (!text.trim() && !files.length) throw bad(sheetWarnings[0] || 'Nothing could be read from those files.');
  const devices = listDevices();
  // Read the text layer of PDFs so labeled orders work even without AI.
  const pdfTexts = [];
  for (const f of files.filter((x) => x.mimetype === 'application/pdf')) {
    try {
      const pdf = await getDocumentProxy(new Uint8Array(f.buffer));
      const { text: t } = await extractText(pdf, { mergePages: true });
      if (t?.trim()) pdfTexts.push(t);
    } catch (e) { console.warn('PDF text extraction failed:', e.message); }
  }
  const allText = [text, ...pdfTexts].filter((t) => t && t.trim()).join('\n');
  const local = allText ? parseLabeled(allText, devices) : null;
  let ai = null;
  let aiError = null;
  if (aiAvailable()) {
    try { ai = await extractWithAI(text, files, devices); } catch (e) { aiError = e.message; console.error('AI extraction failed', e); }
  } else if (files.some((f) => f.mimetype !== 'application/pdf') || (files.length && !pdfTexts.length)) {
    aiError = 'AI reading is not set up (ANTHROPIC_API_KEY), so photos/screenshots can’t be read. Type the details in.';
  }
  const hasImages = files.some((f) => f.mimetype !== 'application/pdf') || (files.length > 0 && !pdfTexts.length);
  const result = finalize({ local, ai, text: allText, hadFiles: hasImages, devices });
  if (aiError) result.warnings.unshift(aiError);
  result.warnings.unshift(...sheetWarnings);
  result.sheet_previews = sheetPreviews;
  db.prepare('INSERT INTO orders(created_at, order_number, raw_text, extraction, recipient, items) VALUES(?,?,?,?,?,?)')
    .run(Date.now(), result.order_number, allText.slice(0, 50_000), JSON.stringify({ ai, local }), JSON.stringify(result.recipient), JSON.stringify(result.items));
  res.json(result);
}));

// ---------- device list (own module: src/devicelist.js) ----------
app.use('/api', deviceListRouter);
app.use('/api', deviceLogRouter);
app.use('/api', prefixRouter);
app.use('/api', rmaRouter);

// ---------- packing ----------
app.post('/api/pack', wrap((req, res) => {
  const items = cleanItems(req.body?.items).filter((i) => i.device && i.quantity);
  const settings = { box_tare_lb: getSetting('box_tare_lb'), dunnage_factor: getSetting('dunnage_factor') };
  const mode = MODES.includes(req.body?.mode) ? req.body.mode : 'auto';
  res.json(suggestPackages(items, catalog(), settings, mode));
}));

// ---------- addresses ----------
app.post('/api/validate-address', wrap(async (req, res) => {
  res.json(await shippo.validateAddress(cleanAddress(req.body, { label: 'Recipient' })));
}));

// ---------- quotes / shipments ----------
/** Today in the server's time zone, as YYYY-MM-DD. */
function todayKey(t = Date.now()) {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
/** A ship date from the browser: today up to 14 days ahead. Today (or empty) is stored as null. */
function cleanShipDate(v) {
  const t = String(v || '').trim();
  if (!t) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(t) || Number.isNaN(Date.parse(`${t}T12:00:00`))) throw bad('Ship date is not a valid date.');
  const today = todayKey();
  if (t < today) throw bad('Ship date is in the past. Pick today or a later day.');
  if (t > todayKey(Date.now() + 14 * 86400_000)) throw bad('Ship date can be at most 14 days ahead.');
  return t === today ? null : t;
}
/** A stored ship date that has since passed means "today". */
const liveShipDate = (s) => (s.ship_date && s.ship_date > todayKey() ? s.ship_date : null);

async function rateInto(shipment) {
  const isReturn = shipment.kind === 'return';
  const where = { from: shipment.sender, to: shipment.recipient, isReturn };
  if (needsCustoms(shipment.sender, shipment.recipient) && !shipment.customs) {
    throw bad('This shipment crosses a border. Fill in the Customs section on New shipment, then compare rates again.');
  }
  const customs = needsCustoms(shipment.sender, shipment.recipient) ? shipment.customs : null;
  const r = await shippo.rateShipment({
    customs: customs ? shippoCustoms(customs, where) : null,
    shipDate: liveShipDate(shipment),
    from: shipment.sender,
    to: shipment.recipient,
    returnTo: shipment.return_address,
    parcels: shipment.parcels,
    reference: shipment.reference || shipment.order_number,
    isReturn: shipment.kind === 'return',
  });
  return updateShipment(shipment.id, {
    shippo_shipment_id: r.shipment_id, rates: r.rates, rated_at: Date.now(), ship_date: liveShipDate(shipment),
    notes: [...customsWarnings(customs, where), ...r.messages].join('\n') || null,
    test_mode: shippo.isTestMode() ? 1 : 0,
  });
}

app.post('/api/rates', wrap(async (req, res) => {
  const b = req.body || {};
  const { from, returnTo } = chooseFrom(b);
  needPhone(from);
  const recipient = cleanAddress(b.recipient, { label: 'Recipient' });
  const customs = cleanCustoms(b.customs, { from, to: recipient, isReturn: false });
  const s = insertShipment({
    status: 'quote', kind: 'outbound',
    order_number: String(b.order_number || '').slice(0, 60),
    reference: String(b.reference || '').slice(0, 60),
    recipient, customs,
    sender: from, return_address: returnTo,
    parcels: cleanParcels(b.parcels),
    items: cleanItems(b.items),
    device_list: cleanDeviceList(b.device_list),
    ship_date: cleanShipDate(b.ship_date),
    test_mode: shippo.isTestMode() ? 1 : 0,
    created_by: req.user.username,
  });
  try {
    res.json(await rateInto(s));
  } catch (e) {
    updateShipment(s.id, { status: 'error', notes: e.message });
    throw e;
  }
}));

app.post('/api/shipments/:id/rerate', wrap(async (req, res) => {
  const s = getShipment(Number(req.params.id));
  if (!s) throw Object.assign(new Error('Not found'), { status: 404 });
  if (s.status === 'purchased') throw bad('Already purchased.');
  const patch = {};
  if (req.body?.parcels) patch.parcels = cleanParcels(req.body.parcels);
  if (req.body?.recipient) patch.recipient = cleanAddress(req.body.recipient, { label: 'Recipient' });
  if (req.body && 'ship_date' in req.body) patch.ship_date = cleanShipDate(req.body.ship_date);
  // Keep the ship-from chosen for this shipment (default, Douglassville or another address).
  if (s.kind === 'outbound') {
    const from = currentSaved(s.sender || addresses().from);
    Object.assign(patch, { sender: from, return_address: from });
  } else if (s.sender) {
    const from = currentSaved(s.sender);
    Object.assign(patch, { sender: from, return_address: from });
  }
  needPhone(patch.sender || s.sender);
  if (req.body && 'customs' in req.body) {
    patch.customs = cleanCustoms(req.body.customs, { from: patch.sender || s.sender, to: patch.recipient || s.recipient, isReturn: s.kind === 'return' });
  }
  patch.status = 'quote';
  res.json(await rateInto(updateShipment(s.id, patch)));
}));

const RATE_MAX_AGE_MS = 6 * 3600_000;

app.post('/api/shipments/:id/buy', wrap(async (req, res) => {
  let s = getShipment(Number(req.params.id));
  if (!s) throw Object.assign(new Error('Not found'), { status: 404 });
  if (s.status === 'purchased') throw bad('This shipment already has a label.');
  let rate = (s.rates || []).find((r) => r.object_id === req.body?.rate_id);
  if (!rate) throw bad('Pick a rate first.');
  needPhone(s.sender);

  // Physical verification is mandatory before any label purchase.
  const v = req.body?.verification || {};
  const missingChecks = [
    !v.weight_verified && 'weighed every package on a scale',
    !v.dimensions_verified && 'measured every package',
    !v.battery_verified && 'checked battery shipping rules',
  ].filter(Boolean);
  if (missingChecks.length) throw bad(`Before buying, confirm you have: ${missingChecks.join(', ')}.`);

  // Live postage is off until an admin enables it, which needs a successful test label first.
  if (!shippo.isTestMode() && !getSetting('live_purchases_enabled')) {
    throw bad('Live postage is switched off. An admin can enable it in Settings after a successful test label.');
  }
  // Saved quotes go stale: re-rate and buy the same carrier service.
  if (!s.rated_at || Date.now() - s.rated_at > RATE_MAX_AGE_MS) {
    const wanted = rate;
    s = await rateInto(s);
    rate = s.rates.find((r) => r.service_token === wanted.service_token && r.carrier_account === wanted.carrier_account);
    if (!rate) throw bad(`${wanted.carrier} ${wanted.service} is no longer offered for this shipment. Choose another rate.`);
    if (Number(rate.amount) > Number(wanted.amount) * 1.02 && !req.body?.accept_new_price) {
      return res.status(409).json({ error: `Price changed from $${wanted.amount} to $${rate.amount}. Confirm to buy at the new price.`, shipment: s, rate_id: rate.object_id });
    }
  }
  const labelType = getSetting('label_file_type') || 'PDF_4x6';
  const t = await shippo.purchaseRate(rate.object_id, labelType);
  s = updateShipment(s.id, {
    status: 'purchased', purchased_at: Date.now(),
    selected_rate: {
      ...rate, label_urls: t.label_urls, tracking_numbers: t.tracking_numbers,
      commercial_invoice_url: t.commercial_invoice_url || null,
      expected_delivery: arrivalDate(rate.estimated_days, liveShipDate(s) ? new Date(`${liveShipDate(s)}T12:00:00`).getTime() : Date.now())?.getTime() ?? null,
    },
    shippo_transaction_id: t.transaction_id, carrier: rate.carrier, service: rate.service,
    amount: rate.amount, currency: rate.currency,
    service_fee: Math.round(serviceFeePerPackage() * Math.max(1, (s.parcels || []).length) * 100) / 100,
    tracking_number: t.tracking_number, tracking_url: t.tracking_url, label_url: t.label_url,
    label_file_type: labelType, tracking_status: 'PRE_TRANSIT', tracking_updated_at: Date.now(),
    verification: { weight_verified: true, dimensions_verified: true, battery_verified: true, by: req.user.username, at: Date.now() },
  });
  rememberCustomer(s.recipient, req.user.username);
  logShipmentDevices(s, req.user.username, 'label_bought');
  res.json(s);
}));

app.post('/api/shipments/:id/return', wrap(async (req, res) => {
  const orig = getShipment(Number(req.params.id));
  if (!orig) throw Object.assign(new Error('Not found'), { status: 404 });
  const { physical } = addresses();
  needPhone(physical);
  const customer = req.body?.recipient ? cleanAddress(req.body.recipient, { label: 'Customer' }) : orig.recipient;
  // Across a border: reuse the outbound declaration, now as returned goods.
  let customs = null;
  if (needsCustoms(physical, customer)) {
    if (!orig.customs) throw bad('This return crosses a border and needs customs details. Use New shipment → Return label and fill in Customs.');
    customs = cleanCustoms({ ...orig.customs, contents_type: 'RETURN_MERCHANDISE' }, { from: physical, to: customer, isReturn: true });
  }
  // Shippo return labels: keep address_from = our address, address_to = customer,
  // and set extra.is_return; the carrier label is produced customer → us.
  const s = insertShipment({
    status: 'quote', kind: 'return',
    order_number: orig.order_number, reference: `RETURN ${orig.order_number || orig.id}`.slice(0, 35),
    recipient: customer, customs,
    sender: physical, return_address: physical,
    parcels: req.body?.parcels ? cleanParcels(req.body.parcels) : orig.parcels,
    items: orig.items, related_shipment_id: orig.id,
    ship_date: cleanShipDate(req.body?.ship_date),
    test_mode: shippo.isTestMode() ? 1 : 0,
    created_by: req.user.username,
  });
  try {
    res.json(await rateInto(s));
  } catch (e) {
    updateShipment(s.id, { status: 'error', notes: e.message });
    throw e;
  }
}));

app.post('/api/returns', wrap(async (req, res) => {
  // Return label without an original shipment in history.
  const { from: physical } = chooseFrom(req.body || {}, { isReturn: true });
  needPhone(physical);
  const customer = cleanAddress(req.body?.recipient, { label: 'Customer' });
  const customs = cleanCustoms(req.body?.customs, { from: physical, to: customer, isReturn: true });
  const s = insertShipment({
    status: 'quote', kind: 'return',
    order_number: String(req.body?.order_number || '').slice(0, 60),
    reference: `RETURN ${req.body?.order_number || ''}`.trim().slice(0, 35),
    recipient: customer, customs,
    sender: physical, return_address: physical,
    parcels: cleanParcels(req.body?.parcels), items: cleanItems(req.body?.items),
    device_list: cleanDeviceList(req.body?.device_list),
    ship_date: cleanShipDate(req.body?.ship_date),
    test_mode: shippo.isTestMode() ? 1 : 0,
    created_by: req.user.username,
  });
  try {
    res.json(await rateInto(s));
  } catch (e) {
    updateShipment(s.id, { status: 'error', notes: e.message });
    throw e;
  }
}));

// Device log: the devices that went out (or came back off) with a label.
function logShipmentDevices(s, user, action) {
  const l = s.device_list;
  if (!l?.rows?.length) return;
  logDevices({ user, source: 'label', refId: s.id, wo: s.order_number || l.wo, customer: labelCustomer(s), action, columns: l.columns, rows: l.rows });
}

app.post('/api/shipments/:id/void', wrap(async (req, res) => {
  const s = getShipment(Number(req.params.id));
  if (!s?.shippo_transaction_id) throw bad('No purchased label to void.');
  const r = await shippo.refundLabel(s.shippo_transaction_id);
  logShipmentDevices(s, req.user.username, 'label_voided');
  res.json(updateShipment(s.id, { status: 'voided', notes: `Refund ${r.status || 'requested'}` }));
}));

async function refreshTracking(s) {
  const t = await shippo.getTracking(s.carrier, s.tracking_number);
  const ms = (v) => (v ? new Date(v).getTime() || null : null);
  const patch = { tracking_status: t.status, tracking_updated_at: Date.now(), tracking_eta: ms(t.eta) };
  const first = firstScan(t.history, t.status, t.date);
  if (first) patch.shipped_at = first;
  if (t.status === 'DELIVERED') patch.delivered_at = ms(t.date) || Date.now();
  return { shipment: updateShipment(s.id, patch), tracking: t };
}

// Refresh tracking for labels still on their way (last 45 days) about once a
// day each. Shippo charges 2¢ per tracking check, so this stays light: a
// package is looked up only if its last check is 20+ hours old. "Delayed" is
// worked out from the due date, so it shows up on time even between checks.
// Labels not scanned yet (PRE_TRANSIT) are checked every 4 hours instead, so
// the first pickup scan shows the same day. With the Shippo webhook set up
// (below), updates arrive as they happen. Track always gives a live status.
async function refreshOpenTracking() {
  if (!shippo.shippoKey()) return;
  const rows = db.prepare(`SELECT id FROM shipments WHERE status='purchased' AND tracking_number IS NOT NULL
    AND COALESCE(tracking_status,'') NOT IN ('DELIVERED','RETURNED','FAILURE')
    AND created_at > ? AND (COALESCE(tracking_updated_at,0) < ?
      OR (COALESCE(tracking_status,'') IN ('','PRE_TRANSIT','UNKNOWN') AND COALESCE(tracking_updated_at,0) < ?))
    ORDER BY tracking_updated_at LIMIT 60`)
    .all(Date.now() - 45 * 86400_000, Date.now() - 20 * 3600_000, Date.now() - 4 * 3600_000);
  for (const { id } of rows) {
    try { await refreshTracking(getShipment(id)); } catch (e) { console.warn(`tracking refresh #${id}: ${e.message}`); }
  }
}
setInterval(() => refreshOpenTracking().catch(() => {}), 3600_000).unref();
setTimeout(() => refreshOpenTracking().catch(() => {}), 60_000).unref();

// "Clear delay": the package is fine (e.g. shipped a day after the label was made).
app.post('/api/shipments/:id/clear-delay', wrap((req, res) => {
  const s = getShipment(Number(req.params.id));
  if (!s) throw Object.assign(new Error('Not found'), { status: 404 });
  res.json(updateShipment(s.id, { delay_cleared_at: req.body?.undo ? null : Date.now() }));
}));

app.post('/api/shipments/:id/track', wrap(async (req, res) => {
  const s = getShipment(Number(req.params.id));
  if (!s?.tracking_number) throw bad('No tracking number.');
  const { shipment: updated, tracking: t } = await refreshTracking(s);
  res.json({ shipment: updated, tracking: t });
}));

app.get('/api/home', wrap((_req, res) => {
  // Day/week/month boundaries in the server's time zone (TZ=America/New_York on Render).
  const d = new Date(); d.setHours(0, 0, 0, 0);
  const startToday = d.getTime();
  const m = new Date(d); m.setDate(1);
  res.json(homeStats({ startToday, startWeek: Date.now() - 7 * 86400_000, startMonth: m.getTime() }));
}));

app.get('/api/shipments', wrap((req, res) => {
  res.json(searchShipments({ status: req.query.status ? String(req.query.status) : undefined, q: req.query.q ? String(req.query.q) : undefined }));
}));
app.get('/api/shipments/:id', wrap((req, res) => {
  const s = getShipment(Number(req.params.id));
  if (!s) throw Object.assign(new Error('Not found'), { status: 404 });
  res.json(s);
}));
app.delete('/api/shipments/:id', wrap((req, res) => {
  const s = getShipment(Number(req.params.id));
  if (!s) throw Object.assign(new Error('Not found'), { status: 404 });
  if (s.status === 'purchased') throw bad('Purchased shipments are kept for history. Void the label instead.');
  if (s.status === 'voided') logShipmentDevices(s, req.user.username, 'label_deleted');
  db.prepare('DELETE FROM shipments WHERE id=?').run(s.id);
  res.json({ ok: true });
}));

// ---------- customers (address book) ----------
const CUSTOMER_FIELDS = ['name', 'company', 'street1', 'street2', 'city', 'state', 'zip', 'country', 'phone', 'email', 'notes'];
function cleanCustomer(b) {
  const o = {};
  for (const f of CUSTOMER_FIELDS) o[f] = String(b?.[f] ?? '').trim().slice(0, f === 'notes' ? 500 : 100);
  o.country = o.country.toUpperCase();
  o.state = o.state.length === 2 ? o.state.toUpperCase() : o.state;
  if (!o.name && !o.company) throw bad('Enter a name or a company.');
  return o;
}
const norm = (v) => String(v || '').toLowerCase().replace(/[^a-z0-9]/g, '');
function findSameCustomer(c) {
  return db.prepare('SELECT * FROM customers').all().find((x) =>
    norm(x.name) === norm(c.name) && norm(x.company) === norm(c.company)
    && norm(x.street1) === norm(c.street1) && norm(x.zip).slice(0, 5) === norm(c.zip).slice(0, 5));
}
/** Saves a shipment's customer to the address book (or bumps last used). */
function rememberCustomer(addr, user) {
  try {
    if (!addr || (!addr.name && !addr.company) || !addr.street1) return;
    const c = cleanCustomer(addr);
    const same = findSameCustomer(c);
    const now = Date.now();
    if (same) {
      db.prepare('UPDATE customers SET last_used_at=?, phone=COALESCE(NULLIF(?,\'\'),phone), email=COALESCE(NULLIF(?,\'\'),email) WHERE id=?')
        .run(now, c.phone, c.email, same.id);
    } else {
      db.prepare(`INSERT INTO customers(created_at,updated_at,last_used_at,created_by,${CUSTOMER_FIELDS.join(',')}) VALUES(?,?,?,?,${CUSTOMER_FIELDS.map(() => '?').join(',')})`)
        .run(now, now, now, user, ...CUSTOMER_FIELDS.map((f) => c[f]));
    }
  } catch (e) { console.warn('remember customer:', e.message); }
}
// A customer's shipments: a company matches by company name (all its locations);
// a person with no company matches by name + full street address + ZIP.
function customerKeys(a) {
  if (norm(a.company)) return [`c:${norm(a.company)}`];
  if (norm(a.street1) && norm(a.zip)) return [`a:${norm(a.name)}|${norm(a.street1)}|${norm(a.street2)}|${norm(a.zip).slice(0, 5)}`];
  return [];
}
function shipmentIndex() {
  const idx = new Map();
  for (const r of db.prepare("SELECT id, recipient FROM shipments WHERE status IN ('purchased','voided') ORDER BY COALESCE(purchased_at, created_at) DESC").all()) {
    let a = {};
    try { a = JSON.parse(r.recipient || '{}'); } catch { /* skip */ }
    for (const k of customerKeys(a)) { if (!idx.has(k)) idx.set(k, []); idx.get(k).push(r.id); }
  }
  return idx;
}
function customerShipmentIds(c, idx) {
  const ids = new Set();
  for (const k of customerKeys(c)) for (const id of idx.get(k) || []) ids.add(id);
  return [...ids];
}
app.get('/api/customers/:id/shipments', wrap((req, res) => {
  const c = db.prepare('SELECT * FROM customers WHERE id=?').get(Number(req.params.id));
  if (!c) throw Object.assign(new Error('Not found'), { status: 404 });
  const ids = customerShipmentIds(c, shipmentIndex());
  res.json(ids.map((id) => getShipment(id)).filter(Boolean)
    .sort((a, b) => (b.purchased_at || b.created_at) - (a.purchased_at || a.created_at)).slice(0, 300));
}));

app.get('/api/customers', wrap((req, res) => {
  const q = String(req.query.q || '').trim();
  const like = `%${q}%`;
  const rows = q
    ? db.prepare(`SELECT * FROM customers WHERE name LIKE ? OR company LIKE ? OR city LIKE ? OR email LIKE ? OR phone LIKE ? OR zip LIKE ?
        ORDER BY COALESCE(last_used_at, updated_at) DESC LIMIT 50`).all(like, like, like, like, like, like)
    : db.prepare('SELECT * FROM customers ORDER BY COALESCE(company, name) COLLATE NOCASE LIMIT 1000').all();
  if (req.query.counts) {
    const idx = shipmentIndex();
    for (const c of rows) c.shipment_count = customerShipmentIds(c, idx).length;
  }
  res.json(rows);
}));
app.post('/api/customers', wrap((req, res) => {
  const c = cleanCustomer(req.body);
  const same = findSameCustomer(c);
  if (same && !req.body?.force) return res.status(409).json({ error: `${same.company || same.name} at this address is already saved.`, customer: same });
  const now = Date.now();
  const r = db.prepare(`INSERT INTO customers(created_at,updated_at,created_by,${CUSTOMER_FIELDS.join(',')}) VALUES(?,?,?,${CUSTOMER_FIELDS.map(() => '?').join(',')})`)
    .run(now, now, req.user.username, ...CUSTOMER_FIELDS.map((f) => c[f]));
  res.json(db.prepare('SELECT * FROM customers WHERE id=?').get(Number(r.lastInsertRowid)));
}));
app.put('/api/customers/:id', wrap((req, res) => {
  const id = Number(req.params.id);
  const c = cleanCustomer(req.body);
  const r = db.prepare(`UPDATE customers SET updated_at=?, ${CUSTOMER_FIELDS.map((f) => `${f}=?`).join(',')} WHERE id=?`)
    .run(Date.now(), ...CUSTOMER_FIELDS.map((f) => c[f]), id);
  if (!r.changes) throw Object.assign(new Error('Customer not found.'), { status: 404 });
  res.json(db.prepare('SELECT * FROM customers WHERE id=?').get(id));
}));
app.delete('/api/customers/:id', wrap((req, res) => {
  db.prepare('DELETE FROM customers WHERE id=?').run(Number(req.params.id));
  res.json({ ok: true });
}));

// ---------- label download, named "<order #> - label" ----------
// Shippo's label links are on another site, where a browser ignores our file
// name, so the server fetches the label and hands it over as a named download.
function labelFileBase(s) {
  const r = s.recipient || {};
  const base = String(s.order_number || r.company || r.name || `shipment ${s.id}`)
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').replace(/\s+/g, ' ').trim().slice(0, 80);
  return `${base} - ${s.kind === 'return' ? 'return label' : 'label'}`;
}
// All of a shipment's labels as ONE file (one page per box): PDF labels are
// merged, PNG labels are placed on 4×6 PDF pages, ZPL labels are joined.
// ?view=1 opens it in the browser to print; otherwise it downloads.
async function fetchLabel(u) {
  const url = new URL(u);
  if (url.protocol !== 'https:' || !/(^|\.)(goshippo\.com|amazonaws\.com)$/i.test(url.hostname)) throw bad('Unexpected label location.');
  const r = await fetch(url, { redirect: 'follow' });
  if (!r.ok) throw Object.assign(new Error(`Could not fetch the label from Shippo (${r.status}).`), { status: 502 });
  return { type: r.headers.get('content-type') || '', bytes: new Uint8Array(await r.arrayBuffer()) };
}
const looksPdf = (b) => b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46; // %PDF
const looksPng = (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
app.get('/api/shipments/:id/label', wrap(async (req, res) => {
  const s = getShipment(Number(req.params.id));
  if (!s) throw Object.assign(new Error('Not found'), { status: 404 });
  const urls = s.selected_rate?.label_urls?.length ? s.selected_rate.label_urls : [s.label_url].filter(Boolean);
  if (!urls.length) throw bad('This shipment has no label.');
  const files = await Promise.all(urls.map(fetchLabel));
  let body, type, ext;
  if (files.every((f) => looksPdf(f.bytes) || looksPng(f.bytes))) {
    const out = await PDFDocument.create();
    for (const f of files) {
      if (looksPdf(f.bytes)) {
        const src = await PDFDocument.load(f.bytes, { ignoreEncryption: true });
        for (const pg of await out.copyPages(src, src.getPageIndices())) out.addPage(pg);
      } else {
        const img = await out.embedPng(f.bytes);
        const page = out.addPage([288, 432]); // 4×6 in at 72 pt/in
        const scale = Math.min(288 / img.width, 432 / img.height);
        page.drawImage(img, { x: (288 - img.width * scale) / 2, y: (432 - img.height * scale) / 2, width: img.width * scale, height: img.height * scale });
      }
    }
    out.setTitle(labelFileBase(s));
    body = Buffer.from(files.length === 1 && looksPdf(files[0].bytes) ? files[0].bytes : await out.save());
    type = 'application/pdf'; ext = 'pdf';
  } else { // ZPL (thermal printer code): one file, labels one after another
    body = Buffer.concat(files.map((f) => Buffer.from(f.bytes)));
    type = 'application/octet-stream'; ext = 'zpl';
  }
  const name = `${labelFileBase(s)}.${ext}`;
  if (req.query.view && type === 'application/pdf') res.set('Content-Disposition', `inline; filename="${name.replace(/"/g, '')}"`);
  else res.attachment(name);
  res.removeHeader('Content-Security-Policy'); // a PDF, not a page: let the browser's PDF viewer run
  res.type(type).set('Cache-Control', 'private, no-store').send(body);
}));

// ---------- drafts (auto-saved, unfinished shipments) ----------
const draftRow = (r) => r && { ...r, data: JSON.parse(r.data) };
const draftTitle = (d) => {
  const r = d.recipient || {};
  const who = r.name || r.company || (d.order_number ? `Order ${d.order_number}` : 'No name yet');
  return `${d.kind === 'return' ? 'Return · ' : ''}${who}`.slice(0, 120);
};
function cleanDraft(b) {
  const d = b && typeof b === 'object' ? b : {};
  return {
    kind: d.kind === 'return' ? 'return' : 'outbound',
    order_text: String(d.order_text || '').slice(0, 50000),
    order_number: String(d.order_number || '').slice(0, 200),
    recipient: d.recipient && typeof d.recipient === 'object' ? d.recipient : {},
    items: Array.isArray(d.items) ? d.items.slice(0, 50) : [],
    packages: Array.isArray(d.packages) ? d.packages.slice(0, 50) : [],
    mode: String(d.mode || 'auto'),
    shipment_id: Number.isInteger(d.shipment_id) ? d.shipment_id : null,
    ship_from: d.ship_from && typeof d.ship_from === 'object' && !Array.isArray(d.ship_from) ? d.ship_from : null,
    device_list: cleanDeviceList(d.device_list),
    customs: d.customs && typeof d.customs === 'object' && !Array.isArray(d.customs) ? d.customs : null,
  };
}
app.get('/api/drafts', wrap((_req, res) => {
  res.json(db.prepare('SELECT * FROM drafts ORDER BY updated_at DESC LIMIT 200').all().map(draftRow));
}));
app.post('/api/drafts', wrap((req, res) => {
  const d = cleanDraft(req.body); const now = Date.now();
  const r = db.prepare('INSERT INTO drafts(created_at,updated_at,created_by,updated_by,title,data) VALUES(?,?,?,?,?,?)')
    .run(now, now, req.user.username, req.user.username, draftTitle(d), JSON.stringify(d));
  res.json(draftRow(db.prepare('SELECT * FROM drafts WHERE id=?').get(Number(r.lastInsertRowid))));
}));
app.put('/api/drafts/:id', wrap((req, res) => {
  const id = Number(req.params.id);
  const d = cleanDraft(req.body);
  const r = db.prepare('UPDATE drafts SET updated_at=?, updated_by=?, title=?, data=? WHERE id=?')
    .run(Date.now(), req.user.username, draftTitle(d), JSON.stringify(d), id);
  if (!r.changes) throw Object.assign(new Error('Draft not found (it may have been finished or deleted).'), { status: 404 });
  res.json(draftRow(db.prepare('SELECT * FROM drafts WHERE id=?').get(id)));
}));
app.delete('/api/drafts/:id', wrap((req, res) => {
  db.prepare('DELETE FROM drafts WHERE id=?').run(Number(req.params.id));
  res.json({ ok: true });
}));

app.get('/api/shipments.csv', wrap((_req, res) => {
  const rows = searchShipments({ limit: 500 });
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [['id', 'created', 'status', 'kind', 'order', 'recipient', 'city', 'state', 'carrier', 'service', 'amount', 'tracking', 'test'].join(',')];
  for (const s of rows) {
    lines.push([s.id, new Date(s.created_at).toISOString(), s.status, s.kind, s.order_number, s.recipient?.name, s.recipient?.city, s.recipient?.state,
      s.carrier, s.service, s.amount, s.tracking_number, s.test_mode ? 'yes' : 'no'].map(esc).join(','));
  }
  res.type('text/csv').attachment('shipments.csv').send(lines.join('\n'));
}));

app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));
app.use((err, _req, res, _next) => {
  if (err instanceof multer.MulterError) return res.status(400).json({ error: `Upload error: ${err.message}` });
  console.error(err);
  res.status(500).json({ error: 'Server error' });
});

const PORT = Number(process.env.PORT || 3000);
app.listen(PORT, () => {
  console.log(`BeWhere Shipping Center on :${PORT} — Shippo ${shippo.shippoKey() ? (shippo.isTestMode() ? 'TEST' : 'LIVE') : 'NOT CONFIGURED'} mode, AI ${aiAvailable() ? 'on' : 'off'}`);
});
