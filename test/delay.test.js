import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deliveryState } from '../public/dates.js';

const day = 86400_000;
const made = new Date('2026-12-07T15:00:00').getTime(); // a Monday
const base = { status: 'purchased', selected_rate: { estimated_days: 2, expected_delivery: new Date('2026-12-09T12:00:00').getTime() } };

test('label made but not scanned is waiting, never delayed', () => {
  assert.equal(deliveryState({ ...base, tracking_status: 'PRE_TRANSIT' }, made + 5 * day).state, 'waiting');
});

test('due date counts from the first carrier scan', () => {
  const s = { ...base, tracking_status: 'TRANSIT', shipped_at: made + day }; // picked up Tuesday → due Thursday
  assert.equal(deliveryState(s, new Date('2026-12-10T10:00:00').getTime()).state, 'on_schedule');
  assert.equal(deliveryState(s, new Date('2026-12-11T10:00:00').getTime()).state, 'delayed');
});

test('cleared delay counts as on schedule', () => {
  const s = { ...base, tracking_status: 'TRANSIT', shipped_at: made, delay_cleared_at: made + 4 * day };
  const d = deliveryState(s, made + 6 * day);
  assert.equal(d.state, 'on_schedule');
  assert.equal(d.cleared, true);
});
