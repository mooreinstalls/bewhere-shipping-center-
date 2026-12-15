// Device list module: turns the device export from the BeWhere portal into the
// small file used to assign devices to a customer account.
// Mounted at /api (behind sign-in) by server.js.
import express from 'express';
import multer from 'multer';
import { isSheet, isOldXls, readSheetTabs } from './sheet.js';
import { makeXlsx } from './xlsxwrite.js';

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

deviceListRouter.post('/device-list', sheetUpload.single('file'), wrap((req, res) => {
  const list = buildDeviceList(req.file);
  const wo = cleanWo(req.body?.wo);
  if (req.query.format !== 'xlsx') return res.json({ ...list, wo });
  if (!wo) throw bad('Enter the work order number first.');
  const buf = makeXlsx([list.columns, ...list.rows], {
    sheetName: 'ag-grid', widths: list.columns.map((c) => (c === 'Serial Number' ? 24 : c === 'SIM' ? 24 : c === 'ID' ? 20 : 26)),
  });
  const name = `${wo} - Devices.xlsx`;
  res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.set('Content-Disposition', `attachment; filename="${name.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`);
  res.set('Cache-Control', 'no-store');
  res.send(buf);
}));
