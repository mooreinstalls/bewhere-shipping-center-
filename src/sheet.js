// Turns an uploaded spreadsheet (.xlsx or .csv) into plain text, one row per
// line with cells separated by tabs, so the order reader can use it like
// pasted text. Only reads cell values: no formulas are run, no macros, and
// nothing is written to disk.
import { unzipSync, strFromU8 } from 'fflate';
import { fieldForLabel, isDeviceHeading, isQtyHeading } from './extract.js';

const MAX_UNZIPPED = 40 * 1024 * 1024; // guard against "zip bombs"
const MAX_CHARS = 50_000;
const MAX_ROWS_PER_SHEET = 2000;

export const SHEET_TYPES = new Set([
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'text/csv', 'application/csv', 'text/comma-separated-values',
]);

/** Is this upload a spreadsheet we can read? (Browsers do not always send a type.) */
export function isSheet(f) {
  return SHEET_TYPES.has(f.mimetype) || /\.(xlsx|csv)$/i.test(f.originalname || '');
}
export function isOldXls(f) {
  return f.mimetype === 'application/vnd.ms-excel' && !/\.csv$/i.test(f.originalname || '') || /\.xls$/i.test(f.originalname || '');
}

const decode = (s) => s
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => safeChar(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => safeChar(Number(d)))
  .replace(/&amp;/g, '&');
const safeChar = (n) => (n > 0 && n < 0x110000 ? String.fromCodePoint(n) : '');
/** All the text inside <t> elements (rich text has several runs). */
const textOf = (xml) => [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => decode(m[1])).join('');

/** "AB12" → column index 27 (0-based). */
function colIndex(ref) {
  const letters = /^([A-Z]+)/.exec(ref || '')?.[1];
  if (!letters) return null;
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function xlsxToText(buffer) {
  let total = 0;
  const files = unzipSync(new Uint8Array(buffer), {
    filter: (f) => {
      const want = f.name === 'xl/workbook.xml' || f.name === 'xl/_rels/workbook.xml.rels'
        || f.name === 'xl/sharedStrings.xml' || /^xl\/worksheets\/sheet\d+\.xml$/.test(f.name);
      if (!want) return false;
      total += f.originalSize;
      if (total > MAX_UNZIPPED) throw new Error('This spreadsheet is too large to read.');
      return true;
    },
  });
  const read = (name) => (files[name] ? strFromU8(files[name]) : '');

  const shared = [...read('xl/sharedStrings.xml').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => textOf(m[1]));

  // Sheet names in workbook order, mapped to their files.
  const rels = Object.fromEntries([...read('xl/_rels/workbook.xml.rels').matchAll(/<Relationship\b[^>]*>/g)].map((m) => [
    /\bId="([^"]+)"/.exec(m[0])?.[1], /\bTarget="([^"]+)"/.exec(m[0])?.[1],
  ]));
  let sheets = [...read('xl/workbook.xml').matchAll(/<sheet\b[^>]*>/g)].map((m) => {
    const name = decode(/\bname="([^"]*)"/.exec(m[0])?.[1] || '');
    const rid = /\br:id="([^"]+)"/.exec(m[0])?.[1];
    const target = String(rels[rid] || '').replace(/^\/?(xl\/)?/, 'xl/');
    return { name, file: target };
  }).filter((s) => files[s.file]);
  if (!sheets.length) sheets = Object.keys(files).filter((n) => n.startsWith('xl/worksheets/')).sort().map((file, i) => ({ name: `Sheet ${i + 1}`, file }));

  const out = [];
  for (const sh of sheets) {
    const xml = read(sh.file);
    const lines = [];
    for (const rowM of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      if (lines.length >= MAX_ROWS_PER_SHEET) break;
      const cells = [];
      for (const c of rowM[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const attrs = c[1];
        const body = c[2] || '';
        const type = /\bt="([^"]+)"/.exec(attrs)?.[1];
        const v = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
        let val = '';
        if (type === 's') val = shared[Number(v)] ?? '';
        else if (type === 'inlineStr') val = textOf(body);
        else if (type === 'b') val = v === '1' ? 'TRUE' : 'FALSE';
        else if (v != null) val = decode(v);
        const idx = colIndex(/\br="([A-Z]+\d+)"/.exec(attrs)?.[1]) ?? cells.length;
        if (idx > 200) continue;
        cells[idx] = String(val).replace(/[\t\r\n]+/g, ' ').trim();
      }
      const row = Array.from(cells, (x) => x ?? '');
      if (row.some((x) => x)) lines.push(row);
    }
    if (lines.length) out.push(`Sheet: ${sh.name}\n${rowsToText(lines)}`);
  }
  return out.join('\n\n');
}

function csvToText(buffer) {
  const s = buffer.toString('utf8').replace(/^﻿/, '');
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) {
      if (ch === '"' && s[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') q = false; else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
      if (rows.length >= MAX_ROWS_PER_SHEET) break;
    } else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rowsToText(rows.map((r) => r.map((c) => c.replace(/[\t\r\n]+/g, ' ').trim())).filter((r) => r.some((x) => x)));
}

const isNum = (v) => /^-?\d+(\.\d+)?$/.test(String(v).trim());
const isHeading = (v) => !!(fieldForLabel(v) || isDeviceHeading(v) || isQtyHeading(v));

/**
 * Rows → lines the order reader understands:
 *  - a heading row (Name | Company | Street … or Product | Qty) followed by data
 *    rows becomes "Name: …", "Company: …" lines, and "Product (qty)" for items;
 *  - a two-cell row such as "City | Medley" becomes "City: Medley";
 *  - anything else is kept as the cells separated by spaces.
 */
function rowsToText(rows) {
  const out = [];
  let heads = null;
  for (const raw of rows) {
    const row = raw.map((c) => String(c ?? '').trim());
    const filled = row.filter(Boolean);
    const headingCount = filled.filter(isHeading).length;
    if (filled.length >= 2 && filled.every((c) => !isNum(c)) && headingCount >= 2 && headingCount >= filled.length / 2) {
      heads = row; out.push(''); continue; // a new table starts
    }
    if (heads) {
      const prodCol = heads.findIndex(isDeviceHeading);
      const qtyCol = heads.findIndex(isQtyHeading);
      const parts = [];
      row.forEach((v, i) => {
        if (!v || i === prodCol || i === qtyCol) return;
        parts.push(heads[i] ? `${heads[i]}: ${v}` : v);
      });
      if (prodCol >= 0 && row[prodCol]) parts.push(`${row[prodCol]}${qtyCol >= 0 && isNum(row[qtyCol]) ? ` (${Number(row[qtyCol])})` : ''}`);
      else if (qtyCol >= 0 && row[qtyCol]) parts.push(`${heads[qtyCol]}: ${row[qtyCol]}`);
      out.push(...parts);
      continue;
    }
    if (filled.length === 2 && !isNum(filled[0])) {
      // "BeBat | 10" (an item with its count) vs "City | Medley" (a labeled field)
      out.push(!fieldForLabel(filled[0]) && /^\d{1,4}$/.test(filled[1]) ? `${filled[0]} (${filled[1]})` : `${filled[0]}: ${filled[1]}`);
    } else out.push(filled.join('  '));
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** Spreadsheet upload → text, or throws an Error with a message for staff. */
export function sheetToText(f) {
  const isCsv = /\.csv$/i.test(f.originalname || '') || /csv/.test(f.mimetype || '');
  let text;
  try {
    text = isCsv ? csvToText(f.buffer) : xlsxToText(f.buffer);
  } catch (e) {
    throw new Error(`${f.originalname || 'Spreadsheet'}: could not be read (${e.message}). Try File → Save As → Excel Workbook (.xlsx) or CSV.`);
  }
  return `Spreadsheet ${f.originalname || ''}:\n${text}`.slice(0, MAX_CHARS);
}
