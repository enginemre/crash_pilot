import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scoreIssues, DEFAULT_CRITICAL_FLOWS } from '../scripts/lib/triage-score.js';

const flat = (value) => Array.from({ length: 24 }, () => value);
const issue = (id, users, extra = {}) => ({
  id, title: `Issue ${id}`, impactedUsers: users, totalUsers: 10_000, firstSeenVersion: '4.10.0', signals: [],
  hourly: flat(1), blamed: { file: 'Misc.kt', symbol: 'com.example.Misc.run' }, breadcrumbs: [],
  confidence: { symbolicatedFrame: true, localFileFound: true, consistentEvents: true }, ...extra,
});
const run = (issues, options = {}) => scoreIssues({ latestVersion: '4.12.0', issues, ...options });
const byId = (result, id) => result.rows.find((row) => row.id === id);

test('a critical flow forces P0 even with Low confidence and few users', () => {
  const rows = run([issue('a', 3, { blamed: { file: 'app/checkout/CartViewModel.kt', symbol: 'x.CartViewModel.applyCoupon' }, confidence: { symbolicatedFrame: false } }), issue('b', 900)]);
  const row = byId(rows, 'a');
  assert.equal(row.priority, 'P0');
  assert.equal(row.blastRadius.criticalFlow, 'checkout');
  assert.equal(row.confidence.level, 'Low');
});

test('flows match breadcrumbs and title, case-insensitively, and config extends the defaults', () => {
  assert.deepEqual(DEFAULT_CRITICAL_FLOWS, ['startup', 'auth', 'checkout']);
  const rows = run([issue('a', 3, { breadcrumbs: ['User tapped PaymentSheet'] })], { criticalFlows: ['paymentsheet'] });
  assert.equal(byId(rows, 'a').blastRadius.criticalFlow, 'paymentsheet');
  assert.equal(byId(run([issue('b', 3, { title: 'Crash on Startup' })]), 'b').priority, 'P0');
});

test('top-decile users with a regression is P0; without R or T it is P1 at most', () => {
  const many = Array.from({ length: 10 }, (_, i) => issue(`i${i}`, 10 + i));
  const top = many[9];
  assert.equal(byId(run(many.map((x) => (x === top ? { ...x, signals: ['SIGNAL_REGRESSED'] } : x))), 'i9').priority, 'P0');
  assert.equal(byId(run(many), 'i9').priority, 'P1');
});

test('regression comes from signals, first-seen version, or a version jump', () => {
  assert.equal(byId(run([issue('a', 5, { signals: ['SIGNAL_FRESH'] })]), 'a').blastRadius.regression, true);
  assert.equal(byId(run([issue('b', 5, { firstSeenVersion: '4.12.0' })]), 'b').blastRadius.regression, true);
  assert.equal(byId(run([issue('c', 5, { perVersionUsers: { '4.11.0': 10, '4.12.0': 40 } })]), 'c').blastRadius.regression, true);
  assert.equal(byId(run([issue('d', 5, { perVersionUsers: { '4.11.0': 30, '4.12.0': 40 } })]), 'd').blastRadius.regression, false);
});

test('acceleration compares the last 6h with the earlier 18h and needs minimum volume', () => {
  const rising = [...flat(1).slice(0, 18), 5, 5, 5, 5, 5, 5];
  assert.equal(byId(run([issue('a', 5, { hourly: rising })]), 'a').blastRadius.acceleration, true);
  assert.equal(byId(run([issue('b', 5, { hourly: flat(5) })]), 'b').blastRadius.acceleration, false);
  const tiny = [...flat(0).slice(0, 18), 1, 0, 0, 0, 0, 0];
  assert.equal(byId(run([issue('c', 5, { hourly: tiny })]), 'c').blastRadius.acceleration, false);
  assert.equal(byId(run([issue('d', 5, { hourly: undefined })]), 'd').blastRadius.acceleration, null);
});

test('a percentage appears only with a denominator; otherwise counts and an explicit note', () => {
  const rows = run([issue('a', 120), issue('b', 80, { totalUsers: undefined })]);
  assert.equal(byId(rows, 'a').blastRadius.usersShare, 0.012);
  assert.equal(byId(rows, 'b').blastRadius.usersShare, null);
  assert.equal(byId(rows, 'b').blastRadius.denominator, 'unavailable');
  assert.equal(byId(rows, 'b').blastRadius.impactedUsers, 80);
  assert.equal(byId(rows, 'a').blastRadius.denominator, 'available');
});

test('blast radius and confidence stay separate; confidence counts the three evidence points', () => {
  const levels = [
    [{ symbolicatedFrame: true, localFileFound: true, consistentEvents: true }, 'High'],
    [{ symbolicatedFrame: true, localFileFound: true, consistentEvents: false }, 'Medium'],
    [{ symbolicatedFrame: true, localFileFound: false, consistentEvents: false }, 'Low'],
    [{}, 'Low'],
  ];
  for (const [confidence, level] of levels) {
    const row = byId(run([issue('a', 5, { confidence })]), 'a');
    assert.equal(row.confidence.level, level);
    assert.ok(!('score' in row));
  }
});

test('long tail is P3, high share is P1, and the input order does not matter', () => {
  const issues = [issue('big', 400), issue('mid', 60), ...Array.from({ length: 6 }, (_, i) => issue(`t${i}`, 2 + i))];
  const a = run(issues);
  const b = run([...issues].reverse());
  assert.deepEqual(a.rows.map((r) => [r.id, r.priority]), b.rows.map((r) => [r.id, r.priority]));
  assert.equal(byId(a, 'big').priority, 'P1');
  assert.equal(byId(a, 't0').priority, 'P3');
  assert.equal(a.rows[0].id, 'big');
});

test('empty input gives no rows; malformed issues are rejected with a fixed message', () => {
  assert.deepEqual(run([]).rows, []);
  assert.throws(() => run([{ id: 'a' }]), /impactedUsers/);
  assert.throws(() => scoreIssues({ issues: 'x' }), /issues/);
});

test('CLI prints rows, exits 2 on invalid issues and 1 on unreadable input, never echoing paths', async () => {
  const { main } = await import('../scripts/triage-score.js');
  const io = () => { const out = []; const err = []; return { out, err, stdout: { write: (t) => out.push(t) }, stderr: { write: (t) => err.push(t) } }; };
  const good = io();
  assert.equal(main(['in.json'], { ...good, read: () => Buffer.from(JSON.stringify({ latestVersion: '4.12.0', issues: [issue('a', 5)] })) }), 0);
  assert.equal(JSON.parse(good.out[0]).rows[0].id, 'a');
  const bad = io();
  assert.equal(main(['in.json'], { ...bad, read: () => Buffer.from('{"issues":[{"id":"a"}]}') }), 2);
  const junk = io();
  assert.equal(main(['/Users/x/secret.json'], { ...junk, read: () => { throw new Error('ENOENT /Users/x/secret.json'); } }), 1);
  assert.ok(!junk.err[0].includes('/Users'));
  assert.equal(main([], io()), 2);
});
