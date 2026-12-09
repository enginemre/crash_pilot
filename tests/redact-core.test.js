import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { redactText, redactValue, REDACTED } from '../scripts/lib/redact-core.js';
import { assertLinearTime } from './helpers/linear-time.js';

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
  ['address: 12 Baker Street, London', 'Baker'],
  ['shipping_address: 1 Synthetic Way, Testville', 'Synthetic'],
  ['billingAddress: 1 Synthetic Way', 'Synthetic'],
  ['delivery_address: 1 Synthetic Way', 'Synthetic'],
  ['postalAddress: 1 Synthetic Way', 'Synthetic'],
  ['mailing_address: 1 Synthetic Way', 'Synthetic'],
  ['userId: u-4711', 'u-4711'],
  ['user_id: u-4711', 'u-4711'],
  ['surname: Example', 'Example'],
  ['cookie: SID=abcdef0123456789abcdef', 'abcdef0123456789abcdef'],
  ['Set-Cookie: SID=abcdef0123456789abcdef; Path=/', 'abcdef0123456789abcdef'],
  ['paid with 4111 1111 1111 1111 at checkout', '4111 1111 1111 1111'],
  ['card 4111-1111-1111-1111 declined', '4111-1111-1111-1111'],
  ['card 4111111111111111 declined', '4111111111111111'],
  ['card 5555555555554444 declined', '5555555555554444'],
  ['amex 378282246310005 declined', '378282246310005'],
  ['amex 3782 822463 10005 declined', '3782 822463 10005'],
  ['card 6011 1111 1111 1117 declined', '6011 1111 1111 1117'],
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
  'address_book_count: 3',
  'address: 0x0000000104a3c2f8',
  'address: 4371234567',
  "address: '4371234567'",
  'cookie_consent: true',
  'userIdHash: present',
  'eventTimeMs: 1730271403147',
  'timestampNanos: 1730271403147123456',
  'buildNumber: 1234567890123456',
  'luhn fails 4111 1111 1111 1112 here',
  'offset 4111111111111112 not luhn',
  'checksum: 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08',
  'buildUuid: 1B9D6BCD-BBFD-4B2D-9B5D-AB8DFBBD4BED',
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
  assertLinearTime({ label: 'word run', size: 1_600_000, makeInput: (n) => 'a'.repeat(n), run: redactText });
});

test('redacts block bodies whose header has an indentation indicator', () => {
  for (const header of ['|2-', '|-2', '|2', '>+', '>1-']) {
    const { text } = redactText(`customKeys: |\n    auth_token: ${header}\n        tok-first-line\n      secret-two\n    user_tier: gold\n`);
    assert.ok(!text.includes('tok-first-line'), header);
    assert.ok(!text.includes('secret-two'), header);
    assert.ok(text.includes(`auth_token: ${header}`), header);
    assert.ok(text.includes('    user_tier: gold\n'), header);
  }
});

test('redacts user.id under a user header with an indentation indicator', () => {
  const { text } = redactText('user: |2-\n    id: u-4711\n    tier: gold\n');
  assert.ok(!text.includes('u-4711'));
  assert.ok(text.includes('tier: gold'));
});

test('redacts a user.id whose value is itself a block scalar', () => {
  const { text } = redactText('  user: |\n    id: |2-\n        synthetic-user-4711\n      second-user-line\n  customKeys: |\n    screen: checkout\n');
  assert.ok(!text.includes('synthetic-user-4711'));
  assert.ok(!text.includes('second-user-line'));
  assert.ok(text.includes('    screen: checkout'));
});

test('masks the iOS crashlyticsSessionId, inline and as a block scalar, and keeps the event resource name', () => {
  // Shape seen in a real iOS list_events result (2026-12-02); values are synthetic.
  const input = [
    '- name: |',
    '    projects/123456789012/apps/1:123456789012:ios:0a1b2c3d4e5f6a7b/events/c0ffee00c0ffee00c0ffee00c0ffee00_2292000000000000001',
    '  crashlyticsSessionId: |',
    '    c0ffee00c0ffee00c0ffee00c0ffee00',
    '  crashlytics_session_id: c0ffee00c0ffee00c0ffee00c0ffee11',
    '',
  ].join('\n');
  const { text } = redactText(input);
  assert.match(text, /crashlyticsSessionId: \|\n {4}\[REDACTED\]\n/);
  assert.ok(text.includes('crashlytics_session_id: [REDACTED]'));
  // batch_get_events needs the name as the issue wrote it; privacy.md lists this residual risk.
  assert.ok(text.includes('events/c0ffee00c0ffee00c0ffee00c0ffee00_2292000000000000001'));
});

test('redacts the firebase-tools formatted event fixture', () => {
  // Generated once with firebase-tools 15.36.0 toText() and js-yaml 4.3.2 from a synthetic event.
  const fixture = readFileSync(new URL('./fixtures/redaction/firebase-tools-event.yaml.txt', import.meta.url), 'utf8');
  const { text } = redactText(fixture);
  for (const gone of ['synthetic-user-4711', 'second-user-line', 'tok-first-line', 'secret-two', 'Synthetic Way', 'Testville', 'Jane', 'Esq', '4111']) {
    assert.ok(!text.includes(gone), `leaked ${gone}`);
  }
  for (const kept of ['CartViewModel.kt:142', 'user_tier: gold', 'screen: checkout', 'method: password',
    '67A3B2C1000000011B2C3D4E5F607182', '2025-10-30T06:56:43.147Z', '5f2c9a7d3e1b4c6a8f0e2d4b6a8c0e1f', 'errorType: FATAL']) {
    assert.ok(text.includes(kept), `lost ${kept}`);
  }
});

test('a sensitive breadcrumb value ends at the next key or the closing brace, not at its own comma', () => {
  assert.equal(
    redactText('[t] profile_saved { full_name: Jane Q. Example, Esq, method: password }').text,
    `[t] profile_saved { full_name: ${REDACTED}, method: password }`,
  );
  assert.equal(redactText('[t] saved { full_name: Jane, Esq }').text, `[t] saved { full_name: ${REDACTED} }`);
});

test('bare address keys are masked by value, memory addresses kept', () => {
  assert.equal(redactValue({ address: '12 Baker Street' }).value.address, REDACTED);
  assert.equal(redactValue({ address: '0x0000000104a3c2f8' }).value.address, '0x0000000104a3c2f8');
  assert.equal(redactValue({ address: 4371234567 }).value.address, 4371234567);
  assert.equal(redactValue({ crashAddress: '12 Baker Street' }).value.crashAddress, '12 Baker Street');
});

test('long colon-hex and key-like lines redact in linear time', () => {
  const shapes = [
    ['ab:', 25_000, (n) => 'ab:'.repeat(n)],
    ['{ ab:', 25_000, (n) => `{ ${'ab:'.repeat(n)}`],
    ['{ ab: x,', 20_000, (n) => `{ ${'ab: x, '.repeat(n)}`],
  ];
  for (const [label, size, makeInput] of shapes) assertLinearTime({ label, size, makeInput, run: redactText });
});

test('whitespace-padded braced text redacts in linear time', () => {
  const makeInput = (n) => `{ ${`a: x${' '.repeat(60)}`.repeat(n)}`;
  assertLinearTime({ label: 'padded braces', size: 6_000, makeInput, run: redactText });
});

test('a sensitive value in inline JSON ends at the next quoted key', () => {
  assert.equal(
    redactText('message: {"email":"a@b.co","frame":"CartViewModel.kt:142"}').text,
    `message: {"email":${REDACTED},"frame":"CartViewModel.kt:142"}`,
  );
});

test('basic rule is linear on a long lowercase run', () => {
  assertLinearTime({ label: 'Basic run', size: 1_600_000, makeInput: (n) => `Basic ${'a'.repeat(n)}`, run: redactText });
});

test('the YAML and version patterns are rule data exported by the rules module', async () => {
  const rules = await import('../scripts/lib/redact-rules.js');
  assert.ok(rules.VERSION_KEY instanceof RegExp, 'VERSION_KEY');
  assert.ok(rules.USER_HEADER instanceof RegExp, 'USER_HEADER');
  assert.ok(rules.BLOCK_INDICATOR instanceof RegExp, 'BLOCK_INDICATOR');
  assert.ok(rules.VERSION_KEY.test('displayVersion'));
  assert.ok(rules.USER_HEADER.test('  - user: |2-'));
  assert.ok(rules.BLOCK_INDICATOR.test('|-2'));
  assert.ok(!rules.BLOCK_INDICATOR.test('|x'));
});

test('asset names with a scale suffix are not emails, real addresses still are', () => {
  for (const sample of ['loaded asset icon@2x.png', 'missing AppIcon@3x.jpg', 'banner@2x.jpeg', 'doc@1x.pdf']) {
    assert.equal(redactText(sample).text, sample);
  }
  for (const [sample, pii] of [['mail jane@example.com', 'jane@example.com'], ['to icon@2x.png.example.com', 'icon@2x.png.example.com'], ['x a@2x.co', 'a@2x.co']]) {
    const { text } = redactText(sample);
    assert.ok(!text.includes(pii), `leaked: ${text}`);
    assert.ok(text.includes(REDACTED), sample);
  }
});

test('Basic followed by a camel-case class name is kept, credentials are masked', () => {
  for (const sample of ['class Basic AuthInterceptor', 'uses Basic AuthInterceptor2 here', 'Basic TokenRefresher']) {
    assert.equal(redactText(sample).text, sample);
  }
  // `TnYwRzpycWk` and `UlhodzpteUw4` are synthetic `user:pass` encodings that happen to look like class names;
  // a decoded credential always contains `:`, so they stay masked.
  const tokens = ['dXNlcjpwYXNzMTIz', 'dXNlcjpwYXNz', 'QWxhZGRpbjpvcGVuIHNlc2FtZQ==', 'TnYwRzpycWk', 'UlhodzpteUw4'];
  for (const token of tokens) {
    const { text } = redactText(`retry with Basic ${token} header`);
    assert.ok(!text.includes(token), `leaked ${token}`);
    assert.ok(text.includes(REDACTED), token);
  }
});

test('contiguous card numbers of 13 to 19 digits are masked', () => {
  // Synthetic Luhn-valid numbers: Visa 13 and 19, Diners 14, Discover 17 and 18, Mastercard 2-series 16.
  for (const card of ['4222222222222', '30569309025904', '60110009901394249', '601100000000000004', '4111111111111111110', '2223003122003222']) {
    const { text } = redactText(`card ${card} declined`);
    assert.equal(text, `card ${REDACTED} declined`, card);
  }
});

test('event ids are not card numbers, in eventId values and event resource names', () => {
  // 6931198402236651907 is a Luhn-valid 19-digit Crashlytics event id.
  const id = '6931198402236651907';
  const kept = [
    `  eventId: |\n    '${id}'\n`,
    `eventId: ${id}`,
    `eventId: '${id}'`,
    `{ "eventId": "${id}" }`,
    `- name: projects/123456789012/apps/1:123456789012:ios:0a1b2c3d4e5f6a7b/events/c0ffee00c0ffee00c0ffee00c0ffee00_${id}`,
    `sampleEvent: projects/123456789012/apps/1:123456789012:android:0a1b2c3d4e5f6a7b/events/67A3B2C1000000011B2C3D4E5F607182_${id}`,
    `  name: |\n    projects/1/apps/x/events/abc_${id}\n[event:${id}]\n`,
    // The resource-name exemption applies anywhere in the text, a breadcrumb URL included.
    `breadcrumb: GET https://api.example.com/events/abc_${id} 200`,
  ];
  for (const sample of kept) assert.equal(redactText(sample).text, sample, sample);
  assert.equal(redactValue({ eventId: id }).value.eventId, id);
  assert.equal(redactValue({ eventId: `'${id}'` }).value.eventId, `'${id}'`);
  // A card next to an event id, and the same digits under another key, are still masked.
  assert.equal(redactText(`eventId: ${id}, card 6011111111111117`).text, `eventId: ${id}, card ${REDACTED}`);
  // Only exactly 19 digits after a hex session part are an event id; any other card in a URL or breadcrumb is masked.
  for (const [input, secret] of [
    ['/events/x_4111111111111111', '4111111111111111'],
    ['/events/abc_6011111111111117', '6011111111111117'],
    ['/events/zzzz_4111111111111111', '4111111111111111'],
    ['/api/events/order_4222222222222', '4222222222222'],
    ['breadcrumb: GET https://api.example.com/events/x_4111111111111111 200', '4111111111111111'],
  ]) {
    const { text } = redactText(input);
    assert.ok(!text.includes(secret), `leaked in ${input}`);
    assert.ok(text.includes(REDACTED), input);
  }
  assert.equal(redactText('paid with 6011111111111117 at checkout').text, `paid with ${REDACTED} at checkout`);
  assert.equal(redactText(`note: ${id}`).text, `note: ${REDACTED}`);
  assert.equal(redactText(`  eventId: |\n    '${id}'\n  note: |\n    ${id}\n`).text, `  eventId: |\n    '${id}'\n  note: |\n    ${REDACTED}\n`);
  assert.equal(redactValue({ note: id }).value.note, REDACTED);
});

test('timestamps, compact dates, hashes and build numbers are not card numbers', () => {
  // Each compact timestamp below passes the Luhn check; a `2` prefix is a card only in the 2221-2720 range.
  for (const sample of ['at 20251030065648', 'at 20251030065643141', 'at 2025103006564313', 'eventTimeMs: 1730271403147',
    'timestampNanos: 1730271403147123456', 'buildNumber: 1234567890123456', 'checksum: 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08']) {
    assert.equal(redactText(sample).text, sample);
  }
});

test('card rule is linear on a long digit run', () => {
  const makeInput = (n) => `n ${'4'.repeat(n * 5)} ${'4111 '.repeat(n)}`;
  assertLinearTime({ label: 'digit run', size: 80_000, makeInput, run: redactText });
});

test('a space-separated run of 10-15 digits is masked as a grouped phone (accepted over-redaction)', () => {
  assert.equal(redactText('pid 12345 67890 4321').text, `pid ${REDACTED}`);
});

test('a sensitive block scalar in a list item ends at its sibling key', () => {
  // Shape emitted by js-yaml 4.3.2 dump() for `items: [{ token: 'abc\ndef\n', other: 'keep-me' }, …]`.
  const input = 'items:\n  - token: |\n      abc\n      def\n    other: keep-me\n  - token: |2\n        lead\n    other: x\n';
  assert.equal(
    redactText(input).text,
    `items:\n  - token: |\n      ${REDACTED}\n      ${REDACTED}\n    other: keep-me\n  - token: |2\n        ${REDACTED}\n    other: x\n`,
  );
});

test('a block header after a mid-line key still masks every deeper line', () => {
  const { text } = redactText('note: x token: |\n  secret-body\nnext: kept\n');
  assert.ok(!text.includes('secret-body'));
  assert.ok(text.includes('next: kept'));
});

test('a braced value keeps a later comma tail unless every later segment is a key pair', () => {
  assert.equal(
    redactText('[t] profile_saved { address: Flat 2, Floor: 3, 12 Baker St }').text,
    `[t] profile_saved { address: ${REDACTED} }`,
  );
  assert.equal(
    redactText('[t] profile_saved { address: Flat 2, Floor: 3, 12 Baker St, method: password }').text,
    `[t] profile_saved { address: ${REDACTED}, method: password }`,
  );
  assert.equal(
    redactText('note { address: Flat 2, Floor: 3, 12 Baker St').text,
    `note { address: ${REDACTED}`,
  );
  assert.equal(
    redactText('crumb { a: 1 } then { address: Flat 2, Floor: 3, 12 Baker St }').text,
    `crumb { a: 1 } then { address: ${REDACTED} }`,
  );
});

test('a braced value ends before later pairs whose values hold nested brackets', () => {
  assert.equal(
    redactText('message: {"email":"a@b.co","frames":[{"f":"A.kt:1"},{"f":"B.kt:2"}]}').text,
    `message: {"email":${REDACTED},"frames":[{"f":"A.kt:1"},{"f":"B.kt:2"}]}`,
  );
  assert.equal(
    redactText('[t] login { email: a@b.co, meta: { screen: cart, step: 2 }, user_tier: gold }').text,
    `[t] login { email: ${REDACTED}, meta: { screen: cart, step: 2 }, user_tier: gold }`,
  );
});

test('braced terminator search stays linear when the last segment is not a key pair', () => {
  const shapes = [
    ['email: x,', 50_000, (n) => `{ ${'email: x, '.repeat(n)}12 Baker St }`],
    ['ab: x,', 35_000, (n) => `{ ${'ab: x, '.repeat(n)}12 Baker St }`],
    ['ab: [1, 2],', 20_000, (n) => `{ ${'ab: [1, 2], '.repeat(n)}tail`],
    ['ab: x, 3,', 25_000, (n) => `{ ${'ab: x, 3, '.repeat(n)}}`],
  ];
  for (const [label, size, makeInput] of shapes) assertLinearTime({ label, size, makeInput, run: redactText });
});

test('a stray or unclosed bracket never turns a comma tail into a trusted terminator', () => {
  assert.equal(
    redactText('[t] p { address: Flat 2, Floor: 3 [x, 12 Baker St }').text,
    `[t] p { address: ${REDACTED} }`,
  );
  assert.equal(
    redactText('[t] p { address: Flat 2, Floor: 3 {x, 12 Baker St }').text,
    `[t] p { address: ${REDACTED}`,
  );
  assert.equal(redactText('stray { email: a@b.co, method: password').text, `stray { email: ${REDACTED}`);
});

test('a value inside a [ level that } force-closes trusts none of its commas', () => {
  const cases = [
    ['{ items: [ address: Flat 2, Floor: 3 [x, 12 Baker St }', '12 Baker St'],
    ['{ items: [ address: Flat 2, Floor: 3 [x, 12 Baker St ] }', '12 Baker St'],
    ['{ note: [x, address: Flat 2, Floor: 3 [y, 12 Baker St }', '12 Baker St'],
    ['{ a: { b: [ email: x, k: 1 [y, secret } }', 'secret'],
  ];
  for (const [line, tail] of cases) {
    const { text } = redactText(line);
    assert.ok(!text.includes(tail), `leaked: ${text}`);
    assert.ok(text.includes(REDACTED), line);
  }
});

test('many short lines redact in linear time', () => {
  // Cheaper lines need more of them for t(4N) to reach the helper's minimum.
  for (const [unit, size] of [['\n', 1024 * 1024], ['a\n', 128 * 1024], ['email: a@b\n', 256 * 1024]]) {
    const makeInput = (bytes) => unit.repeat(Math.floor(bytes / unit.length));
    assertLinearTime({ label: JSON.stringify(unit), size, makeInput, run: redactText });
  }
});

test('a version key exempts only its version token, so later cards, IPs and phones are masked', () => {
  const cases = [
    ['{ items: [ app_version: 4.12.0, card: 4111111111111111 [x }', '4111111111111111'],
    ['{ a: [ app_version: 4.12.0, ip: 10.1.2.3, k: 1 [y }', '10.1.2.3'],
    ['[t] purchase { app_version: 4.12.0, note: paid, card 4111111111111111 }', '4111111111111111'],
    ['[t] call { appVersion: 4.12.0, contact: call me, +44 20 7946 0958 }', '7946 0958'],
    ['app_version: 4.12.0, card 4111111111111111', '4111111111111111'],
    ['stray { app_version: 4.12.0, card 4111111111111111', '4111111111111111'],
  ];
  for (const [line, pii] of cases) {
    const { text } = redactText(line);
    assert.ok(!text.includes(pii), `leaked: ${text}`);
    assert.ok(text.includes('app') && text.includes('4.12.0'), `version lost: ${text}`);
  }
});

test('version tokens stay whole under a version key', () => {
  for (const sample of ['displayVersion: 4.12.0 (4120)', 'buildVersion: 4.12.0.1', 'app_version: 4.12.0-beta1',
    'version: v10.0.0.2', '{ appVersion: 4.12.0.1, user_tier: gold }', 'message: {"buildVersion":"4.12.0.1","x":1}']) {
    assert.equal(redactText(sample).text, sample);
  }
  assert.equal(redactValue({ buildVersion: '4.12.0.1' }).value.buildVersion, '4.12.0.1');
  assert.equal(redactValue({ displayVersion: '4.12.0 (4120)' }).value.displayVersion, '4.12.0 (4120)');
  const mixed = redactValue({ appVersion: '4.12.0, card 4111111111111111' }).value.appVersion;
  assert.ok(!mixed.includes('4111111111111111'), mixed);
});

test('a card, phone or IP that starts inside a version-like value but runs past the version token is masked', () => {
  const text = [
    ['appVersion: 4111 1111 1111 1111', '4111 1111 1111 1111'],
    ['appVersion: 44 20 7946 0958', '7946 0958'],
    ['appVersion: 4111111111111111', '4111111111111111'],
    ['appVersion: 4.12.0 (4111111111111111)', '4111111111111111', '4.12.0'],
    ['appVersion: "4.12.0" (4111111111111111)', '4111111111111111', '"4.12.0"'],
    ['appVersion: Build 4111111111111111', '4111111111111111'],
    ['osVersion: Android 14 (10.1.2.3)', '10.1.2.3', 'Android 14'],
    ['buildVersion: 4.12.0 (10.1.2.3)', '10.1.2.3', '4.12.0'],
    ['appVersion: ip 10.1.2.3', '10.1.2.3'],
    ['app_version: 4.12.0, 10.1.2.3', '10.1.2.3', '4.12.0'],
    ['versions: [10.1.2.3, 4.12.0]', '10.1.2.3', '4.12.0'],
    ['displayVersion: 4.12.0 (4120) 7946 0958', '7946 0958'],
    ['app_version: 4.12.0, 06.12.34.56.78', '06.12.34.56.78', '4.12.0'],
    ['appVersion: 4.12.0 (4120), 44.20.7946.0958', '44.20.7946.0958', '4.12.0 (4120)'],
    ['appVersion: Mobile 06.12.34.56.78', '06.12.34.56.78'],
    ['versions: [06.12.34.56.78]', '06.12.34.56.78'],
  ];
  for (const [line, pii, version] of text) {
    const out = redactText(line).text;
    assert.ok(!out.includes(pii), `leaked: ${out}`);
    if (version) assert.ok(out.includes(version), `version lost: ${out}`);
  }
  const objects = [
    [{ appVersion: '4111111111111111' }, '4111111111111111'],
    [{ appVersion: '4111 1111 1111 1111' }, '4111 1111 1111 1111'],
    [{ appVersion: '4.12.0 (4111111111111111)' }, '4111111111111111'],
    [{ osVersion: 'Android 14 (10.1.2.3)' }, '10.1.2.3'],
    [{ appVersion: '4.12.0\n+44 20 7946 0958' }, '7946 0958'],
    [{ appVersion: '06.12.34.56.78 x' }, '06.12.34.56.78'],
    [{ appVersion: 'Mobile 06.12.34.56.78' }, '06.12.34.56.78'],
    [{ appVersion: '06.12.34.56.78\nx' }, '06.12.34.56.78'],
  ];
  for (const [value, pii] of objects) {
    const out = JSON.stringify(redactValue(value).value);
    assert.ok(!out.includes(pii), `leaked: ${out}`);
  }
});

test('named versions, version lists and trailing words keep the version under a version key', () => {
  for (const line of ['webview_version: Chrome/120.0.0.0', 'osVersion: Android 14', 'os_version: iOS 17.5.1',
    'webview_versions: Chrome/120.0.0.0, Chrome/121.0.0.0', 'versions: [4.12.0, 4.13.0-beta1]', 'app_version: 4.12.0, 4.13.0',
    'displayVersion: 10.0.0.2 (4120, arm64)', 'buildVersion: 4.12.0.1 (release build)', 'version: 2.0.0+build.7',
    'ua_version: okhttp/4.12.0 (Linux; Android 14)', 'version: 2024.11.15.10']) {
    assert.equal(redactText(line).text, line);
  }
  for (const value of [{ buildVersion: '4.12.0.1 (release build)' }, { buildVersion: '4.12.0.1 build 7' },
    { displayVersion: '10.0.0.2 (4120, arm64)' }, { webviewVersion: 'Chrome/120.0.0.0' }, { osVersion: 'Android 14' },
    { versions: ['4.12.0.1', '4.13.0.2'] }, { buildVersion: ' 4.12.0.1 ' }, { version: '2024.11.15.10' }]) {
    assert.deepEqual(redactValue(value).value, value);
  }
  const text = redactText('displayVersion: 4.12.0.1 (release build)\n{"buildVersion":"4.12.0.1 (release build)"}').text;
  assert.ok(!text.includes(REDACTED), text);
});

test('version values stay linear on long adversarial lines', () => {
  const size = 512 * 1024;
  const fill = (prefix, unit) => (bytes) => prefix + unit.repeat(Math.floor((bytes - prefix.length) / unit.length));
  const lines = [fill('version: ', '1.1, '), fill('version: ', 'a 1, '), fill('appVersion: 4.12.0 ', '('),
    fill('', 'appVersion: 4.12.0.1 '), fill('version: ', 'a'), fill('version: Chrome/', '1.'), fill('version: 1.2', '-a'),
    fill('version: 1.2', ', a/1.2'), fill('version: "1.2" ', '(1'), fill('version: 1.2', '-4111111111111'),
    fill('version: 1.2', '_3'), fill('', 'a-4111111111111111 ')];
  for (const makeInput of lines) {
    assertLinearTime({ label: JSON.stringify(makeInput(64).slice(0, 30)), size, makeInput, run: redactText });
  }
  // The cheapest shape repeats so that t(4N) reaches the helper's minimum.
  assertLinearTime({ label: '"x_x_"', size, makeInput: fill('', 'x_'), run: redactText, repeat: 3 });
  const makeValue = (bytes) => ({ appVersion: fill('', '1.1, ')(bytes) });
  assertLinearTime({ label: 'appVersion value', size, makeInput: makeValue, run: redactValue });
});

test('PII glued with `+` and a digit after a version token is masked', () => {
  const text = [
    ['webview_version: Chrome/120.0.0.0+020-7946-0958', '7946-0958'],
    ['versions: [Chrome/10.1.2.3+020-7946-0958]', '7946-0958'],
    ['app_version: 4.12.0, Chrome/10.1.2.3+44.20.7946.0958', '44.20.7946.0958'],
  ];
  for (const [line, pii] of text) {
    const out = redactText(line).text;
    assert.ok(!out.includes(pii), `leaked: ${out}`);
  }
  const objects = [
    [{ appVersion: '10.0.0.2+378282246310005 x' }, '378282246310005'],
    [{ appVersion: '4.2.0.1+44.20.7946.0958,' }, '44.20.7946.0958'],
  ];
  for (const [value, pii] of objects) {
    const out = JSON.stringify(redactValue(value).value);
    assert.ok(!out.includes(pii), `leaked: ${out}`);
  }
  assert.equal(redactText('version: 2.0.0+build.7').text, 'version: 2.0.0+build.7');
});

test('a card glued with `_`, or with `-` after a letter or digit, is masked and the version kept', () => {
  const text = [
    ['app_version: 4.12.0_4111111111111111', '4.12.0_'],
    ['app_version: 4.12.0_debug_4111111111111111', '4.12.0_debug_'],
    ['app_version: 4.12.0-4111111111111111', '4.12.0-'],
    ['note: x_4111111111111111', 'x_'],
    ['note: x-4111111111111111', 'x-'],
  ];
  for (const [line, kept] of text) {
    const out = redactText(line).text;
    assert.ok(!out.includes('4111111111111111'), `leaked: ${out}`);
    assert.ok(out.includes(kept), `version lost: ${out}`);
  }
  for (const value of [{ appVersion: '4.12.0_4111111111111111' }, { appVersion: '4.12.0-4111111111111111 x' }]) {
    const out = JSON.stringify(redactValue(value).value);
    assert.ok(!out.includes('4111111111111111') && out.includes('4.12.0'), out);
  }
  // A grouped card is not matched after `-`: a rejected match started there would swallow the start of this card.
  const swallowed = redactText('appVersion = 4.12.0 (4120) 020-7946-0958 4111 1111 1111 1111').text;
  assert.ok(!swallowed.includes('1111 1111 1111') && !swallowed.includes('7946-0958'), swallowed);
  // A leading `-` with nothing glued before it is a sign, as in a negative 64-bit id.
  assert.equal(redactText('n: -4111111111111111').text, 'n: -4111111111111111');
});

test('build parts and `_` or `-` glued ids that are not PII stay whole', () => {
  for (const line of ['app_version: 4.12.0_debug', 'app_version: 4.12.0-beta1', 'app_version: 4.12.0_rc2',
    'app_version: 4.12.0_20251030065648', 'note: id_1700000000000000', 'note: x_20251030065648',
    'app_version: 4.12.0_2024.11.15.1030', 'versions: [4.12.0, 4.13.0_rc2]',
    'os_version: 4.12.0-20251030065648, Chrome/120.0.0.0', 'versions: [4.12.0, 4.13.0_2024.11.15.1030]']) {
    assert.equal(redactText(line).text, line);
  }
});

test('Ruling 49: a `Name/a.b.c.d` item of a version-key comma list is kept', () => {
  for (const line of ['app_version: 4.12.0, Chrome/10.1.2.3', 'versions: [Chrome/10.1.2.3]']) {
    assert.equal(redactText(line).text, line);
  }
});
