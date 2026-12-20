import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deviceFromSerial, typeSummary, DEFAULT_PREFIXES } from '../public/prefixes.js';
import { cleanPrefixes } from '../src/prefixes.js';

test('serial prefixes name the device', () => {
  assert.equal(deviceFromSerial('BSPAC41253129333167'), 'BeSol+');
  assert.equal(deviceFromSerial('bspfc41261429388518'), 'BeSol+ FirstNet');
  assert.equal(deviceFromSerial('BSPAC42212345678'), 'BeSol+ Cat Biz 1 (only for Costco new orders)'); // longer prefix wins
  assert.equal(deviceFromSerial('BSPAC42112345678'), 'BeSol+');
  assert.equal(deviceFromSerial('BTPAC1'), 'BeTen+');
  assert.equal(deviceFromSerial('BTPFC1'), 'BeTen+ FirstNet');
  assert.equal(deviceFromSerial('BTPAG1'), 'BeTen+ Cat Biz 1');
  assert.equal(deviceFromSerial('BTWAC1'), 'BeWired+');
  assert.equal(deviceFromSerial('BTWAG1'), 'BeWired+ High Powered');
  assert.equal(deviceFromSerial('BTWFC1'), 'BeWired+ FirstNet');
  assert.equal(deviceFromSerial('XYZ123'), '');
  assert.equal(deviceFromSerial(''), '');
});

test('longest prefix wins', () => {
  const list = [...DEFAULT_PREFIXES, { prefix: 'BSP', meaning: 'BeSol (any)' }];
  assert.equal(deviceFromSerial('BSPAC1', list), 'BeSol+');
  assert.equal(deviceFromSerial('BSPZZ1', list), 'BeSol (any)');
});

test('summary counts by type', () => {
  assert.equal(typeSummary(['BSPAC1', 'BSPAC2', 'BSPFC3', 'QQQ4', '']), '2 BeSol+ · 1 BeSol+ FirstNet · 1 unknown prefix');
});

test('prefix list is checked', () => {
  assert.deepEqual(cleanPrefixes([{ prefix: ' bspfc ', meaning: 'BeSol+ FirstNet' }, { prefix: '', meaning: '' }, { prefix: 'BSPAC', meaning: 'BeSol+' }]),
    [{ prefix: 'BSPAC', meaning: 'BeSol+' }, { prefix: 'BSPFC', meaning: 'BeSol+ FirstNet' }]);
  assert.throws(() => cleanPrefixes([{ prefix: 'BSPAC', meaning: 'a' }, { prefix: 'bspac', meaning: 'b' }]), /twice/);
  assert.throws(() => cleanPrefixes([{ prefix: 'BSPAC', meaning: '' }]), /means/);
});
