import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseLabeled, splitAddress, normalizeState, finalize } from '../src/extract.js';
import { DEFAULT_DEVICES } from '../src/seed.js';

// Made-up order in the same layout as BeWhere pilot-order emails.
const ORDER = `From: Someone
Subject: BeWhere Pilot Order: Example Co - BeWhere ONLY
Please process pilot request with PO: Example_Pilot_1.2.27
Customer Name: Example Holdings LLC - Branch
PAM: Pat
MFS: Sam Seller (ss123@example.com)
Device Type/ SKU / Qty 2 /Use Case: BeMini- 1111Q- (3) B1-MIOT-GA - Tracking Solution
Device Type/ SKU / Qty 2 /Use Case: BeTen+- 2222S- (2) - B4-MIOT-BTP Tracking Solution
Device Type/ SKU / Qty 2 /Use Case: BeSol+- 3333S – (5) –B4-MIOT-BSP Tracking Solution
Expected Duration of Pilot (30 / 60 / 90 days) 60
Customer Contact Name: Jordan Example
Customer Contact Cell: 5550001234
Customer Contact Email: jordan@example.com
Shipping Address: 100 Sample rd, Springfield, Il, 62701
Opportunity Size: (#) 500
New Database Admin: Administrator Name / Email: Jordan Example/ jordan@example.com
PO# - Example_Pilot_1.2.27`;

test('BeWhere pilot-order layout is read exactly', () => {
  const r = parseLabeled(ORDER, DEFAULT_DEVICES);
  assert.equal(r.order_number, 'Example_Pilot_1.2.27');
  assert.deepEqual(r.recipient, {
    company: 'Example Holdings LLC - Branch', name: 'Jordan Example', phone: '5550001234', email: 'jordan@example.com',
    street1: '100 Sample rd', city: 'Springfield', state: 'IL', zip: '62701',
  });
  assert.deepEqual(r.items.map((i) => [i.device, i.quantity]), [['BeMini', 3], ['BeTen', 2], ['BeSol+', 5]]);
});

test('final result: nothing missing, country flagged as derived', () => {
  const local = parseLabeled(ORDER, DEFAULT_DEVICES);
  const f = finalize({ local, ai: null, text: ORDER, hadFiles: false, devices: DEFAULT_DEVICES });
  assert.deepEqual(f.missing_fields, []);
  assert.equal(f.recipient.country, 'US');
  assert.ok(f.warnings.some((w) => w.includes('Country')));
});

test('address splitting', () => {
  assert.deepEqual(splitAddress('12 Main St, Suite 4, Reading, PA 19601'),
    { street1: '12 Main St', street2: 'Suite 4', city: 'Reading', state: 'PA', zip: '19601', country: '' });
  assert.deepEqual(splitAddress('5 Oak Ave, Austin, Texas 73301, USA'),
    { street1: '5 Oak Ave', street2: '', city: 'Austin', state: 'TX', zip: '73301', country: 'US' });
  assert.equal(splitAddress('5 Oak Ave, Austin'), null); // no state/ZIP → not guessed
});

test('state normalization', () => {
  assert.equal(normalizeState('Ga'), 'GA');
  assert.equal(normalizeState('georgia'), 'GA');
  assert.equal(normalizeState('Ontario'), 'Ontario');
});

test('missing ZIP stays missing; fees, shipping and tax ignored', () => {
  const t = 'Ship To: A Person\nAddress: 1 Elm St\nCity: Reading\nState: PA\nB4 BeSol+ x 4\nBeWhere subscription fee $19.99\nShipping $12.00\nTax $1.20';
  const local = parseLabeled(t, DEFAULT_DEVICES);
  const f = finalize({ local, ai: null, text: t, hadFiles: false, devices: DEFAULT_DEVICES });
  assert.ok(f.missing_fields.includes('zip'));
  assert.equal(f.items.length, 1);
  assert.equal(f.items[0].quantity, 4);
  assert.equal(f.ignored_lines.length, 3);
});

test('unsplittable address is kept as street and flagged', () => {
  const r = parseLabeled('Shipping Address: 4 Somewhere Lane near the mill', DEFAULT_DEVICES);
  assert.equal(r.recipient.street1, '4 Somewhere Lane near the mill');
  assert.equal(r.notes.length, 1);
});
