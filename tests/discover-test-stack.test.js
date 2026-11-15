import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { walkFiles } from '../scripts/lib/walk.js';
import { detectTestStack } from '../scripts/lib/discover-test-stack.js';

const projects = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'projects');

function detectFixture(name) {
  const root = join(projects, name);
  return detectTestStack(root, walkFiles(root));
}

function detectTree(t, tree) {
  const root = mkdtempSync(join(tmpdir(), 'crashpilot-tests-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [rel, content] of Object.entries(tree)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), content);
  }
  return detectTestStack(root, walkFiles(root));
}

test('android-flavors uses JUnit4, MockK, Turbine and coroutines-test', () => {
  const { android, ios } = detectFixture('android-flavors');
  assert.deepEqual(android.frameworks, ['junit4']);
  assert.deepEqual(android.mocking, ['mockk']);
  assert.deepEqual(android.libraries, ['coroutines-test', 'turbine']);
  assert.deepEqual(android.testSourceSets, ['app/src/test']);
  assert.equal(ios, null);
});

test('ios-app uses XCTest and Swift Testing in AppTests', () => {
  const { android, ios } = detectFixture('ios-app');
  assert.equal(android, null);
  assert.deepEqual(ios, { frameworks: ['swift-testing', 'xctest'], testTargets: ['AppTests'] });
});

test('cross-platform fixtures do not crash', () => {
  for (const name of ['kmp-app', 'flutter-app', 'rn-app']) {
    const result = detectFixture(name);
    assert.ok('android' in result && 'ios' in result, name);
  }
});

test('groovy gradle with JUnit5, Mockito, Robolectric and Truth', (t) => {
  const { android } = detectTree(t, {
    'app/build.gradle': [
      "testImplementation 'org.junit.jupiter:junit-jupiter:5.10.0'",
      "testImplementation 'org.mockito:mockito-core:5.0.0'",
      "testImplementation 'org.robolectric:robolectric:4.11'",
      "testImplementation 'com.google.truth:truth:1.1'",
      "testImplementation 'io.kotest:kotest-runner-junit5:5.0.0'",
    ].join('\n'),
    'app/src/androidTest/java/A.kt': 'class A',
    'app/src/testDebug/java/B.kt': 'class B',
    'app/src/main/java/C.kt': 'class C',
  });
  assert.deepEqual(android.frameworks, ['junit5', 'kotest']);
  assert.deepEqual(android.mocking, ['mockito']);
  assert.deepEqual(android.libraries, ['robolectric', 'truth']);
  assert.deepEqual(android.testSourceSets, ['app/src/androidTest', 'app/src/testDebug']);
});

test('ios detects XCTest in .m files and ignores non-test directories', (t) => {
  const { ios } = detectTree(t, {
    'LegacyTests/Old.m': '#import <XCTest/XCTest.h>\n',
    'App/Main.swift': 'import SwiftUI\n',
  });
  assert.deepEqual(ios, { frameworks: ['xctest'], testTargets: ['LegacyTests'] });
});

test('empty project yields null platforms', (t) => {
  assert.deepEqual(detectTree(t, { 'README.md': 'x' }), { android: null, ios: null });
});

test('catalog group/name entries and junit-bom are normalised', (t) => {
  const { android } = detectTree(t, {
    'gradle/libs.versions.toml': [
      '[libraries]',
      'junit = { group = "junit", name = "junit", version.ref = "junit" }',
      'mockk = { name = "mockk", group = "io.mockk", version = "1" }',
      'junit-bom = { module = "org.junit:junit-bom", version = "5.10.0" }',
    ].join('\n'),
  });
  assert.deepEqual(android.frameworks, ['junit4', 'junit5']);
  assert.deepEqual(android.mocking, ['mockk']);
});

test('commented-out dependencies are ignored', (t) => {
  const { android } = detectTree(t, {
    'app/build.gradle.kts': '// testImplementation("io.mockk:mockk:1")\n',
  });
  assert.deepEqual(android.mocking, []);
});

test('junit-bom alone is junit5, not junit4', (t) => {
  const { android } = detectTree(t, {
    'gradle/libs.versions.toml': '[libraries]\njunit-bom = { module = "org.junit:junit-bom", version = "5.10.0" }\n',
  });
  assert.deepEqual(android.frameworks, ['junit5']);
});

test('does not report testFixtures or lower-case lookalikes as test source sets', (t) => {
  const { android } = detectTree(t, {
    'app/build.gradle': 'plugins { id "com.android.application" }',
    'app/src/test/A.kt': '',
    'app/src/testDebug/A.kt': '',
    'app/src/androidTestRelease/A.kt': '',
    'app/src/testFixtures/A.kt': '',
    'app/src/testFixturesDebug/A.kt': '',
    'app/src/testing/A.kt': '',
  });
  assert.deepEqual(android.testSourceSets, ['app/src/androidTestRelease', 'app/src/test', 'app/src/testDebug']);
});

test('names a SwiftPM test target after the directory below Tests/', (t) => {
  const { ios } = detectTree(t, {
    'Tests/CoreTests/CoreTests.swift': 'import XCTest\n',
    'Tests/UITests/Flow.swift': 'import XCTest\n',
  });
  assert.deepEqual(ios.testTargets, ['CoreTests', 'UITests']);
});
