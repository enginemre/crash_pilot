import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { UsageError, judge, nextBundlePath, parseIps, readVerdict } from '../scripts/lib/xcode-verdict.js';

const tempDirs = [];
after(() => tempDirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const ID = 'CartViewModelTests/testCouponExpiredTrap()';
const caseNode = (result, children = [], id = ID) => ({
  nodeType: 'Test Case', nodeIdentifier: id, name: id.split('/')[1], result, children,
  nodeIdentifierURL: `test://com.apple.xcode/DemoShop/DemoShopTests/${id.replace('()', '')}`,
});
const plan = (...cases) => ({ testNodes: [{ nodeType: 'Test Plan', children: [{ nodeType: 'Unit test bundle', children: [{ nodeType: 'Test Suite', children: cases }] }] }] });
const failure = (name) => ({ nodeType: 'Failure Message', name });
const crashTests = (id = ID) => plan(caseNode('Failed', [failure('Crash: DemoShop at +[XCTFailableInvocation invokeStandardConventionInvocation:completion:]')], id));

const trapIps = {
  exception: { type: 'EXC_BREAKPOINT', signal: 'SIGTRAP' },
  faultingThread: 0,
  usedImages: [{ name: 'libswiftCore.dylib' }, { name: 'DemoShop.debug.dylib' }, { name: 'DemoShopTests' }],
  threads: [{ frames: [
    { symbol: '_assertionFailure(_:_:file:line:flags:)', imageIndex: 0 },
    { symbol: 'CartViewModel.applyCoupon(expired:)', sourceFile: 'CartViewModel.swift', sourceLine: 11, imageIndex: 1 },
    { symbol: 'CartViewModelTests.testCouponExpiredTrap()', sourceFile: 'CartViewModelTests.swift', sourceLine: 14, imageIndex: 2 },
  ] }],
};
const DIAG = '2026-11-28 DemoShop[1:2] DemoShop/CartViewModel.swift:11: Fatal error: Coupon expired\n';
const SWIFT_TRAP = { kind: 'swift-trap' };

test('passed case is green; the exact node is required', () => {
  assert.equal(judge({ testId: ID, tests: plan(caseNode('Passed')) }).status, 'green');
});

test('zero tests (exit 0, empty plan) is not-run, never green or red', () => {
  assert.equal(judge({ testId: ID, tests: { testNodes: [{ nodeType: 'Test Plan', result: 'unknown' }] } }).status, 'not-run');
  assert.equal(judge({ testId: ID, tests: plan(caseNode('Failed', [], 'Other/other()')) }).status, 'not-run');
});

test('a case whose name is only a prefix does not count', () => {
  assert.equal(judge({ testId: 'CartViewModelTests/testCoupon()', tests: crashTests() }).status, 'not-run');
});

test('no node and a failed build is build-failed', () => {
  assert.equal(judge({ testId: ID, tests: null, buildFailed: true }).status, 'build-failed');
});

test('skipped and expected-failure cases are no-tests', () => {
  for (const result of ['Skipped', 'Expected Failure', 'unknown']) assert.equal(judge({ testId: ID, tests: plan(caseNode(result)) }).status, 'no-tests', result);
});

test('assertion failure is red but never matches a trap expectation', () => {
  const tests = plan(caseNode('Failed', [failure('XCTAssertEqual failed: ("0") is not equal to ("99")')]));
  const verdict = judge({ testId: ID, tests }, { expect: SWIFT_TRAP, crashFile: 'CartViewModel.swift', crashLine: 11 });
  assert.equal(verdict.status, 'red');
  assert.equal(verdict.crashed, false);
  assert.equal(verdict.expectMatched, false);
  assert.equal(verdict.reproduces, false);
});

test('swift trap in the right file and line reproduces the crash', () => {
  const verdict = judge({ testId: ID, tests: crashTests(), ips: trapIps, diagnostics: DIAG }, { expect: SWIFT_TRAP, crashFile: 'CartViewModel.swift', crashLine: 11 });
  assert.equal(verdict.status, 'red');
  assert.equal(verdict.crashed, true);
  assert.deepEqual(verdict.crash.frame, { file: 'CartViewModel.swift', line: 11, symbol: 'CartViewModel.applyCoupon(expired:)' });
  assert.equal(verdict.fatalMessage, 'Coupon expired');
  assert.equal(verdict.expectMatched, true);
  assert.equal(verdict.locationMatched, true);
  assert.equal(verdict.reproduces, true);
});

test('swift trap at another line is red for another reason', () => {
  const verdict = judge({ testId: ID, tests: crashTests(), ips: trapIps }, { expect: SWIFT_TRAP, crashFile: 'CartViewModel.swift', crashLine: 21 });
  assert.equal(verdict.expectMatched, true);
  assert.equal(verdict.locationMatched, false);
  assert.equal(verdict.reproduces, false);
});

test('the first frame is never a test-bundle frame, and a missing .ips cannot reproduce', () => {
  const testOnly = { ...trapIps, threads: [{ frames: [trapIps.threads[0].frames[2]] }] };
  assert.equal(judge({ testId: ID, tests: crashTests(), ips: testOnly }, { expect: SWIFT_TRAP, crashFile: 'CartViewModelTests.swift', crashLine: 14 }).reproduces, false);
  const noIps = judge({ testId: ID, tests: crashTests(), ips: null }, { expect: SWIFT_TRAP, crashFile: 'CartViewModel.swift', crashLine: 11 });
  assert.equal(noIps.crash, null);
  assert.equal(noIps.reproduces, false);
});

test('swift-macro and compiler-generated frames are skipped', () => {
  const ips = { ...trapIps, threads: [{ frames: [
    { symbol: 'macro', sourceFile: '@__swiftmacro_x.swift', sourceLine: 5, imageIndex: 1 },
    { symbol: 'thunk', sourceFile: '/<compiler-generated>', imageIndex: 1 },
    trapIps.threads[0].frames[1],
  ] }] };
  assert.equal(judge({ testId: ID, tests: crashTests(), ips }, { expect: SWIFT_TRAP }).crash.frame.line, 11);
});

const abortIps = {
  exception: { type: 'EXC_CRASH', signal: 'SIGABRT' },
  faultingThread: 0,
  usedImages: [{ name: 'libsystem_kernel.dylib' }, { name: 'DemoShop.debug.dylib' }, { name: 'DemoShopTests' }],
  threads: [{ frames: [{ symbol: '__pthread_kill', imageIndex: 0 }] }],
  lastExceptionBacktrace: [
    { symbol: 'objc_exception_throw', imageIndex: 0 },
    { symbol: 'CartViewModel.raiseObjCException()', sourceFile: 'CartViewModel.swift', sourceLine: 29, imageIndex: 1 },
    { symbol: 'closure', sourceFile: 'ExtraTests.swift', sourceLine: 18, imageIndex: 2 },
  ],
};
const OBJC = { kind: 'objc-exception', name: 'NSInvalidArgumentException' };

test('NSException off the test stack reads the throw site from lastExceptionBacktrace', () => {
  const diagnostics = "*** Terminating app due to uncaught exception 'NSInvalidArgumentException', reason: 'bad'\n";
  const verdict = judge({ testId: ID, tests: crashTests(), ips: abortIps, diagnostics }, { expect: OBJC, crashFile: 'CartViewModel.swift', crashLine: 29 });
  assert.equal(verdict.reproduces, true);
  const other = judge({ testId: ID, tests: crashTests(), ips: abortIps, diagnostics }, { expect: { ...OBJC, name: 'NSRangeException' }, crashFile: 'CartViewModel.swift', crashLine: 29 });
  assert.equal(other.reproduces, false);
});

test('NSException on the test stack needs the explicit allow flag and reports the line as not checked', () => {
  const tests = plan(caseNode('Failed', [failure('bad (NSInvalidArgumentException)')]));
  const refused = judge({ testId: ID, tests }, { expect: OBJC });
  assert.equal(refused.reproduces, false);
  const allowed = judge({ testId: ID, tests }, { expect: OBJC, allowTestStackException: true });
  assert.equal(allowed.reproduces, true);
  assert.equal(allowed.lineChecked, false);
  assert.equal(allowed.locationMatched, null);
});

test('without --expect a red carries evidence but no match fields', () => {
  const verdict = judge({ testId: ID, tests: crashTests(), ips: trapIps });
  assert.equal(verdict.expectMatched, null);
  assert.equal(verdict.reproduces, null);
});

test('parseIps reads header line plus body, and rejects junk', () => {
  assert.equal(parseIps(`${JSON.stringify({ app_name: 'x' })}\n${JSON.stringify(trapIps)}`).faultingThread, 0);
  assert.equal(parseIps('nope'), null);
  assert.equal(parseIps(null), null);
});

function makeRoot() {
  const root = mkdtempSync(join(tmpdir(), 'crashpilot-xcv-'));
  tempDirs.push(root);
  return root;
}

test('nextBundlePath counts up per issue and never touches disk', () => {
  const root = makeRoot();
  assert.equal(nextBundlePath(root, '5f2c9a7d'), '.crashpilot/xcresult/5f2c9a7d/run-1.xcresult');
  mkdirSync(join(root, '.crashpilot/xcresult/5f2c9a7d/run-1.xcresult'), { recursive: true });
  mkdirSync(join(root, '.crashpilot/xcresult/5f2c9a7d/run-7.xcresult'));
  assert.equal(nextBundlePath(root, '5f2c9a7d'), '.crashpilot/xcresult/5f2c9a7d/run-8.xcresult');
  assert.equal(nextBundlePath(root, '../evil'), '.crashpilot/xcresult/_evil/run-1.xcresult');
});

function fakeTool(handlers) {
  return (args) => {
    const key = args.slice(0, 2).join(' ') === 'get test-results' ? 'tests' : args.slice(0, 2).join(' ') === 'get build-results' ? 'build' : args[1];
    const handler = handlers[key];
    if (!handler) throw new Error('boom /Users/x/secret');
    return handler(args);
  };
}

test('readVerdict reads tests, exports the .ips and diagnostics into temp dirs, and removes them', () => {
  const root = makeRoot();
  mkdirSync(join(root, '.crashpilot/xcresult/i1/run-1.xcresult'), { recursive: true });
  const dirs = [];
  const runTool = fakeTool({
    tests: () => JSON.stringify(crashTests()),
    attachments: (args) => {
      const out = args[args.indexOf('--output-path') + 1];
      dirs.push(out);
      writeFileSync(join(out, 'A.ips'), `{"app_name":"x"}\n${JSON.stringify(trapIps)}`);
    },
    diagnostics: (args) => {
      const out = args[args.indexOf('--output-path') + 1];
      dirs.push(out);
      mkdirSync(join(out, 'x/y'), { recursive: true });
      writeFileSync(join(out, 'x/y/StandardOutputAndStandardError.txt'), DIAG);
    },
  });
  const verdict = readVerdict({ root, bundle: '.crashpilot/xcresult/i1/run-1.xcresult', testId: ID, expect: 'swift-trap', crashFile: 'CartViewModel.swift', crashLine: 11 }, { runTool });
  assert.equal(verdict.reproduces, true);
  assert.equal(verdict.fatalMessage, 'Coupon expired');
  assert.equal(dirs.length, 2);
  for (const dir of dirs) assert.throws(() => writeFileSync(join(dir, 'x'), ''), 'temp dir is gone');
});

test('a bundle that does not exist is not-run; a build failure is build-failed', () => {
  const root = makeRoot();
  assert.equal(readVerdict({ root, bundle: '.crashpilot/xcresult/i1/run-1.xcresult', testId: ID }, { runTool: fakeTool({}) }).status, 'not-run');
  mkdirSync(join(root, '.crashpilot/xcresult/i1/run-1.xcresult'), { recursive: true });
  const runTool = fakeTool({ tests: () => JSON.stringify({ testNodes: [] }), build: () => JSON.stringify({ status: 'failed', errorCount: 2 }) });
  assert.equal(readVerdict({ root, bundle: '.crashpilot/xcresult/i1/run-1.xcresult', testId: ID }, { runTool }).status, 'build-failed');
});

test('bad arguments are usage errors', () => {
  const root = makeRoot();
  const run = (args) => () => readVerdict({ root, bundle: '.crashpilot/xcresult/i1/run-1.xcresult', testId: ID, ...args }, { runTool: fakeTool({}) });
  assert.throws(run({ testId: 'CartViewModelTests/testX' }), UsageError);
  assert.throws(run({ testId: 'a b()' }), UsageError);
  assert.throws(run({ expect: 'objc-exception' }), UsageError);
  assert.throws(run({ crashFile: 'CartViewModel.swift' }), UsageError);
  assert.throws(run({ crashFile: '../x.swift', crashLine: 3 }), UsageError);
  for (const bundle of ['/tmp/x.xcresult', '../x/run-1.xcresult', '.crashpilot/xcresult/i1/../run-1.xcresult', 'build/run-1.xcresult', '.crashpilot/xcresult/i1/other.xcresult']) {
    assert.throws(() => readVerdict({ root, bundle, testId: ID }, { runTool: fakeTool({}) }), UsageError, bundle);
  }
});

test('CLI: next-bundle prints the path, usage errors exit 2 with a fixed line, never a path', async () => {
  const { main } = await import('../scripts/xcode-verdict.js');
  const root = makeRoot();
  const capture = () => { const out = []; const err = []; return { out, err, stdout: { write: (t) => out.push(t) }, stderr: { write: (t) => err.push(t) } }; };
  const ok = capture();
  assert.equal(main(['next-bundle', root, '--issue=abc'], ok), 0);
  assert.deepEqual(ok.out, ['.crashpilot/xcresult/abc/run-1.xcresult\n']);
  for (const args of [[], ['next-bundle', root], ['verdict', root, '--bundle=/etc/passwd', '--test-id=A/b()'], ['verdict', root, '--bundle=x', '--test-id=A/b()', '--crash-line=zero'], ['other', root]]) {
    const bad = capture();
    assert.equal(main(args, bad), 2, args.join(' '));
    assert.equal(bad.out.length, 0);
    assert.equal(bad.err.length, 1);
    assert.ok(!bad.err[0].includes(root));
  }
});
