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

test('minify only inside a debug block is ignored', (t) => {
  const { android } = detectTree(t, {
    'app/build.gradle.kts': 'buildTypes {\n  debug {\n    isMinifyEnabled = true\n  }\n  getByName("debug") { isMinifyEnabled = true }\n  release { isMinifyEnabled = false }\n}\n',
  });
  assert.equal(android.minifyEnabled, false);
});

test('commented-out minify is ignored', (t) => {
  const { android } = detectTree(t, {
    'app/build.gradle.kts': '// isMinifyEnabled = true\n/* minifyEnabled true */\n',
  });
  assert.equal(android.minifyEnabled, false);
});

test('mapping upload disabled only in debug block stays unset', (t) => {
  const { android } = detectTree(t, {
    'app/build.gradle.kts': 'buildTypes { debug { configure<CrashlyticsExtension> { mappingFileUploadEnabled = false } } }\n',
  });
  assert.equal(android.mappingFileUploadEnabled, 'unset');
});

test('URL strings with // do not break detection', (t) => {
  const { android } = detectTree(t, {
    'app/build.gradle.kts': 'val u = "https://example.com/x" ; isMinifyEnabled = true\n',
  });
  assert.equal(android.minifyEnabled, true);
});

test('root plugin with apply false does not count', (t) => {
  const root = { 'build.gradle.kts': 'plugins { id("com.google.firebase.crashlytics") version "3.0.2" apply false }\n' };
  assert.equal(detectTree(t, root).android.crashlyticsPlugin, false);
  const withApp = { ...root, 'app/build.gradle.kts': 'plugins { id("com.google.firebase.crashlytics") }\n' };
  assert.equal(detectTree(t, withApp).android.crashlyticsPlugin, true);
});
