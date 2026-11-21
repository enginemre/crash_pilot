import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { walkFiles } from '../scripts/lib/walk.js';
import { locateFrame, parseFrameSymbol } from '../scripts/lib/locate-frame.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/projects/rca-android/', import.meta.url));
const CLI = fileURLToPath(new URL('../scripts/locate-frame.js', import.meta.url));
const fixtureFiles = walkFiles(FIXTURE);
const tempDirs = [];
after(() => tempDirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const CART_APP = 'app/src/main/java/com/example/crashpilot/checkout/CartViewModel.kt';
const CART_FEATURE = 'feature/cart/src/main/kotlin/com/example/crashpilot/checkout/CartViewModel.kt';
const STRINGS = 'app/src/main/java/com/example/crashpilot/util/Strings.kt';

function locate(frame) {
  return locateFrame(FIXTURE, fixtureFiles, frame);
}

function makeTempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'crashpilot-locate-'));
  tempDirs.push(dir);
  return dir;
}

function writeTree(root, relPath, content = '') {
  const full = join(root, relPath);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
}

test('maps FQCN + file to the package path', () => {
  const r = locate({ symbol: 'com.example.crashpilot.checkout.CartViewModel.applyCoupon', file: 'CartViewModel.kt', line: 142 });
  assert.equal(r.status, 'ambiguous'); // two modules
  assert.deepEqual(r.candidates.map((c) => c.path).sort(), [CART_APP, CART_FEATURE]);
  assert.ok(r.candidates.every((c) => c.reasons.includes('package-path')));
});

test('inner class and lambda resolve to the outer file', () => {
  const legacy = 'app/src/main/java/com/example/crashpilot/LegacyActivity.java';
  const cases = [
    ['com.example.crashpilot.LegacyActivity$Handler.run', 'class', 'found', [legacy]],
    ['com.example.crashpilot.checkout.CartViewModel$applyCoupon$1.invokeSuspend', 'lambda', 'ambiguous', [CART_APP, CART_FEATURE]],
    ['com.example.crashpilot.checkout.CartViewModel$special$$inlined$map$1.emit', 'lambda', 'ambiguous', [CART_APP, CART_FEATURE]],
    ['com.example.crashpilot.checkout.-$$Lambda$CartViewModel$applyCoupon$0.run', 'lambda', 'ambiguous', [CART_APP, CART_FEATURE]],
    ['com.example.crashpilot.checkout.CartViewModel$$ExternalSyntheticLambda0.run', 'lambda', 'ambiguous', [CART_APP, CART_FEATURE]],
  ];
  for (const [symbol, kind, status, paths] of cases) {
    const r = locate({ symbol });
    assert.equal(parseFrameSymbol(symbol).kind, kind, symbol);
    assert.equal(r.status, status, symbol);
    assert.deepEqual(r.candidates.map((c) => c.path).sort(), paths, symbol);
  }
});

test('Java inner class resolves to exactly the outer .java file', () => {
  const r = locate({ symbol: 'com.example.crashpilot.LegacyActivity$Handler.run' });
  assert.equal(r.status, 'found');
  assert.deepEqual(r.candidates.map((c) => c.path), ['app/src/main/java/com/example/crashpilot/LegacyActivity.java']);
});

test('top-level FooKt file facade maps to Foo.kt', () => {
  assert.equal(locate({ symbol: 'com.example.crashpilot.util.StringsKt.mask', file: 'Strings.kt' }).candidates[0].path, STRINGS);
});

test('line beyond EOF is flagged, never clamped', () => {
  const c = locate({ symbol: 'com.example.crashpilot.util.StringsKt.mask', file: 'Strings.kt', line: 99999 }).candidates[0];
  assert.equal(c.lineInRange, false);
});

test('line inside the file is in range, scored, and lineCount is exact', () => {
  const c = locate({ symbol: 'com.example.crashpilot.util.StringsKt.mask', file: 'Strings.kt', line: 4 }).candidates[0];
  assert.equal(c.lineCount, 6);
  assert.equal(c.lineInRange, true);
  assert.deepEqual(c.reasons, ['package-path', 'file-name', 'line-in-range']);
  assert.equal(c.score, 4);
});

test('no line given means lineInRange is null', () => {
  const c = locate({ symbol: 'com.example.crashpilot.util.StringsKt.mask', file: 'Strings.kt' }).candidates[0];
  assert.equal(c.lineInRange, null);
  assert.equal(c.score, 3);
});

test('invalid line numbers are not judged', () => {
  for (const line of [0, -3, 1.5, Number.NaN]) {
    const c = locate({ symbol: 'com.example.crashpilot.util.StringsKt.mask', line }).candidates[0];
    assert.equal(c.lineInRange, null, String(line));
  }
});

test('library and platform frames are not-in-app', () => {
  for (const symbol of ['kotlinx.coroutines.DispatchedTask.run', 'android.os.Handler.dispatchMessage', 'java.lang.Thread.run'])
    assert.equal(locate({ symbol }).status, 'not-in-app');
});

test('every listed library prefix is not-in-app, a look-alike in-app package is not', () => {
  const prefixes = ['android.', 'androidx.', 'java.', 'javax.', 'kotlin.', 'kotlinx.', 'dalvik.', 'com.android.', 'com.google.android.', 'sun.', 'libcore.', 'okhttp3.', 'retrofit2.', 'io.reactivex.'];
  for (const prefix of prefixes) assert.equal(locate({ symbol: `${prefix}x.Y.run` }).status, 'not-in-app', prefix);
  assert.equal(locate({ symbol: 'javafx.Y.run' }).status, 'not-found');
  assert.equal(locate({ symbol: 'com.androidish.Y.run' }).status, 'not-found');
});

test('unknown in-app class is not-found, generated build dirs are ignored', () => {
  assert.equal(locate({ symbol: 'com.example.crashpilot.Nope.run', file: 'Nope.kt' }).status, 'not-found');
  assert.deepEqual(locate({ symbol: 'com.example.crashpilot.Nope.run', file: 'Nope.kt' }).candidates, []);
  const paths = locate({ symbol: 'com.example.crashpilot.checkout.CartViewModel.applyCoupon', file: 'CartViewModel.kt' }).candidates.map((c) => c.path);
  assert.ok(paths.every((path) => !path.includes('/build/')), paths.join());
});

test('a file-name-only match in the wrong package is a weak-match, never a mapping', () => {
  const r = locate({ symbol: 'com.example.crashpilot.moved.StringsKt.mask', file: 'Strings.kt' });
  assert.equal(r.status, 'weak-match');
  assert.deepEqual(r.candidates.map((c) => [c.path, c.reasons]), [[STRINGS, ['file-name']]]);
});

test('an unrelated third-party class never maps to a same-named file', () => {
  const r = locate({ symbol: 'com.thirdparty.lib.Strings.run', file: 'Strings.kt' });
  assert.equal(r.status, 'weak-match');
  assert.ok(r.candidates.every((c) => !c.reasons.includes('package-path')));
});

test('no file-name fallback without a package or for an unparseable symbol', () => {
  assert.equal(locate({ symbol: 'Strings.run', file: 'Strings.kt' }).status, 'not-found');
  assert.equal(locate({ symbol: 'garbage symbol', file: 'Strings.kt' }).status, 'not-found');
  assert.equal(locate({ symbol: '', file: 'Strings.kt' }).status, 'not-found');
});

test('a class declared in a differently named file of its package dir is found by file name', () => {
  const root = makeTempDir();
  const file = 'app/src/main/java/com/example/crashpilot/Bar.kt';
  writeTree(root, file, 'class Foo\n');
  const r = locateFrame(root, [file, 'other/Bar.kt'], { symbol: 'com.example.crashpilot.Foo.run', file: 'Bar.kt' });
  assert.equal(r.status, 'found');
  assert.deepEqual(r.candidates.map((c) => [c.path, c.reasons]), [[file, ['package-path', 'file-name']]]);
});

test('candidates are capped at 20 and the result says so', () => {
  const root = makeTempDir();
  const files = Array.from({ length: 25 }, (_, i) => `m${String(i).padStart(2, '0')}/src/com/example/crashpilot/Foo.kt`);
  files.forEach((file) => writeTree(root, file, 'class Foo\n'));
  const r = locateFrame(root, files, { symbol: 'com.example.crashpilot.Foo.run' });
  assert.equal(r.status, 'ambiguous');
  assert.equal(r.candidates.length, 20);
  assert.equal(r.truncated, true);
  const small = locateFrame(root, files.slice(0, 20), { symbol: 'com.example.crashpilot.Foo.run' });
  assert.equal(small.candidates.length, 20);
  assert.equal('truncated' in small, false);
});

test('R8 synthetic lambda symbols parse to the outer class', () => {
  const parsed = parseFrameSymbol('com.example.crashpilot.checkout.-$$Lambda$CartViewModel$applyCoupon$0.run');
  assert.equal(parsed.outerClass, 'CartViewModel');
  assert.equal(parsed.pkg, 'com.example.crashpilot.checkout');
});

test('a package-path match wins over a same-named file elsewhere', () => {
  const root = makeTempDir();
  const files = ['a/src/main/java/com/example/crashpilot/Foo.kt', 'b/src/main/java/com/example/other/Foo.kt'];
  files.forEach((file) => writeTree(root, file, 'class Foo\n'));
  const r = locateFrame(root, files, { symbol: 'com.example.crashpilot.Foo.run', file: 'Foo.kt' });
  assert.equal(r.status, 'found');
  assert.deepEqual(r.candidates.map((c) => c.path), [files[0]]);
});

test('a file named only by its basename never matches an unrelated class', () => {
  assert.equal(locate({ symbol: 'com.example.crashpilot.checkout.Missing.run' }).status, 'not-found');
  assert.equal(locate({ symbol: 'Nope.run' }).status, 'not-found');
});

test('a file path in the frame is reduced to its basename', () => {
  const r = locate({ symbol: 'com.example.crashpilot.util.StringsKt.mask', file: '../../etc/Strings.kt' });
  assert.equal(r.candidates[0].path, STRINGS);
});

test('unreadable files do not claim an out-of-range line', () => {
  const root = makeTempDir();
  const file = 'src/com/example/crashpilot/Gone.kt';
  const r = locateFrame(root, [file], { symbol: 'com.example.crashpilot.Gone.run', line: 5 });
  assert.equal(r.candidates[0].lineInRange, null);
  assert.equal(r.candidates[0].lineCount, 0);
});

test('paths that escape the root are never candidates', () => {
  const r = locateFrame(FIXTURE, ['../Foo.kt', '/abs/com/example/Foo.kt'], { symbol: 'com.example.Foo.run' });
  assert.equal(r.status, 'not-found');
});

test('parseFrameSymbol splits package, class, outer class and method', () => {
  assert.deepEqual(parseFrameSymbol('com.example.crashpilot.checkout.CartViewModel.applyCoupon'),
    { pkg: 'com.example.crashpilot.checkout', className: 'CartViewModel', outerClass: 'CartViewModel', method: 'applyCoupon', kind: 'class' });
  assert.deepEqual(parseFrameSymbol('com.example.crashpilot.LegacyActivity$Handler.run'),
    { pkg: 'com.example.crashpilot', className: 'LegacyActivity$Handler', outerClass: 'LegacyActivity', method: 'run', kind: 'class' });
});

test('parseFrameSymbol kinds: lambda, fileFacade, unknown', () => {
  assert.equal(parseFrameSymbol('com.example.A$b$1.invokeSuspend').kind, 'lambda');
  assert.equal(parseFrameSymbol('com.example.A$special$$inlined$map$1.emit').kind, 'lambda');
  assert.equal(parseFrameSymbol('com.example.A.onCreate$lambda$0').kind, 'lambda');
  assert.equal(parseFrameSymbol('com.example.util.StringsKt.mask').kind, 'fileFacade');
  for (const symbol of ['', 'noDots', 'a b.c', null, undefined, 42, 'libfoo.so x'])
    assert.deepEqual(parseFrameSymbol(symbol), { pkg: null, className: null, outerClass: null, method: null, kind: 'unknown' }, String(symbol));
});

test('parseFrameSymbol handles a class without a package and a trailing source suffix', () => {
  assert.equal(parseFrameSymbol('Foo.bar').pkg, null);
  assert.equal(parseFrameSymbol('Foo.bar').className, 'Foo');
  assert.equal(parseFrameSymbol('com.example.Foo.bar(Foo.kt:12)').method, 'bar');
  assert.equal(parseFrameSymbol('com.example.Foo.<init>').method, '<init>');
});

test('linear on a large tree (perf bound)', (t) => {
  const root = makeTempDir();
  const pkgDir = 'src/main/java/com/example/crashpilot';
  for (let moduleIndex = 0; moduleIndex < 20; moduleIndex++) {
    for (let fileIndex = 0; fileIndex < 1000; fileIndex++) writeTree(root, `m${moduleIndex}/${pkgDir}/p${fileIndex % 50}/File${fileIndex}.kt`);
  }
  writeTree(root, `m7/${pkgDir}/Target.kt`, 'class Target\n');
  const files = walkFiles(root);
  assert.ok(files.length >= 20000, `tree has ${files.length} files`);
  const started = performance.now();
  const r = locateFrame(root, files, { symbol: 'com.example.crashpilot.Target.run', file: 'Target.kt', line: 1 });
  const elapsedMs = performance.now() - started;
  t.diagnostic(`locate over ${files.length} files: ${elapsedMs.toFixed(0)} ms`);
  assert.equal(r.status, 'found');
  assert.ok(elapsedMs < 1000, `locate took ${elapsedMs} ms`);
});

function runCli(args) {
  return spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
}

test('CLI prints the locate result as JSON and exits 0', () => {
  const run = runCli([FIXTURE, '--symbol', 'com.example.crashpilot.util.StringsKt.mask', '--file', 'Strings.kt', '--line', '3']);
  assert.equal(run.status, 0, run.stderr);
  const out = JSON.parse(run.stdout);
  assert.equal(out.status, 'found');
  assert.equal(out.candidates[0].path, STRINGS);
  assert.equal(out.candidates[0].lineInRange, true);
});

test('CLI finds sources deeper than the default walk depth', () => {
  const root = makeTempDir();
  const file = `${Array.from({ length: 14 }, (_, i) => `d${i}`).join('/')}/com/example/crashpilot/Deep.kt`;
  writeTree(root, file, 'class Deep\n');
  const run = runCli([root, '--symbol', 'com.example.crashpilot.Deep.run']);
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout).candidates.map((c) => c.path), [file]);
});

test('CLI accepts a symbol starting with a dash in the --symbol=<value> form', () => {
  const symbol = '-$$Lambda$CartViewModel$applyCoupon$0.run';
  const run = runCli([FIXTURE, `--symbol=com.example.crashpilot.checkout.${symbol}`]);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(JSON.parse(run.stdout).status, 'ambiguous');
  const spaced = runCli([FIXTURE, '--symbol', symbol]);
  assert.equal(spaced.status, 2);
  assert.match(spaced.stderr, /--symbol=<symbol>/);
});

test('CLI exits 0 with not-found and not-in-app results', () => {
  assert.equal(JSON.parse(runCli([FIXTURE, '--symbol', 'java.lang.Thread.run']).stdout).status, 'not-in-app');
  const missing = runCli([FIXTURE, '--symbol', 'com.example.crashpilot.Nope.run']);
  assert.equal(missing.status, 0);
  assert.equal(JSON.parse(missing.stdout).status, 'not-found');
});

test('CLI exits 1 for a bad root', () => {
  const run = runCli([resolve(FIXTURE, 'does-not-exist'), '--symbol', 'a.B.c']);
  assert.equal(run.status, 1);
  assert.equal(run.stdout, '');
  assert.match(run.stderr, /^crashpilot-locate-frame: root not found or not a directory: /);
});

test('CLI exits 2 with usage for a missing symbol or a bad line', () => {
  for (const args of [[FIXTURE], [FIXTURE, '--symbol', 'a.B.c', '--line', 'x'], [FIXTURE, '--symbol', 'a.B.c', '--bogus']]) {
    const run = runCli(args);
    assert.equal(run.status, 2, args.join(' '));
    assert.equal(run.stdout, '');
    assert.match(run.stderr, /^crashpilot-locate-frame: /);
  }
});
