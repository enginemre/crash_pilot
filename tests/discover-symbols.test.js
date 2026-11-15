import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { walkFiles } from '../scripts/lib/walk.js';
import { detectSymbolUpload } from '../scripts/lib/discover-symbols.js';

const projects = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'projects');

function detectFixture(name) {
  const root = join(projects, name);
  return detectSymbolUpload(root, walkFiles(root));
}

function detectTree(t, tree) {
  const root = mkdtempSync(join(tmpdir(), 'crashpilot-symbols-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [rel, content] of Object.entries(tree)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), content);
  }
  return detectSymbolUpload(root, walkFiles(root));
}

test('android-flavors has plugin and minify but unset mapping upload', () => {
  const { android, ios } = detectFixture('android-flavors');
  assert.deepEqual(android, { crashlyticsPlugin: true, minifyEnabled: true, mappingFileUploadEnabled: 'unset' });
  assert.equal(ios, null);
});

test('ios-app has dSYM format and Crashlytics run script', () => {
  const { android, ios } = detectFixture('ios-app');
  assert.equal(android, null);
  assert.ok(ios.debugInformationFormats.includes('dwarf-with-dsym'));
  assert.equal(ios.crashlyticsRunScript, true);
});

test('cross-platform fixtures do not crash', () => {
  for (const name of ['kmp-app', 'flutter-app', 'rn-app']) {
    const result = detectFixture(name);
    assert.ok('android' in result && 'ios' in result, name);
  }
});

test('groovy syntax and version catalog alias are recognised', (t) => {
  const { android } = detectTree(t, {
    'app/build.gradle': "minifyEnabled true\nmappingFileUploadEnabled false\n",
    'lib/build.gradle.kts': 'plugins { alias(libs.plugins.firebase.crashlytics) }\nmappingFileUploadEnabled = true\n',
  });
  assert.deepEqual(android, { crashlyticsPlugin: true, minifyEnabled: true, mappingFileUploadEnabled: 'true' });
});

test('mapping upload false when only disabled; apply-line plugin', (t) => {
  const { android } = detectTree(t, {
    'build.gradle': "apply plugin: 'com.google.firebase.crashlytics'\nmappingFileUploadEnabled false\n",
  });
  assert.deepEqual(android, { crashlyticsPlugin: true, minifyEnabled: false, mappingFileUploadEnabled: 'false' });
});

test('ios formats are distinct, sorted, and script detected via upload-symbols', (t) => {
  const { ios } = detectTree(t, {
    'A.xcodeproj/project.pbxproj': 'DEBUG_INFORMATION_FORMAT = dwarf;\nDEBUG_INFORMATION_FORMAT = "dwarf-with-dsym";\n',
    'B.xcodeproj/project.pbxproj': 'DEBUG_INFORMATION_FORMAT = dwarf;\nshellScript = "upload-symbols -gsp x";\n',
  });
  assert.deepEqual(ios, { debugInformationFormats: ['dwarf', 'dwarf-with-dsym'], crashlyticsRunScript: true });
});

test('empty project yields null platforms', (t) => {
  assert.deepEqual(detectTree(t, { 'README.md': 'x' }), { android: null, ios: null });
});
