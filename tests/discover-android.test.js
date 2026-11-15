import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, cpSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { walkFiles } from '../scripts/lib/walk.js';
import { discoverAndroidApps } from '../scripts/lib/discover-android.js';
import { MAX_READ_BYTES } from '../scripts/lib/read-capped.js';

const fixture = join(
  dirname(fileURLToPath(import.meta.url)),
  'fixtures',
  'projects',
  'android-flavors',
);

const tempDirs = [];
after(() => tempDirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function makeTempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'crashpilot-android-'));
  tempDirs.push(dir);
  return dir;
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

test('resolves module to the nearest Gradle module dir for configs outside src/<variant>', () => {
  const root = makeTempDir();
  writeTree(root, 'build.gradle', '');
  writeTree(root, 'app/build.gradle', '');
  writeTree(root, 'app/google/google-services/debug/google-services.json', clientJson('1:1:android:a', 'com.example.crashpilot.debug'));
  writeTree(root, 'app/google/google-services/release/google-services.json', clientJson('1:1:android:b', 'com.example.crashpilot'));
  const { apps } = discoverAndroidApps(root, walkFiles(root));
  assert.deepEqual(
    apps.map((a) => [a.module, a.variant, a.configPath]),
    [
      ['app', null, 'app/google/google-services/debug/google-services.json'],
      ['app', null, 'app/google/google-services/release/google-services.json'],
    ],
  );
});

test('resolves module from a build.gradle.kts in the config dir itself', () => {
  const root = makeTempDir();
  writeTree(root, 'wear/build.gradle.kts', '');
  writeTree(root, 'wear/google-services.json', clientJson('1:1:android:w', 'com.example.crashpilot.wear'));
  const { apps } = discoverAndroidApps(root, walkFiles(root));
  assert.deepEqual(apps.map((a) => a.module), ['wear']);
});

test('resolves module to the root when only the root has a build file', () => {
  const root = makeTempDir();
  writeTree(root, 'build.gradle', '');
  writeTree(root, 'config/firebase/google-services.json', clientJson('1:1:android:r', 'com.example.crashpilot'));
  const { apps } = discoverAndroidApps(root, walkFiles(root));
  assert.deepEqual(apps.map((a) => a.module), ['.']);
});

test('falls back to the config dir when no ancestor has a build file', () => {
  const root = makeTempDir();
  writeTree(root, 'config/firebase/google-services.json', clientJson('1:1:android:f', 'com.example.crashpilot'));
  const { apps } = discoverAndroidApps(root, walkFiles(root));
  assert.deepEqual(apps.map((a) => a.module), ['config/firebase']);
});

test('a root-level src/<variant> config gets module . and its variant', () => {
  const root = makeTempDir();
  writeTree(root, 'build.gradle', '');
  writeTree(root, 'src/prod/google-services.json', clientJson('1:1:android:p', 'com.example.crashpilot'));
  writeTree(root, 'src/staging/google-services.json', clientJson('1:1:android:s', 'com.example.crashpilot.staging'));
  const { apps } = discoverAndroidApps(root, walkFiles(root));
  assert.deepEqual(apps.map((a) => [a.module, a.variant]), [['.', 'prod'], ['.', 'staging']]);
});

test('a google-services.json beyond the read cap is reported, not read in full', () => {
  const root = makeTempDir();
  const padded = clientJson('1:1:android:big', 'com.example.crashpilot').replace('{', `{${' '.repeat(MAX_READ_BYTES)}`);
  writeTree(root, 'app/google-services.json', padded);
  const { apps, warnings } = discoverAndroidApps(root, walkFiles(root));
  assert.deepEqual(apps, []);
  assert.equal(warnings.length, 1);
  assert.ok(warnings[0].startsWith('app/google-services.json: '));
});

test('orders apps by code-unit order of the config path, not the locale', () => {
  const root = makeTempDir();
  writeTree(root, 'a/google-services.json', clientJson('1:123456789012:android:aaaa0000000000000001', 'com.example.crashpilot.a'));
  writeTree(root, 'B/google-services.json', clientJson('1:123456789012:android:aaaa0000000000000002', 'com.example.crashpilot.b'));
  const { apps } = discoverAndroidApps(root, ['a/google-services.json', 'B/google-services.json']);
  assert.deepEqual(apps.map((app) => app.configPath), ['B/google-services.json', 'a/google-services.json']);
});

test('warns about each dropped client when other clients of the same file are valid', () => {
  const root = makeTempDir();
  const good = { client_info: { mobilesdk_app_id: '1:123456789012:android:aaaa0000000000000001', android_client_info: { package_name: 'com.example.crashpilot' } } };
  const noPackage = { client_info: { mobilesdk_app_id: '1:123456789012:android:aaaa0000000000000002' } };
  writeTree(root, 'app/google-services.json', JSON.stringify({ client: [good, noPackage, null] }));
  const { apps, warnings } = discoverAndroidApps(root, ['app/google-services.json']);
  assert.equal(apps.length, 1);
  assert.deepEqual(warnings, [
    'app/google-services.json: client[1] has no app id or package name',
    'app/google-services.json: client[2] has no app id or package name',
  ]);
});
