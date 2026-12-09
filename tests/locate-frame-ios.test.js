import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { locateFrame } from '../scripts/lib/locate-frame.js';
import { parseIosSymbol } from '../scripts/lib/locate-frame-ios.js';

const tempDirs = [];
after(() => tempDirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const CART = 'ExampleApp/Checkout/CartViewModel.swift';
const SWIFT_CART = 'final class CartViewModel {\n  func applyCoupon(_ code: String) {\n    fatalError("x")\n  }\n}\n';

function makeProject(files) {
  const root = mkdtempSync(join(tmpdir(), 'crashpilot-locate-ios-'));
  tempDirs.push(root);
  for (const [path, content] of Object.entries(files)) {
    const full = join(root, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  return { root, files: Object.keys(files) };
}

function locate(project, frame) {
  return locateFrame(project.root, project.files, frame);
}

test('parseIosSymbol reads Swift, closure, specialized, module-qualified and ObjC symbols', () => {
  assert.deepEqual(parseIosSymbol('CartViewModel.applyCoupon(_:)').types, ['CartViewModel']);
  assert.deepEqual(parseIosSymbol('closure #1 in CartViewModel.applyCoupon(_:)').types, ['CartViewModel']);
  assert.deepEqual(parseIosSymbol('specialized CartViewModel.applyCoupon(_:)').types, ['CartViewModel']);
  assert.deepEqual(parseIosSymbol('ExampleApp.Outer.Inner.run()').types, ['Inner', 'Outer', 'ExampleApp']);
  assert.deepEqual(parseIosSymbol('-[ProfileViewController updateHeader]').types, ['ProfileViewController']);
  assert.deepEqual(parseIosSymbol('+[Logger shared]').types, ['Logger']);
  assert.deepEqual(parseIosSymbol('-[Cart(Pricing) total]').types, ['Cart']);
});

test('parseIosSymbol rejects C symbols, thunks and non-iOS shapes', () => {
  for (const symbol of ['main', '_dispatch_call_block_and_release', 'CFRunLoopRunSpecific', 'thunk for @escaping @callee_guaranteed () -> ()', 'com.example.Foo.bar', '', null]) {
    assert.equal(parseIosSymbol(symbol), null, String(symbol));
  }
});

test('Swift frame maps by basename plus type declaration', () => {
  const project = makeProject({ [CART]: SWIFT_CART, 'ExampleApp/Other/Other.swift': 'struct Other {}\n' });
  const result = locate(project, { symbol: 'CartViewModel.applyCoupon(_:)', file: 'CartViewModel.swift', line: 3 });
  assert.equal(result.status, 'found');
  assert.equal(result.candidates[0].path, CART);
  assert.deepEqual(result.candidates[0].reasons, ['type-declaration', 'file-name', 'line-in-range']);
  assert.equal(result.candidates[0].lineInRange, true);
});

test('type declared in a differently named file is mapped through the frame file name', () => {
  const project = makeProject({ 'App/Cart+Pricing.swift': 'extension CartViewModel {\n  func total() {}\n}\n' });
  const result = locate(project, { symbol: 'CartViewModel.total()', file: 'Cart+Pricing.swift', line: 2 });
  assert.equal(result.status, 'found');
});

test('same basename without the type declaration is only a weak match', () => {
  const project = makeProject({ 'A/CartViewModel.swift': 'struct Unrelated {}\n' });
  const result = locate(project, { symbol: 'CartViewModel.applyCoupon(_:)', file: 'CartViewModel.swift', line: null });
  assert.equal(result.status, 'weak-match');
  assert.deepEqual(result.candidates[0].reasons, ['file-name']);
});

test('two files with the declaration are ambiguous', () => {
  const project = makeProject({ 'A/CartViewModel.swift': SWIFT_CART, 'B/CartViewModel.swift': SWIFT_CART });
  assert.equal(locate(project, { symbol: 'CartViewModel.applyCoupon(_:)', file: 'CartViewModel.swift', line: 3 }).status, 'ambiguous');
});

test('ObjC frame maps through @implementation, including a category', () => {
  const project = makeProject({
    'App/ProfileViewController.m': '@implementation ProfileViewController\n- (void)updateHeader {}\n@end\n',
    'App/Cart+Pricing.m': '@implementation Cart (Pricing)\n- (void)total {}\n@end\n',
  });
  assert.equal(locate(project, { symbol: '-[ProfileViewController updateHeader]', file: 'ProfileViewController.m', line: 2 }).status, 'found');
  assert.equal(locate(project, { symbol: '-[Cart(Pricing) total]', file: 'Cart+Pricing.m', line: 2 }).status, 'found');
});

test('a frame without file falls back to a file named after the type', () => {
  const project = makeProject({ [CART]: SWIFT_CART });
  const result = locate(project, { symbol: 'CartViewModel.applyCoupon(_:)', file: null, line: null });
  assert.equal(result.status, 'found');
  assert.deepEqual(result.candidates[0].reasons, ['type-declaration']);
});

test('<compiler-generated> file does not map', () => {
  const project = makeProject({ [CART]: SWIFT_CART });
  const result = locate(project, { symbol: 'CartViewModel.applyCoupon(_:)', file: '<compiler-generated>', line: null });
  assert.equal(result.status, 'found'); // falls back to the type-named file
  assert.deepEqual(result.candidates[0].reasons, ['type-declaration']);
});

test('Pods, Carthage, .build and SourcePackages are never mapped', () => {
  const project = makeProject({
    'Pods/Lib/CartViewModel.swift': SWIFT_CART,
    'Carthage/Checkouts/X/CartViewModel.swift': SWIFT_CART,
    '.build/checkouts/X/CartViewModel.swift': SWIFT_CART,
    'SourcePackages/checkouts/X/CartViewModel.swift': SWIFT_CART,
  });
  assert.equal(locate(project, { symbol: 'CartViewModel.applyCoupon(_:)', file: 'CartViewModel.swift', line: 3 }).status, 'not-found');
});

test('line beyond EOF is flagged, never clamped', () => {
  const project = makeProject({ [CART]: SWIFT_CART });
  const result = locate(project, { symbol: 'CartViewModel.applyCoupon(_:)', file: 'CartViewModel.swift', line: 99 });
  assert.equal(result.candidates[0].lineInRange, false);
});

test('C symbol and system frame are not-found, never a guess', () => {
  const project = makeProject({ [CART]: SWIFT_CART });
  assert.equal(locate(project, { symbol: 'CFRunLoopRunSpecific', file: null, line: null }).status, 'not-found');
  assert.equal(locate(project, { symbol: '-[UIApplication _run]', file: null, line: null }).status, 'not-found');
});

test('Kotlin frames still use the Android rules', () => {
  const project = makeProject({ 'app/src/main/java/com/example/Foo.kt': 'class Foo\n' });
  assert.equal(locate(project, { symbol: 'com.example.Foo.bar', file: 'Foo.kt', line: 1 }).status, 'found');
});
