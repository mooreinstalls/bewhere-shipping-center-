import { test } from 'node:test';
import assert from 'node:assert/strict';
import { zipSync, strToU8 } from 'fflate';
import { sheetToText, isSheet, isOldXls } from '../src/sheet.js';
import { parseLabeled } from '../src/extract.js';
import { DEFAULT_DEVICES } from '../src/seed.js';

const cell = (r, v) => (typeof v === 'number' ? `<c r="${r}"><v>${v}</v></c>` : `<c r="${r}" t="inlineStr"><is><t>${v}</t></is></c>`);
function xlsx(rows) {
  const body = rows.map((row, i) => `<row r="${i + 1}">${row.map((v, j) => (v === '' ? '' : cell(String.fromCharCode(65 + j) + (i + 1), v))).join('')}</row>`).join('');
  return Buffer.from(zipSync({
    'xl/workbook.xml': strToU8('<workbook><sheets><sheet name="Order" sheetId="1" r:id="rId1"/></sheets></workbook>'),
    'xl/_rels/workbook.xml.rels': strToU8('<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>'),
    'xl/worksheets/sheet1.xml': strToU8(`<worksheet><sheetData>${body}</sheetData></worksheet>`),
  }));
}

test('xlsx with label/value rows and a product table reads like a typed order', () => {
  const buf = xlsx([['Order #', 'HH-7'], ['Name', 'Pat Lee'], ['Company', 'A &amp; B Co'], ['Street', '10 Main St'],
    ['City', 'Reading'], ['State', 'PA'], ['Zip', '19601'], [], ['Product', 'Qty'], ['BeBat', 4], ['B4 BeTen+', 2]]);
  const text = sheetToText({ originalname: 'o.xlsx', mimetype: '', buffer: buf });
  const r = parseLabeled(text, DEFAULT_DEVICES);
  assert.equal(r.order_number, 'HH-7');
  assert.equal(r.recipient.company, 'A & B Co');
  assert.equal(r.recipient.zip, '19601');
  assert.deepEqual(r.items.map((i) => [i.device, i.quantity]), [['BeBat', 4], ['BeTen', 2]]);
});

test('csv with a heading row', () => {
  const buf = Buffer.from('Name,Street,City,State,Zip,Device,Qty\n"Lee, Pat",10 Main St,Reading,PA,19601,BeMini,3\n');
  const r = parseLabeled(sheetToText({ originalname: 'o.csv', mimetype: 'application/vnd.ms-excel', buffer: buf }), DEFAULT_DEVICES);
  assert.equal(r.recipient.name, 'Lee, Pat');
  assert.equal(r.recipient.city, 'Reading');
  assert.deepEqual(r.items.map((i) => [i.device, i.quantity]), [['BeMini', 3]]);
});

test('file type detection and bad files', () => {
  assert.ok(isSheet({ originalname: 'a.CSV', mimetype: 'application/vnd.ms-excel' }));
  assert.ok(!isOldXls({ originalname: 'a.csv', mimetype: 'application/vnd.ms-excel' }));
  assert.ok(isOldXls({ originalname: 'a.xls', mimetype: 'application/vnd.ms-excel' }));
  assert.throws(() => sheetToText({ originalname: 'x.xlsx', mimetype: '', buffer: Buffer.from('nope') }), /could not be read/);
});
