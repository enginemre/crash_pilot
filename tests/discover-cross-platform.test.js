import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { walkFiles } from '../scripts/lib/walk.js';
import { detectCrossPlatform } from '../scripts/lib/discover-cross-platform.js';
import { discoverAndroidApps } from '../scripts/lib/discover-android.js';
import { discoverIosApps } from '../scripts/lib/discover-ios.js';

const projects = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'projects');

function detectFixture(name) {
  const root = join(projects, name);
  return detectCrossPlatform(root, walkFiles(root));
}

function detectTree(t, tree) {
  const root = mkdtempSync(join(tmpdir(), 'crashpilot-xplat-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [rel, content] of Object.entries(tree)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), content);
  }
  return detectCrossPlatform(root, walkFiles(root));
}

test('flutter-app is Flutter only', () => {
  assert.deepEqual(detectFixture('flutter-app'), { flutter: true, reactNative: false, kmp: false });
});

test('rn-app is React Native only', () => {
  assert.deepEqual(detectFixture('rn-app'), { flutter: false, reactNative: true, kmp: false });
});

test('kmp-app is KMP only', () => {
  assert.deepEqual(detectFixture('kmp-app'), { flutter: false, reactNative: false, kmp: true });
});

test('android-flavors is none of them', () => {
  assert.deepEqual(detectFixture('android-flavors'), { flutter: false, reactNative: false, kmp: false });
});

test('ios-app is none of them', () => {
  assert.deepEqual(detectFixture('ios-app'), { flutter: false, reactNative: false, kmp: false });
});

test('native discovery finds Firebase configs nested in flutter-app', () => {
  const root = join(projects, 'flutter-app');
  const files = walkFiles(root);
  const android = discoverAndroidApps(root, files);
  assert.equal(android.apps.length, 1);
  assert.equal(android.apps[0].module, 'android/app');
  const ios = discoverIosApps(root, files);
  assert.equal(ios.apps.length, 1);
  assert.equal(ios.apps[0].bundleId, 'com.example.crashpilot.flutter');
});

test('pubspec with sdk: flutter dependency but no flutter: key is Flutter', (t) => {
  const result = detectTree(t, { 'app/pubspec.yaml': 'name: x\ndependencies:\n  flutter:\n    sdk: flutter\n' });
  assert.equal(result.flutter, true);
});

test('pure Dart pubspec is not Flutter', (t) => {
  assert.equal(detectTree(t, { 'pubspec.yaml': 'name: x\ndependencies:\n  http: ^1.0.0\n' }).flutter, false);
});

test('react-native in devDependencies counts', (t) => {
  const pkg = JSON.stringify({ devDependencies: { 'react-native': '0.73.0' } });
  assert.equal(detectTree(t, { 'package.json': pkg }).reactNative, true);
});

test('react-native only mentioned elsewhere does not count', (t) => {
  const pkg = JSON.stringify({ name: 'react-native-helper', scripts: { a: 'react-native start' } });
  assert.equal(detectTree(t, { 'package.json': pkg }).reactNative, false);
});

test('malformed package.json is ignored', (t) => {
  assert.equal(detectTree(t, { 'package.json': '{ not json' }).reactNative, false);
});

test('KMP markers in Groovy and version-catalog form are detected', (t) => {
  assert.equal(detectTree(t, { 'a/build.gradle': "id 'org.jetbrains.kotlin.multiplatform'" }).kmp, true);
  assert.equal(detectTree(t, { 'build.gradle.kts': 'alias(libs.plugins.kotlinMultiplatform)' }).kmp, true);
});

test('oversized files are not read past the cap', (t) => {
  const padding = ' '.repeat(2 * 1024 * 1024 + 10);
  assert.equal(detectTree(t, { 'build.gradle.kts': `${padding}kotlin("multiplatform")` }).kmp, false);
});

test('detects KMP through the Groovy plugin forms', (t) => {
  assert.equal(detectTree(t, { 'shared/build.gradle': "apply plugin: 'kotlin-multiplatform'\n" }).kmp, true);
  assert.equal(detectTree(t, { 'shared/build.gradle': "plugins {\n  id 'kotlin-multiplatform'\n}\n" }).kmp, true);
});

test('ignores a KMP marker that only appears in a comment', (t) => {
  assert.equal(detectTree(t, { 'build.gradle': "// id 'kotlin-multiplatform' later\n" }).kmp, false);
});

test('detects React Native declared only in peerDependencies', (t) => {
  const pkg = JSON.stringify({ name: 'lib', peerDependencies: { 'react-native': '*' } });
  assert.equal(detectTree(t, { 'package.json': pkg }).reactNative, true);
});
