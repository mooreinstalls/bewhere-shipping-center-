// Serial prefixes (Settings → Serial prefixes): the list of what the start of a
// BeWhere serial means. Stored as one setting; the lookup lives in
// public/prefixes.js so the browser and server use the same rules.
import express from 'express';
import { getSetting, setSetting } from './db.js';
import { requireAdmin } from './auth.js';
import { DEFAULT_PREFIXES } from '../public/prefixes.js';

export const prefixRouter = express.Router();
const bad = (msg) => Object.assign(new Error(msg), { status: 400 });

export const serialPrefixes = () => getSetting('serial_prefixes') || DEFAULT_PREFIXES;

export function cleanPrefixes(v) {
  if (!Array.isArray(v)) throw bad('Send the list of prefixes.');
  const seen = new Set(); const out = [];
  for (const p of v.slice(0, 200)) {
    const prefix = String(p?.prefix || '').trim().toUpperCase();
    const meaning = String(p?.meaning || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 60);
    if (!prefix && !meaning) continue;
    if (!/^[A-Z0-9-]{2,12}$/.test(prefix)) throw bad(`"${prefix || '(empty)'}" is not a prefix: use 2 to 12 letters or digits.`);
    if (!meaning) throw bad(`Say what ${prefix} means.`);
    if (seen.has(prefix)) throw bad(`${prefix} is listed twice.`);
    seen.add(prefix); out.push({ prefix, meaning });
  }
  return out.sort((a, b) => a.prefix.localeCompare(b.prefix));
}

prefixRouter.get('/serial-prefixes', (_req, res) => res.json(serialPrefixes()));
prefixRouter.put('/serial-prefixes', requireAdmin, (req, res) => {
  try {
    const list = cleanPrefixes(req.body?.prefixes);
    setSetting('serial_prefixes', list);
    res.json(list);
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});
