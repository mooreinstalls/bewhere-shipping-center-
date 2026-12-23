import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRmaEmail, supportReport } from '../public/rma.js';

// Thursday, Dec 17 2026
const NOW = new Date(2026, 11, 17, 10, 0);

test('reads the BeWhere "device arrived" email', () => {
  const r = parseRmaEmail(`Hello Cliff

This device BSPAC41253129333167 arrived on Friday. Tracking number: 879801292560


When you are done with the investigation on the device, please let us know if it is repairable and could be returned to the client or if is damaged.

Thanks.`, NOW);
  assert.deepEqual(r.serials, ['BSPAC41253129333167']);
  assert.deepEqual(r.tracking, ['879801292560']);
  assert.equal(r.arrived, '2026-12-11'); // the Friday before
  assert.match(r.request, /repairable/);
  assert.equal(r.caseNumber, ''); // no number in the email: none is made up
});

test('picks up the RMA / case number when the email gives one', () => {
  assert.equal(parseRmaEmail('Case #00123456: device BSPAC41253129333167 arrived today.', NOW).caseNumber, '00123456');
  assert.equal(parseRmaEmail('RMA number: bw-2041. Serial BSPAC41253129333167', NOW).caseNumber, 'BW-2041');
  const r = parseRmaEmail('RMA 55821 - device BSPAC41253129333167 arrived on Monday', NOW);
  assert.equal(r.caseNumber, '55821');
  assert.deepEqual(r.serials, ['BSPAC41253129333167']);
  assert.equal(parseRmaEmail('In case you need it, the unit is BSPAC41253129333167', NOW).caseNumber, '');
});

test('several devices, IMEIs, UPS tracking, dated arrival', () => {
  const r = parseRmaEmail('Devices BSPAC41253129333167, BSPAC41253129333168 and IMEI 352094081234567 were received on Dec 3. UPS 1Z999AA10123456784. Call 610-555-0100.', NOW);
  assert.deepEqual(r.serials, ['BSPAC41253129333167', 'BSPAC41253129333168', '352094081234567']);
  assert.deepEqual(r.tracking, ['1Z999AA10123456784']);
  assert.equal(r.arrived, '2026-12-03');
});

test('nothing is guessed when the email does not say', () => {
  const r = parseRmaEmail('Please look at the attached unit when you can. Order 12345678.', NOW);
  assert.deepEqual(r.serials, []);
  assert.deepEqual(r.tracking, []);
  assert.equal(r.arrived, '');
});

test('arrival "today" and a weekday that is today', () => {
  assert.equal(parseRmaEmail('It arrived today', NOW).arrived, '2026-12-17');
  assert.equal(parseRmaEmail('It arrived on Thursday', NOW).arrived, '2026-12-17');
  assert.equal(parseRmaEmail('It arrived yesterday', NOW).arrived, '2026-12-16');
});

test('support report lists every device with its result', () => {
  const txt = supportReport({ rma_number: 'RMA-2026-0001', customer: { company: 'Acme' }, opened_on: '2026-12-12', stage_at: {},
    items: [{ serial: 'BSPAC41253129333167', device: 'BeSol+', result: 'Repairable - can go back to client', finding: 'Loose battery connector' }] });
  assert.match(txt, /BSPAC41253129333167 — Repairable - can go back to client: Loose battery connector/);
});

import { parseEmailCustomer } from '../public/rma.js';

test('customer details from labeled lines and an address block', () => {
  const c = parseEmailCustomer(`From: Support <support@bewhere.com>
Hi Cliff,

Customer: Acme Fleet Services
Contact: Jo Lee
Phone: (214) 555-0182
Email: jo.lee@acmefleet.com

Ship to:
1200 Elm St Suite 4
Dallas, TX 75201

Device BSPAC41253129333167 arrived on Friday.
Thanks, Dana | dana@bewhere.com`);
  assert.deepEqual(c, { company: 'Acme Fleet Services', name: 'Jo Lee', phone: '(214) 555-0182', email: 'jo.lee@acmefleet.com',
    street1: '1200 Elm St Suite 4', city: 'Dallas', state: 'TX', zip: '75201', country: 'US' });
});

test('Canadian address on one line; BeWhere and our own emails skipped; nothing guessed', () => {
  const c = parseEmailCustomer('Client - Northern Haul Ltd\nAddress: 55 King St W, Toronto, ON M5K 1A1\nCc: cliff@mooreinstalls.com');
  assert.deepEqual(c, { company: 'Northern Haul Ltd', street1: '55 King St W', city: 'Toronto', state: 'ON', zip: 'M5K 1A1', country: 'CA' });
  assert.deepEqual(parseEmailCustomer('This device BSPAC41253129333167 arrived on Friday. Tracking number: 879801292560\nsupport@bewhere.com'), {});
});

// Same shape as a real forwarded BeWhere thread (names, numbers and addresses made up).
const THREAD = `support
Tue, Dec 22, 4:31 PM (8 hours ago)
to me, Dana, support

Hello Cliff
Following up on email below.
Dana Reyes
Customer Support
[www.bewhere.com](https://www.bewhere.com)

From: support <support@bewhere.com>
Sent: December 14, 2026 10:23 AM
To: cliff moore <cliff@mooreinstalls.com>; SalesForce <support@7mkgqpt6usu9h7pb9oz1bc1luk.na81.case.salesforce.com>
Subject: FW: inactive unit 1234 - Reseller Granite Crate - CASE 20417

Hello Cliff

This device BSPAC41253129333167 arrived on Friday. Tracking number: 879801292560

When you are done with the investigation on the device, please let us know if it is repairable.

From: Sam Ortiz <sortiz@granitecrate.example>
Sent: November 5, 2026 11:23 AM
To: Lee Park <lpark@reseller.example>; support <support@bewhere.com>; Cases <email@00d80000000pxd2eao.sfcustomeremail.com>
Subject: Re: inactive unit 1234

WARNING: This email originated from outside your organization.
Granite Crate
[4100 Quarry Rd](https://www.google.com/maps/search/4100+Quarry+Rd)
[Ontario CA 91761](https://www.google.com/maps/search/4100+Quarry+Rd)
Sam Ortiz
 |
Operations Supervisor
O. 909-555-0142
M. 909-555-0199

From: Lee Park <lpark@reseller.example>
Sent: Thursday, November 5, 2026 8:09 AM
Subject: Re: inactive unit 1234

Can you please provide the shipping address?
Lee Park
Customer Success Manager - Reseller Inc.
Phone: 720-555-0100
`;

test('a forwarded thread: case #, arrival relative to the email that said it, the end customer', () => {
  const r = parseRmaEmail(THREAD, new Date(2026, 11, 23, 9));
  assert.deepEqual(r.serials, ['BSPAC41253129333167']); // nothing from email addresses or links
  assert.equal(r.caseNumber, '20417');
  assert.equal(r.arrived, '2026-12-11'); // the Friday before Dec 14, not before today
  assert.match(r.request, /^Hello Cliff\n\nThis device/);
  assert.doesNotMatch(r.request, /From:|Sent:/);
  assert.deepEqual(parseEmailCustomer(THREAD), { company: 'Granite Crate', name: 'Sam Ortiz', street1: '4100 Quarry Rd', city: 'Ontario', state: 'CA',
    zip: '91761', country: 'US', email: 'sortiz@granitecrate.example', phone: '909-555-0142' });
});
