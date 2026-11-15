import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeCatalogEntries, parseFlavorDimensions, parseProductFlavors, removeDebugBlocks } from '../scripts/lib/gradle-text.js';

test('brace matching ignores braces inside string literals (flavors)', () => {
  const text = `productFlavors {
    prod {
        applicationId "com.example.crashpilot"
        buildConfigField "String", "X", "\\"}\\""
    }
    dev { applicationId "com.example.crashpilot.dev" }
}`;
  assert.deepEqual(parseProductFlavors(text).map((f) => [f.name, f.applicationId]), [
    ['prod', 'com.example.crashpilot'],
    ['dev', 'com.example.crashpilot.dev'],
  ]);
});

test('brace matching ignores braces inside string literals (debug blocks)', () => {
  const text = 'debug {\n  buildConfigField "String", "X", "\\"}\\""\n  minifyEnabled true\n}\nrelease { shrink true }';
  assert.equal(removeDebugBlocks(text).trim(), 'release { shrink true }');
});

test('brace matching ignores braces inside raw and single-quoted strings', () => {
  assert.equal(removeDebugBlocks("debug { x '}' }\nkeep").trim(), 'keep');
  assert.equal(removeDebugBlocks('debug { x """ } """ }\nkeep').trim(), 'keep');
});

test('an unbalanced debug block keeps the text after it instead of swallowing the file', () => {
  const text = 'buildTypes {\n  debug {\n    foo\n  release { minifyEnabled true }\n';
  assert.match(removeDebugBlocks(text), /release \{ minifyEnabled true \}/);
});

test('named("debug") and getByName("debug").apply are debug blocks', () => {
  const kts = 'named("debug") { isMinifyEnabled = true }\ngetByName("debug").apply { isMinifyEnabled = true }\nnamed("release") { x }';
  assert.equal(removeDebugBlocks(kts).trim(), 'named("release") { x }');
});

function bestOf(runs, work) {
  return Math.min(...Array.from({ length: runs }, () => {
    const started = process.hrtime.bigint();
    work();
    return Number(process.hrtime.bigint() - started);
  }));
}

test('removing debug blocks scales linearly with the input size', () => {
  const small = 'debug { a }\n'.repeat(20000);
  const large = 'debug { a }\n'.repeat(80000);
  assert.equal(removeDebugBlocks(large).trim(), '');
  const ratio = bestOf(3, () => removeDebugBlocks(large)) / bestOf(3, () => removeDebugBlocks(small));
  assert.ok(ratio < 9, `4x input took ${ratio.toFixed(1)}x`);
});

test('unclosed flavorDimensions parentheses stay linear and do not throw', () => {
  const text = 'flavorDimensions("a"\n'.repeat(40000);
  const started = Date.now();
  assert.deepEqual(parseFlavorDimensions(text), ['a']);
  assert.ok(Date.now() - started < 1500, `took ${Date.now() - started} ms`);
});

test('flavorDimensions spread over several lines is parsed completely', () => {
  const text = 'flavorDimensions(\n  "env",\n  "tier"\n)\nflavorDimensions += "extra"\nother("nope")';
  assert.deepEqual(parseFlavorDimensions(text), ['env', 'tier', 'extra']);
});

test('catalog entries are returned as X:Y coordinates and the text is not rewritten', () => {
  const text = 'junit-bom = { group = "org.junit", name = "junit-bom", version = "5" }\nplain = { module = "a:b" }';
  const { text: out, coordinates } = normalizeCatalogEntries(text);
  assert.equal(out, text);
  assert.deepEqual(coordinates, ['org.junit:junit-bom']);
});

test('a flavor declared without a block is recorded with null ids', () => {
  const text = 'productFlavors {\n  create("a")\n  create("b") { applicationId "com.example.crashpilot.b" }\n  register("c")\n}';
  assert.deepEqual(parseProductFlavors(text).map((f) => [f.name, f.applicationId]), [
    ['a', null], ['b', 'com.example.crashpilot.b'], ['c', null],
  ]);
});
