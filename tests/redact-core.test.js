import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { redactText, redactValue, REDACTED } from '../scripts/lib/redact-core.js';

const PII_SAMPLES = [
  ['contact: jane.doe@example.com', 'jane.doe@example.com'],
  ['+90 532 123 45 67', '+90 532 123 45 67'],
  ['+1 (415) 555-0134', '+1 (415) 555-0134'],
  ['0532 123 45 67', '0532 123 45 67'],
  ['+905321234567', '905321234567'],
  ['uri: tel:+905321234567', '905321234567'],
  ['0532 1234567', '0532 1234567'],
  ['07700 900123', '07700 900123'],
  ['030 12345678', '030 12345678'],
  ['java.net.SocketTimeoutException: failed to connect to /192.168.1.24 (port 443) from /10.0.0.5 (port 51234) after 10000ms', '192.168.1.24'],
  ['java.net.SocketTimeoutException: failed to connect to /192.168.1.24 (port 443) from /10.0.0.5 (port 51234) after 10000ms', '10.0.0.5'],
  ['Failed to connect to /10.0.2.2:8080', '10.0.2.2'],
  ['GET http://192.168.1.24:8080/api', '192.168.1.24'],
  ['host:192.168.1.24', '192.168.1.24'],
  ['home_address: 221B Baker St, London', 'London'],
  ['token was Bearer abc123def456', 'abc123def456'],
  ['Basic dXNlcjpwYXNzMTIz', 'dXNlcjpwYXNzMTIz'],
  ['192.168.1.24', '192.168.1.24'],
  ['2001:0db8:85a3:0000:0000:8a2e:0370:7334', '2001:0db8:85a3:0000:0000:8a2e:0370:7334'],
  ['fe80::1ff:fe23:4567:890a', 'fe80::1ff:fe23:4567:890a'],
  ['eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.c2lnbmF0dXJl', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.c2lnbmF0dXJl'],
  ['Authorization: Bearer abc123.def456-ghi', 'abc123.def456-ghi'],
  ['AIzaSyA1234567890abcdefghijklmnopqrstuv', 'AIzaSyA1234567890abcdefghijklmnopqrstuv'],
  ['AKIAIOSFODNN7EXAMPLE', 'AKIAIOSFODNN7EXAMPLE'],
  ['installationUuid: 1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed', '1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed'],
  ['sessionId: 64F5A1B2C3D4', '64F5A1B2C3D4'],
];

const EVIDENCE = [
  'at com.example.checkout.CartViewModel.applyCoupon (CartViewModel.kt:142)',
  '0   MyApp   0x0000000104a3c2f8 CheckoutView.body.getter + 120 (CheckoutView.swift:88)',
  'displayVersion: 4.12.0 (4120)',
  'buildVersion: 4.12.0.1',
  'iOS 17.5.1',
  'Android 14',
  '2025-10-30T06:56:43.147Z',
  '06:56:43',
  'id: 5f2c9a7d3e1b4c6a8f0e2d4b6a8c0e1f',
  'eventId: 67A3B2C1000000011B2C3D4E5F607182',
  'name: projects/1234567890/apps/1:1234567890:android:abc123def456/events/xyz',
  'used: 2147483648',
  'user_tier: gold',
  'method: password',
  'auth_state: logged_out',
  'authProvider: google',
  'isAuthenticated: true',
  'crashAddress: 4096',
  'tokenizer_state: idle',
  'schedstat=( 1234567890 987654321 4321 )',
  'buildVersion: 2025.10.30.1234',
  'phone_model: SM-G991B',
  'email_verified: true',
  'auth_token_expiry: 2025-10-30T06:56:43Z',
];

test('redacts every PII sample', () => {
  for (const [sample, pii] of PII_SAMPLES) {
    const { text, count } = redactText(sample);
    assert.ok(!text.includes(pii), `leaked: ${sample} -> ${text}`);
    assert.ok(text.includes(REDACTED), `no token: ${sample} -> ${text}`);
    assert.ok(count > 0, sample);
  }
});

test('leaves evidence untouched', () => {
  for (const sample of EVIDENCE) {
    const { text, count } = redactText(sample);
    assert.equal(text, sample);
    assert.equal(count, 0, sample);
  }
});

test('redacts secret-bearing keys', () => {
  for (const key of ['userEmail', 'access_token', 'refreshToken', 'token', 'homeAddress', 'auth_token', 'fcmToken', 'pushToken', 'session_token', 'password_confirmation', 'passwordConfirm', 'secretKey', 'secret_key', 'private_key']) {
    assert.equal(redactText(`${key}: x`).text, `${key}: ${REDACTED}`);
  }
});

test('redacts the crashlytics event fixture', () => {
  const fixture = readFileSync(new URL('./fixtures/redaction/crashlytics-event.yaml.txt', import.meta.url), 'utf8');
  const { text } = redactText(fixture);
  for (const gone of ['user-8812', '9f8e7d6c', 'a@b.co', '1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed']) {
    assert.ok(!text.includes(gone), `leaked ${gone}`);
  }
  for (const kept of ['CartViewModel.kt:142', 'user_tier: gold', '4.12.0.1', '2025-10-30T06:56:43.147Z', 'method: password']) {
    assert.ok(text.includes(kept), `lost ${kept}`);
  }
});

test('redactValue preserves shape and applies key rules', () => {
  const input = {
    content: [{ type: 'text', text: 'mail jane.doe@example.com' }],
    user: { id: 'u-1', tier: 'gold' },
    customKeys: { auth_token: 'x', screen: 'cart' },
    version: { displayVersion: '1.2.3.4' },
    count: 3,
  };
  const { value, count } = redactValue(input);
  assert.deepEqual(Object.keys(value), Object.keys(input));
  assert.equal(value.content.length, 1);
  assert.ok(!value.content[0].text.includes('jane.doe@example.com'));
  assert.equal(value.user.id, REDACTED);
  assert.equal(value.customKeys.auth_token, REDACTED);
  assert.equal(value.user.tier, 'gold');
  assert.equal(value.customKeys.screen, 'cart');
  assert.equal(value.version.displayVersion, '1.2.3.4');
  assert.equal(value.count, 3);
  assert.ok(count >= 3);
});

test('redacts JSON embedded in a string', () => {
  const parsed = JSON.parse(redactText('{"user":{"id":"u-9"}}').text);
  assert.equal(parsed.user.id, REDACTED);
});

test('redacts block-scalar bodies of sensitive keys', () => {
  const input = 'customKeys: |\n    auth_token: |\n      line-one-secret\n      line-two-secret\n    user_tier: gold\n';
  const { text } = redactText(input);
  assert.ok(!text.includes('line-one-secret'));
  assert.ok(!text.includes('line-two-secret'));
  assert.ok(text.includes('    user_tier: gold\n'));
});

test('plain lines redact to end of line, braces end at comma', () => {
  assert.equal(redactText('password: a,b').text, `password: ${REDACTED}`);
  const crumb = '[2025-10-30T06:56:43.147Z] login_submitted { email: a@b.co, method: password }';
  assert.equal(redactText(crumb).text, `[2025-10-30T06:56:43.147Z] login_submitted { email: ${REDACTED}, method: password }`);
});

test('email rule is linear on long word runs', () => {
  const start = performance.now();
  redactText('a'.repeat(100000));
  assert.ok(performance.now() - start < 500);
});
