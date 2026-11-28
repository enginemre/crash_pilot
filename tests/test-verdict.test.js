import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, mkdirSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readVerdict } from '../scripts/lib/test-verdict.js';
import { assertLinearTime } from './helpers/linear-time.js';

const FIXTURES = fileURLToPath(new URL('./fixtures/junit/', import.meta.url));
const CLI = fileURLToPath(new URL('../scripts/test-verdict.js', import.meta.url));
const TEST_CLASS = 'com.example.crashpilot.checkout.CartViewModelTest';
const RESULTS_DIR = 'app/build/test-results/testDebugUnitTest';
const MARKER = '.crashpilot/marker';
const XML_SECONDS = 1_800_000_000;
const tempDirs = [];
after(() => tempDirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function makeRoot() {
  const root = mkdtempSync(join(tmpdir(), 'crashpilot-verdict-'));
  tempDirs.push(root);
  return root;
}

function setTime(path, seconds) {
  utimesSync(path, seconds, seconds);
}

/** Places XML text in the Gradle results directory and writes the --after marker `markerOffset` seconds after it. */
function placeXml(root, xml, { name = `TEST-${TEST_CLASS}.xml`, markerOffset = -10 } = {}) {
  mkdirSync(join(root, RESULTS_DIR), { recursive: true });
  mkdirSync(join(root, '.crashpilot'), { recursive: true });
  const xmlPath = join(root, RESULTS_DIR, name);
  writeFileSync(xmlPath, xml);
  setTime(xmlPath, XML_SECONDS);
  writeFileSync(join(root, MARKER), '');
  setTime(join(root, MARKER), XML_SECONDS + markerOffset);
}

function copyFixture(root, fixture, { name = `TEST-${TEST_CLASS}.xml` } = {}) {
  mkdirSync(join(root, RESULTS_DIR), { recursive: true });
  const xmlPath = join(root, RESULTS_DIR, name);
  copyFileSync(join(FIXTURES, fixture), xmlPath);
  setTime(xmlPath, XML_SECONDS);
}

function writeMarker(root, markerOffset) {
  mkdirSync(join(root, '.crashpilot'), { recursive: true });
  writeFileSync(join(root, MARKER), '');
  setTime(join(root, MARKER), XML_SECONDS + markerOffset);
}

function request(root, extra = {}) {
  return { root, moduleDir: 'app', testTask: 'testDebugUnitTest', testClass: TEST_CLASS, after: MARKER, ...extra };
}

/** Copies one fixture into a fresh root, and returns the verdict read from it. */
function verdictOf(fixture, { markerOffset = -10, ...extra } = {}) {
  const root = makeRoot();
  copyFixture(root, fixture);
  writeMarker(root, markerOffset);
  return readVerdict(request(root, extra));
}

function runCli(args) {
  return spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
}

const GOOD_ARGS = ['/some/root', 'app', 'testDebugUnitTest', TEST_CLASS, `--after=${MARKER}`];

test('red when a case has <failure>', () => {
  const verdict = verdictOf('red-failure.xml');
  assert.equal(verdict.status, 'red');
  assert.deepEqual(verdict.files, [`${RESULTS_DIR}/TEST-${TEST_CLASS}.xml`]);
  assert.deepEqual([verdict.tests, verdict.failures, verdict.errors, verdict.skipped], [2, 1, 0, 0]);
  assert.deepEqual(verdict.cases[0], {
    name: 'expiredCouponIsRejectedNotThrown',
    outcome: 'failed',
    type: 'java.lang.IllegalStateException',
    message: 'java.lang.IllegalStateException: Coupon expired',
  });
  assert.deepEqual(verdict.cases[1], { name: 'validCouponIsApplied', outcome: 'passed', type: null, message: null });
  assert.equal(verdict.expectMatched, null);
});

test('red when a case has <error>', () => {
  const verdict = verdictOf('red-error.xml');
  assert.equal(verdict.status, 'red');
  assert.deepEqual([verdict.tests, verdict.failures, verdict.errors], [1, 0, 1]);
  assert.equal(verdict.cases[0].outcome, 'error');
  assert.equal(verdict.cases[0].type, 'java.lang.NullPointerException');
  assert.equal(verdict.cases[0].message, 'Cannot invoke "String.length()" because "s" is null');
});

test('green when tests>0 and no failure or error, and CDATA content is not parsed as elements', () => {
  const verdict = verdictOf('green.xml');
  assert.equal(verdict.status, 'green');
  assert.deepEqual([verdict.tests, verdict.failures, verdict.errors, verdict.skipped], [2, 0, 0, 0]);
  assert.deepEqual(verdict.cases.map((c) => c.outcome), ['passed', 'passed']);
});

test('no-tests when tests="0"', () => {
  const verdict = verdictOf('zero-tests.xml');
  assert.equal(verdict.status, 'no-tests');
  assert.deepEqual([verdict.tests, verdict.cases.length], [0, 0]);
});

test('no-tests when every case is skipped', () => {
  const verdict = verdictOf('all-skipped.xml');
  assert.equal(verdict.status, 'no-tests');
  assert.deepEqual([verdict.tests, verdict.skipped], [2, 2]);
  assert.deepEqual(verdict.cases.map((c) => c.outcome), ['skipped', 'skipped']);
});

test('not-run when no TEST-<class>.xml exists', () => {
  const root = makeRoot();
  writeMarker(root, -10);
  const verdict = readVerdict(request(root));
  assert.equal(verdict.status, 'not-run');
  assert.deepEqual(verdict.files, []);
});

test('not-run when only another class has a result file', () => {
  const root = makeRoot();
  placeXml(root, '<testsuite name="x" tests="1"><testcase name="a"/></testsuite>', { name: 'TEST-com.example.Other.xml' });
  assert.equal(readVerdict(request(root)).status, 'not-run');
});

test('stale when the XML mtime is not newer than --after', () => {
  assert.equal(verdictOf('red-failure.xml', { markerOffset: 10 }).status, 'stale');
  assert.equal(verdictOf('red-failure.xml', { markerOffset: 0 }).status, 'stale');
  assert.equal(verdictOf('red-failure.xml', { markerOffset: -1 }).status, 'red');
});

test('stale is reported before parsing, so an old broken XML is stale and not an error', () => {
  const root = makeRoot();
  copyFixture(root, 'malformed-truncated.xml');
  writeMarker(root, 10);
  assert.equal(readVerdict(request(root)).status, 'stale');
});

test('a stale nested file makes the whole verdict stale', () => {
  const root = makeRoot();
  copyFixture(root, 'nested-outer.xml');
  copyFixture(root, 'nested-inner.xml', { name: `TEST-${TEST_CLASS}$Inner.xml` });
  setTime(join(root, RESULTS_DIR, `TEST-${TEST_CLASS}$Inner.xml`), XML_SECONDS - 100);
  writeMarker(root, -10);
  assert.equal(readVerdict(request(root)).status, 'stale');
});

test('includes nested TEST-<class>$Inner.xml files and sums their counts', () => {
  const root = makeRoot();
  copyFixture(root, 'nested-outer.xml');
  copyFixture(root, 'nested-inner.xml', { name: `TEST-${TEST_CLASS}$Inner.xml` });
  copyFixture(root, 'green.xml', { name: `TEST-${TEST_CLASS}Helper.xml` });
  writeMarker(root, -10);
  const verdict = readVerdict(request(root));
  assert.equal(verdict.status, 'red');
  assert.deepEqual(verdict.files, [`${RESULTS_DIR}/TEST-${TEST_CLASS}.xml`, `${RESULTS_DIR}/TEST-${TEST_CLASS}$Inner.xml`]);
  assert.deepEqual([verdict.tests, verdict.failures, verdict.errors, verdict.skipped], [3, 1, 0, 0]);
  assert.deepEqual(verdict.cases.map((c) => c.name), ['outerPasses', 'innerPasses', 'innerFails']);
});

test('expectMatched is true on an exact type and on a simple-name match', () => {
  assert.equal(verdictOf('red-failure.xml', { expect: 'java.lang.IllegalStateException' }).expectMatched, true);
  assert.equal(verdictOf('red-failure.xml', { expect: 'IllegalStateException' }).expectMatched, true);
});

test('expectMatched is true when the message or body contains the expected text', () => {
  const verdict = verdictOf('assertion-wrapped.xml', { expect: 'java.lang.IllegalStateException' });
  assert.equal(verdict.status, 'red');
  assert.equal(verdict.cases[0].type, 'org.opentest4j.AssertionFailedError');
  assert.equal(verdict.expectMatched, true);
  const root = makeRoot();
  placeXml(root, '<testsuite name="x" tests="1"><testcase name="a"><failure message="m" type="t.Wrapper">cause: IllegalStateException here</failure></testcase></testsuite>');
  assert.equal(readVerdict(request(root, { expect: 'IllegalStateException' })).expectMatched, true);
});

test('expectMatched is false for another exception, and null without expect', () => {
  const mockk = verdictOf('mockk-failure.xml', { expect: 'java.lang.IllegalStateException' });
  assert.equal(mockk.status, 'red');
  assert.equal(mockk.expectMatched, false);
  assert.equal(verdictOf('mockk-failure.xml').expectMatched, null);
});

test('expectMatched is false when no case failed', () => {
  assert.equal(verdictOf('green.xml', { expect: 'IllegalStateException' }).expectMatched, false);
});

test('expectMatched is false for an unrelated exception name', () => {
  assert.equal(verdictOf('red-failure.xml', { expect: 'IllegalArgumentException' }).expectMatched, false);
});

test('decodes the five named entities and decimal and hex character references', () => {
  const verdict = verdictOf('entities.xml');
  assert.equal(verdict.cases[0].name, 'a < b && c');
  assert.equal(verdict.cases[0].message, '<a> & "q" \'s\' AB \u{1F600} &lt; &#9999999999;');
});

test('message is capped at 300 characters', () => {
  const root = makeRoot();
  const long = 'x'.repeat(1000);
  placeXml(root, `<testsuite name="s" tests="1"><testcase name="a"><failure message="${long}" type="t.E">b</failure></testcase></testsuite>`);
  assert.equal(readVerdict(request(root)).cases[0].message, 'x'.repeat(300));
});

test('message cap does not split a surrogate pair', () => {
  const root = makeRoot();
  const long = `${'x'.repeat(299)}\u{1F600}tail`;
  placeXml(root, `<testsuite name="s" tests="1"><testcase name="a"><failure message="${long}" type="t.E"/></testcase></testsuite>`);
  assert.equal(readVerdict(request(root)).cases[0].message, 'x'.repeat(299));
});

test('failure without type or message gives nulls', () => {
  const root = makeRoot();
  placeXml(root, '<testsuite name="s" tests="1"><testcase name="a"><failure/></testcase></testsuite>');
  const [only] = readVerdict(request(root)).cases;
  assert.deepEqual(only, { name: 'a', outcome: 'failed', type: null, message: null });
});

test('XML comments and processing instructions are skipped', () => {
  const root = makeRoot();
  placeXml(root, '<?xml version="1.0"?><!-- <testcase name="ghost"><failure/></testcase> --><testsuite name="s" tests="1"><testcase name="a"/></testsuite>');
  const verdict = readVerdict(request(root));
  assert.equal(verdict.status, 'green');
  assert.deepEqual(verdict.cases.map((c) => c.name), ['a']);
});

function assertUnreadable(fixture) {
  const root = makeRoot();
  copyFixture(root, fixture);
  writeMarker(root, -10);
  const run = runCli([root, 'app', 'testDebugUnitTest', TEST_CLASS, `--after=${MARKER}`]);
  assert.equal(run.status, 1, run.stderr);
  assert.equal(run.stdout, '');
  assert.match(run.stderr, /^crashpilot-test-verdict: .+\n$/);
  assert.equal(run.stderr.trim().split('\n').length, 1);
  assert.doesNotMatch(run.stderr, new RegExp(root));
}

test('exit 1 on malformed XML', () => {
  assertUnreadable('malformed-truncated.xml');
  assertUnreadable('malformed-mismatch.xml');
  assertUnreadable('not-junit.xml');
});

test('exit 1 when the --after file does not exist', () => {
  const root = makeRoot();
  copyFixture(root, 'green.xml');
  const run = runCli([root, 'app', 'testDebugUnitTest', TEST_CLASS, `--after=${MARKER}`]);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /^crashpilot-test-verdict: --after file not found or unreadable\n$/);
});

test('exit 1 when the XML is larger than the 16 MiB cap', () => {
  const root = makeRoot();
  placeXml(root, `<testsuite name="s" tests="0"><system-out><![CDATA[${'a'.repeat(16 * 1024 * 1024)}]]></system-out></testsuite>`);
  const run = runCli([root, 'app', 'testDebugUnitTest', TEST_CLASS, `--after=${MARKER}`]);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /^crashpilot-test-verdict: result file too large\n$/);
});

test('CLI prints the verdict as JSON and exits 0 for every status', () => {
  const root = makeRoot();
  copyFixture(root, 'red-failure.xml');
  writeMarker(root, -10);
  const run = runCli([root, 'app', 'testDebugUnitTest', TEST_CLASS, `--after=${MARKER}`, '--expect=IllegalStateException']);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stderr, '');
  assert.ok(run.stdout.endsWith('\n'));
  const out = JSON.parse(run.stdout);
  assert.equal(out.status, 'red');
  assert.equal(out.expectMatched, true);
  writeMarker(root, 10);
  const stale = runCli([root, 'app', 'testDebugUnitTest', TEST_CLASS, `--after=${MARKER}`]);
  assert.equal(stale.status, 0);
  assert.equal(JSON.parse(stale.stdout).status, 'stale');
});

test('exit 2 on a wrong argument count or an unknown option', () => {
  for (const args of [[], GOOD_ARGS.slice(0, 4), [...GOOD_ARGS, 'extra'], [...GOOD_ARGS, '--bogus=1'], GOOD_ARGS.slice(0, 4).concat('--expect=X')]) {
    const run = runCli(args);
    assert.equal(run.status, 2, args.join(' '));
    assert.equal(run.stdout, '');
    assert.match(run.stderr, /^crashpilot-test-verdict: .*usage: test-verdict\.js/);
  }
});

function assertRefused(replacement, label) {
  const args = [...GOOD_ARGS];
  for (const [index, value] of Object.entries(replacement)) args[index] = value;
  const run = runCli(args);
  assert.equal(run.status, 2, `${label}: ${run.stderr}`);
  assert.equal(run.stdout, '');
  assert.match(run.stderr, /^crashpilot-test-verdict: /);
}

test('exit 2 on a bad moduleDir', () => {
  const bad = ['..', '../app', 'app/..', 'app/../x', '/abs', 'app/', '', 'a b', 'app;rm', 'app//x', 'a\\b', '$(x)'];
  for (const moduleDir of bad) assertRefused({ 1: moduleDir }, `moduleDir ${JSON.stringify(moduleDir)}`);
});

// Fix maps only files under `<moduleDir>/src/main/`, so a root module (`.`) is never a moduleDir it passes.
test('exit 2 on a dot segment in moduleDir, the root module included', () => {
  for (const moduleDir of ['.', './app', 'app/.', 'feature/./cart']) assertRefused({ 1: moduleDir }, `moduleDir ${JSON.stringify(moduleDir)}`);
});

test('accepts a nested moduleDir and dots inside a segment', () => {
  for (const moduleDir of ['feature/cart', 'a-b/c_d/e.f', '.hidden', 'a..b']) {
    const root = makeRoot();
    writeMarker(root, -10);
    const run = runCli([root, moduleDir, 'testDebugUnitTest', TEST_CLASS, `--after=${MARKER}`]);
    assert.equal(run.status, 0, `${moduleDir}: ${run.stderr}`);
    assert.equal(JSON.parse(run.stdout).status, 'not-run');
  }
});

test('exit 2 on a bad testTask', () => {
  for (const task of ['assemble', 'testDebugUnitTest/..', 'test Debug', 'Test', 'test$', ':app:testDebugUnitTest', '']) {
    assertRefused({ 2: task }, `testTask ${JSON.stringify(task)}`);
  }
});

test('accepts the bare test task and flavored variants', () => {
  for (const testTask of ['test', 'testDebugUnitTest', 'testFreeReleaseUnitTest']) {
    const root = makeRoot();
    writeMarker(root, -10);
    assert.equal(readVerdict(request(root, { testTask })).status, 'not-run');
  }
});

test('exit 2 on a bad testClass', () => {
  const bad = ['', '1abc', 'a..b', '.a', 'a.', 'a/b', '../x', 'a b', 'a*', 'a.b-c', 'a\\b'];
  for (const testClass of bad) assertRefused({ 3: testClass }, `testClass ${JSON.stringify(testClass)}`);
});

test('exit 2 on a bad --after', () => {
  const bad = ['--after=', '--after=/etc/passwd', '--after=../x', '--after=a/../../x', '--after=a/..', '--after=C:\\x'];
  for (const after of bad) assertRefused({ 4: after }, `after ${JSON.stringify(after)}`);
});

test('exit 2 on a bad --expect', () => {
  assertRefused({ 5: '--expect=' }, 'empty expect');
  assertRefused({ 5: `--expect=${'x'.repeat(201)}` }, 'long expect');
});

test('the lib refuses the same bad values with a usage error', () => {
  const root = makeRoot();
  writeMarker(root, -10);
  for (const bad of [{ moduleDir: '../x' }, { testTask: 'assemble' }, { testClass: 'a..b' }, { after: '../x' }, { after: 'a\0b' }, { expect: '' }]) {
    assert.throws(() => readVerdict(request(root, bad)), { name: 'UsageError' });
  }
});

test('the XML path comes from moduleDir, testTask and testClass only', () => {
  const root = makeRoot();
  mkdirSync(join(root, 'feature/cart/build/test-results/testReleaseUnitTest'), { recursive: true });
  const rel = `feature/cart/build/test-results/testReleaseUnitTest/TEST-${TEST_CLASS}.xml`;
  copyFileSync(join(FIXTURES, 'green.xml'), join(root, rel));
  setTime(join(root, rel), XML_SECONDS);
  writeMarker(root, -10);
  const verdict = readVerdict(request(root, { moduleDir: 'feature/cart', testTask: 'testReleaseUnitTest' }));
  assert.equal(verdict.status, 'green');
  assert.deepEqual(verdict.files, [rel]);
  assert.equal(readVerdict(request(root)).status, 'not-run');
});

function makeCasesXml(bytes) {
  const caseXml = (index) => `<testcase name="t${index}" classname="C" time="0.001"><failure message="m &lt; ${index} &amp; x" type="java.lang.IllegalStateException">java.lang.IllegalStateException: m\n\tat a.b.C.run(C.kt:${index})\n\tat a.b.C.go(C.kt:2)\n</failure></testcase>\n`;
  const parts = ['<testsuite name="C" tests="0">\n'];
  let size = 0;
  for (let index = 0; size < bytes; index += 1) {
    const piece = caseXml(index);
    parts.push(piece);
    size += piece.length;
  }
  parts.push('<system-out><![CDATA[x]]></system-out></testsuite>');
  return parts.join('');
}

function makeHostileXml(bytes) {
  const piece = '<!-- c --><![CDATA[<testcase>]]><testcase name="&amp;&amp;&#x41;&#65;" a="b" c=\'d\'/>&amp;<x y="1">&lt;</x>';
  const body = piece.repeat(Math.ceil(bytes / piece.length));
  return `<testsuite name="C" tests="0">${body}</testsuite>`;
}

function linearInput(makeXml) {
  return (bytes) => {
    const root = makeRoot();
    placeXml(root, makeXml(bytes));
    return request(root);
  };
}

test('parses a 4 MiB XML in linear time', () => {
  const mebibyte = 1024 * 1024;
  const big = linearInput(makeCasesXml)(4 * mebibyte);
  assert.equal(readVerdict(big).status, 'red');
  assertLinearTime({ label: 'cases', size: mebibyte, makeInput: linearInput(makeCasesXml), run: (input) => readVerdict(input) });
  assertLinearTime({ label: 'hostile', size: mebibyte, makeInput: linearInput(makeHostileXml), run: (input) => readVerdict(input) });
});

// Attribute text that is not a valid name="value" pair must be skipped in one pass, not re-scanned from every offset.
const HOSTILE_ATTRIBUTE_TEXT = {
  'long token without =': (bytes) => 'x'.repeat(bytes),
  'many = without a quoted value': (bytes) => 'a= '.repeat(Math.ceil(bytes / 3)),
  'many tokens without =': (bytes) => 'ab '.repeat(Math.ceil(bytes / 3)),
};

for (const [label, makeText] of Object.entries(HOSTILE_ATTRIBUTE_TEXT)) {
  for (const [place, wrap] of [
    ['testcase', (text) => `<testcase name="a" ${text}/>`],
    ['failure', (text) => `<testcase name="a"><failure message="m" ${text}>b</failure></testcase>`],
  ]) {
    test(`attribute text in <${place}>: ${label} is parsed in linear time`, () => {
      const mebibyte = 1024 * 1024;
      const makeXml = (bytes) => `<testsuite name="C">${wrap(makeText(bytes))}</testsuite>`;
      const makeInput = linearInput(makeXml);
      const first = readVerdict(makeInput(4 * mebibyte)).cases[0];
      assert.equal(first.name, 'a');
      assertLinearTime({ label: `${place} ${label}`, size: mebibyte, makeInput, run: (input) => readVerdict(input) });
    });
  }
}

test('attributes still parse next to garbage text', () => {
  const root = makeRoot();
  placeXml(root, '<testsuite name="s"><testcase junk = x "q" name="a" =y><failure bad type="t.E" message=\'m "1"\' /></testcase></testsuite>');
  assert.deepEqual(readVerdict(request(root)).cases, [{ name: 'a', outcome: 'failed', type: 't.E', message: 'm "1"' }]);
});

test('element and attribute names that match Object.prototype keys are plain names', () => {
  const root = makeRoot();
  placeXml(root, '<testsuite name="s"><testcase name="a" __proto__="x" constructor="y"><constructor/><toString></toString><failure message="m" type="t.E"/></testcase></testsuite>');
  const verdict = readVerdict(request(root));
  assert.equal(verdict.status, 'red');
  assert.deepEqual(verdict.cases, [{ name: 'a', outcome: 'failed', type: 't.E', message: 'm' }]);
});

test('a failure or error overrides an earlier <skipped> in the same case', () => {
  for (const [children, outcome] of [
    ['<skipped/><failure message="m" type="t.F"/>', 'failed'],
    ['<skipped message="s"></skipped><error message="m" type="t.F">body</error>', 'error'],
    ['<failure message="m" type="t.F"/><skipped/>', 'failed'],
    ['<skipped/>', 'skipped'],
  ]) {
    const root = makeRoot();
    placeXml(root, `<testsuite name="s"><testcase name="a">${children}</testcase></testsuite>`);
    const verdict = readVerdict(request(root));
    assert.equal(verdict.cases[0].outcome, outcome, children);
    assert.equal(verdict.status, outcome === 'skipped' ? 'no-tests' : 'red', children);
  }
});

test('the override keeps the failing child body for --expect', () => {
  const root = makeRoot();
  placeXml(root, '<testsuite name="s"><testcase name="a"><skipped/><failure message="m" type="t.F">cause IllegalStateException</failure></testcase></testsuite>');
  assert.equal(readVerdict(request(root, { expect: 'IllegalStateException' })).expectMatched, true);
});

function findNestedTestFiles(directory, relative = '') {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(relative, entry.name);
    if (entry.isDirectory()) return findNestedTestFiles(join(directory, entry.name), path);
    return relative !== '' && entry.name.endsWith('.test.js') ? [path] : [];
  });
}

// package.json runs tests/*.test.js, because node --test would also run scripts/test-verdict.js as a test.
test('no *.test.js file sits below a subdirectory of tests/, where npm test would skip it', () => {
  assert.deepEqual(findNestedTestFiles(fileURLToPath(new URL('./', import.meta.url))), []);
});

test('many unterminated constructs are rejected with a read error', () => {
  const root = makeRoot();
  placeXml(root, `<testsuite name="C">${'<![CDATA['.repeat(100_000)}`);
  assert.throws(() => readVerdict(request(root)), { name: 'ReadError' });
});
