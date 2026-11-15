import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { walkFiles } from '../scripts/lib/walk.js';
import { discoverAndroidApps } from '../scripts/lib/discover-android.js';

const fixture = join(
  dirname(fileURLToPath(import.meta.url)),
  'fixtures',
  'projects',
  'android-flavors',
);

function makeTempDir() {
  return mkdtempSync(join(tmpdir(), 'crashpilot-android-'));
}

function writeTree(root, relPath, content = '{}') {
  const full = join(root, relPath);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
}

function clientJson(appId, packageName) {
  return JSON.stringify({
    client: [{ client_info: { mobilesdk_app_id: appId, android_client_info: { package_name: packageName } } }],
  });
}

test('finds default and flavor configs', () => {
  const { apps, warnings } = discoverAndroidApps(fixture, walkFiles(fixture));
  assert.deepEqual(warnings, []);
  assert.equal(apps.length, 4);
  assert.deepEqual(
    apps.map((a) => a.variant),
    [null, 'prod', 'prod', 'staging'],
  );
  assert.ok(apps.every((a) => a.platform === 'android' && a.module === 'app'));
  assert.equal(apps[0].configPath, 'app/google-services.json');
  assert.match(apps[0].appId, /^1:123456789012:android:/);
});

test('emits one app per client', () => {
  const { apps } = discoverAndroidApps(fixture, walkFiles(fixture));
  const prod = apps.filter((a) => a.configPath === 'app/src/prod/google-services.json');
  assert.equal(prod.length, 2);
  assert.notEqual(prod[0].packageName, prod[1].packageName);
});

test('derives module from the Gradle module directory for nested layouts', () => {
  const root = makeTempDir();
  writeTree(root, 'android/app/google-services.json', clientJson('1:1:android:a', 'com.example.flutter'));
  writeTree(root, 'android/app/src/dev/google-services.json', clientJson('1:1:android:b', 'com.example.flutter.dev'));
  const { apps } = discoverAndroidApps(root, walkFiles(root));
  assert.deepEqual(
    apps.map((a) => [a.module, a.variant]),
    [['android/app', null], ['android/app', 'dev']],
  );
});

test('warns on invalid google-services.json', () => {
  const root = makeTempDir();
  cpSync(fixture, root, { recursive: true });
  writeTree(root, 'app/src/broken/google-services.json', '{ not json');
  const { apps, warnings } = discoverAndroidApps(root, walkFiles(root));
  assert.equal(apps.length, 4);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /app\/src\/broken\/google-services\.json/);
});

test('skips symlinks and ignored dirs', () => {
  const root = makeTempDir();
  writeTree(root, 'app/google-services.json', clientJson('1:1:android:a', 'com.example.ok'));
  writeTree(root, 'build/google-services.json');
  symlinkSync('.', join(root, 'loop'));
  const deep = Array.from({ length: 12 }, (_, i) => `d${i}`).join('/');
  writeTree(root, `${deep}/deep.json`);

  const files = walkFiles(root);
  assert.deepEqual(files, ['app/google-services.json']);
});

test('does not follow a symlinked file or directory outside the root', () => {
  const root = makeTempDir();
  const outside = makeTempDir();
  writeTree(outside, 'google-services.json', clientJson('1:1:android:z', 'com.example.out'));
  symlinkSync(outside, join(root, 'linked'));
  symlinkSync(join(outside, 'google-services.json'), join(root, 'google-services.json'));
  assert.deepEqual(walkFiles(root), []);
});

test('respects maxDepth', () => {
  const root = makeTempDir();
  writeTree(root, 'a/b/c.txt');
  writeTree(root, 'top.txt');
  assert.deepEqual(walkFiles(root, { maxDepth: 1 }), ['top.txt']);
  assert.deepEqual(walkFiles(root, { maxDepth: 2 }), ['a/b/c.txt', 'top.txt']);
});
