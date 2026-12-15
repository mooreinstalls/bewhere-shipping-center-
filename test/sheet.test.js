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

// Made-up data in the layout of the AT&T Fleet Management Order Sheet.
function workbook(tabs) {
  const files = { 'xl/_rels/workbook.xml.rels': '', 'xl/workbook.xml': '' };
  let rels = '<Relationships>', wb = '<workbook><sheets>';
  tabs.forEach((t, n) => {
    rels += `<Relationship Id="rId${n + 1}" Target="worksheets/sheet${n + 1}.xml"/>`;
    wb += `<sheet name="${t.name}" sheetId="${n + 1}"${t.hidden ? ' state="hidden"' : ''} r:id="rId${n + 1}"/>`;
    const body = Object.entries(t.cells).reduce((acc, [ref, v]) => {
      const rn = Number(ref.replace(/^[A-Z]+/, ''));
      (acc[rn] ||= []).push(cell(ref, v)); return acc;
    }, {});
    files[`xl/worksheets/sheet${n + 1}.xml`] = `<worksheet><sheetData>${Object.entries(body).map(([rn, cs]) => `<row r="${rn}">${cs.join('')}</row>`).join('')}</sheetData></worksheet>`;
  });
  files['xl/_rels/workbook.xml.rels'] = rels + '</Relationships>';
  files['xl/workbook.xml'] = wb + '</sheets></workbook>';
  return Buffer.from(zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)]))));
}

test('AT&T AFM order sheet: ship-to block and asset devices; plans and hidden tabs skipped', () => {
  const buf = workbook([
    { name: 'Account and Contact Data', hidden: true, cells: { A1: 'SKU: 4549N', A2: 'BeWhere BeSol' } },
    { name: '1) Account and Contact info', cells: {
      A1: 'AT&amp;T Fleet Management Order Sheet', E5: 'Shipping Address',
      A6: 'Company/Customer Name: ', B6: 'Test Water Dept', E6: 'Ship to Name:', F6: 'Sam Example',
      A7: 'FAN: ', B7: '11111111', E7: 'Ship to email:', F7: 'sam@example.org', E8: 'Ship to Phone:', F8: '555-010-0000',
      E9: 'Address 1: ', F9: '1 Test Rd', E10: 'Address 2: ', E11: 'City: ', F11: 'Testville', E12: 'State: ', F12: 'HI', E13: 'Zip: ', F13: '96801',
      A20: ' Name: ', B20: 'Primary Contact Person' } },
    { name: '2) AFM Order - Vehicle LIst', cells: { G5: 'GO Device', A6: '1' } },
    { name: '3) Asset Order', cells: {
      B7: 'Asset Device', C7: 'Asset SKU', D7: 'QTY', E7: 'Service Plan', H7: 'Data Plan',
      B8: 'Device: BeSol+ Asset Tracker', C8: '4496S', D8: 5, E8: 'BeSol + Bundle / 3rd Party', H8: 'AFM FN Asset Data',
      B9: 'Device: BeTen Asset Tracker', D9: 2 } },
  ]);
  const text = sheetToText({ originalname: 'afm.xlsx', mimetype: '', buffer: buf });
  assert.doesNotMatch(text, /SKU: 4549N/); // hidden tab
  const r = parseLabeled(text, DEFAULT_DEVICES);
  assert.deepEqual(r.recipient, { company: 'Test Water Dept', name: 'Sam Example', phone: '555-010-0000', email: 'sam@example.org',
    street1: '1 Test Rd', city: 'Testville', state: 'HI', zip: '96801' });
  assert.deepEqual(r.items.map((i) => [i.device, i.quantity]), [['BeSol+', 5], ['BeTen', 2]]);
});

test('"Company - Attn: Person" splits into company and contact', () => {
  const r = parseLabeled('Contact Name: Test Water Dept - Attn: Sam Example\nProduct Type: BeSol+ First Net Bundle (5)', DEFAULT_DEVICES);
  assert.equal(r.recipient.company, 'Test Water Dept');
  assert.equal(r.recipient.name, 'Sam Example');
  assert.deepEqual(r.items.map((i) => [i.device, i.quantity]), [['BeSol+', 5]]);
});

test('written xlsx keeps long numbers as text and reads back the same', async () => {
  const { makeXlsx } = await import('../src/xlsxwrite.js');
  const { readSheetTabs } = await import('../src/sheet.js');
  const rows = [['ID', 'Serial Number', 'SIM'], ['015910003851923', 'BSPFC41261429388518', '89011003300225429572'], ['A&B <x>', '', '0']];
  const buf = makeXlsx(rows, { sheetName: 'ag-grid' });
  const tabs = readSheetTabs({ originalname: 'out.xlsx', mimetype: '', buffer: buf });
  assert.equal(tabs[0].name, 'ag-grid');
  assert.deepEqual(tabs[0].rows.map((r) => [...r, '', '', ''].slice(0, 3)), rows);
});
