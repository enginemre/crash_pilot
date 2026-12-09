import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickSimulator } from '../scripts/lib/ios-destination.js';
import { main } from '../scripts/ios-destination.js';

const device = (name, udid, state = 'Shutdown', isAvailable = true) => ({ name, udid, state, isAvailable });
const listing = (devices) => ({ devices });

function capture() {
  const out = [];
  const err = [];
  return { out, err, stdout: { write: (text) => out.push(text) }, stderr: { write: (text) => err.push(text) } };
}

test('picks an iPhone on the highest iOS runtime', () => {
  const picked = pickSimulator(listing({
    'com.apple.CoreSimulator.SimRuntime.iOS-26-4': [device('iPhone 17', 'OLD')],
    'com.apple.CoreSimulator.SimRuntime.iOS-27-2': [device('iPhone 18', 'NEW')],
    'com.apple.CoreSimulator.SimRuntime.iOS-9-0': [device('iPhone 6', 'ANCIENT')],
  }));
  assert.equal(picked.udid, 'NEW');
});

test('numeric runtime order, not text order (iOS-9 < iOS-17)', () => {
  const picked = pickSimulator(listing({
    'com.apple.CoreSimulator.SimRuntime.iOS-9-3': [device('iPhone 6', 'A')],
    'com.apple.CoreSimulator.SimRuntime.iOS-17-0': [device('iPhone 15', 'B')],
  }));
  assert.equal(picked.udid, 'B');
});

test('a booted iPhone wins over a shut down one on a newer runtime', () => {
  const picked = pickSimulator(listing({
    'com.apple.CoreSimulator.SimRuntime.iOS-26-4': [device('iPhone 17', 'BOOTED', 'Booted')],
    'com.apple.CoreSimulator.SimRuntime.iOS-27-2': [device('iPhone 18', 'NEW')],
  }));
  assert.equal(picked.udid, 'BOOTED');
});

test('iPads, watches, other platforms and unavailable devices are ignored', () => {
  const picked = pickSimulator(listing({
    'com.apple.CoreSimulator.SimRuntime.iOS-27-2': [device('iPad Pro', 'PAD'), device('iPhone 18', 'GONE', 'Shutdown', false)],
    'com.apple.CoreSimulator.SimRuntime.watchOS-27-0': [device('iPhone-like watch', 'W')],
    'com.apple.CoreSimulator.SimRuntime.iOS-26-4': [device('iPhone 17', 'OK')],
  }));
  assert.equal(picked.udid, 'OK');
});

test('ties are broken by name then udid, so the pick is stable', () => {
  const runtime = 'com.apple.CoreSimulator.SimRuntime.iOS-27-2';
  const a = pickSimulator(listing({ [runtime]: [device('iPhone 18 Pro', 'B'), device('iPhone 18', 'C'), device('iPhone 18', 'A')] }));
  const b = pickSimulator(listing({ [runtime]: [device('iPhone 18', 'A'), device('iPhone 18', 'C'), device('iPhone 18 Pro', 'B')] }));
  assert.equal(a.udid, 'A');
  assert.equal(b.udid, 'A');
});

test('no iPhone simulator is null; malformed input does not throw', () => {
  assert.equal(pickSimulator(listing({})), null);
  assert.equal(pickSimulator(null), null);
  assert.equal(pickSimulator({ devices: { 'com.apple.CoreSimulator.SimRuntime.iOS-27-2': 'x' } }), null);
});

test('CLI prints id=<UDID> and exits 0', () => {
  const io = capture();
  const run = () => JSON.stringify(listing({ 'com.apple.CoreSimulator.SimRuntime.iOS-27-2': [device('iPhone 18', 'U-1')] }));
  assert.equal(main([], { ...io, run }), 0);
  assert.deepEqual(io.out, ['id=U-1\n']);
});

test('CLI exits 1 with a fixed line when no iPhone simulator exists', () => {
  const io = capture();
  assert.equal(main([], { ...io, run: () => JSON.stringify(listing({})) }), 1);
  assert.deepEqual(io.err, ['crashpilot-ios-destination: no available iPhone simulator\n']);
});

test('CLI exits 2 with a fixed line when simctl fails or prints junk, never the error text', () => {
  for (const run of [() => { throw new Error('/Users/someone/secret path'); }, () => 'not json']) {
    const io = capture();
    assert.equal(main([], { ...io, run }), 2);
    assert.deepEqual(io.err, ['crashpilot-ios-destination: could not list simulators with xcrun simctl\n']);
  }
});

test('CLI rejects arguments', () => {
  const io = capture();
  assert.equal(main(['x'], { ...io, run: () => '{}' }), 2);
  assert.match(io.err[0], /usage: ios-destination\.js/);
});
