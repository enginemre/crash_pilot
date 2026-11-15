import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, mkdtempSync, mkdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { walkFiles } from '../scripts/lib/walk.js';
import { discover, hasAndroidGradle, main, step } from '../scripts/discovery.js';
import { discoverDeclaredFlavors } from '../scripts/lib/discover-flavors.js';
import { detectSymbolUpload } from '../scripts/lib/discover-symbols.js';

const here = dirname(fileURLToPath(import.meta.url));
const cliPath = join(here, '..', 'scripts', 'discovery.js');
const fixture = (name) => join(here, 'fixtures', 'projects', name);

const tempDirs = [];
after(() => tempDirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function makeTempRoot() {
  const dir = mkdtempSync(join(tmpdir(), 'crashpilot-discovery-'));
  tempDirs.push(dir);
  return dir;
}

function runCli(args, options = {}) {
  return spawnSync(process.execPath, [cliPath, ...args], { encoding: 'utf8', ...options });
}

function snapshot(root) {
  return walkFiles(root).map((file) => [file, statSync(join(root, file)).mtimeMs]);
}

test('discovers android-flavors', () => {
  const result = runCli([fixture('android-flavors')]);
  assert.equal(result.status, 0);
  const json = JSON.parse(result.stdout);
  assert.equal(json.root, resolve(fixture('android-flavors')));
  assert.deepEqual(json.platforms, ['android']);
  assert.equal(json.apps.length, 4);
  assert.equal(json.symbolUpload.android.mappingFileUploadEnabled, 'unset');
  assert.equal(json.config, null);
  assert.deepEqual(
    json.declaredFlavors.map((f) => [f.module, f.flavor, f.hasConfig]),
    [['app', 'prod', true], ['app', 'staging', true]],
  );
  assert.deepEqual(json.warnings, []);
});

test('discovers flutter-app as cross-platform with both platforms', () => {
  const json = JSON.parse(runCli([fixture('flutter-app')]).stdout);
  assert.equal(json.crossPlatform.flutter, true);
  assert.deepEqual(json.platforms, ['android', 'ios']);
});

test('discovers ios-app', () => {
  const json = JSON.parse(runCli([fixture('ios-app')]).stdout);
  assert.deepEqual(json.platforms, ['ios']);
  assert.equal(json.apps.length, 2);
});

test('exits 1 for missing root', () => {
  const result = runCli([join(here, 'fixtures', 'does-not-exist')]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /^crashpilot-discovery: root not found or not a directory: /);
  assert.equal(result.stdout, '');
});

test('exits 1 when root is a file', () => {
  const file = fileURLToPath(import.meta.url);
  const result = runCli([file]);
  assert.equal(result.status, 1);
  assert.equal(result.stderr, `crashpilot-discovery: root not found or not a directory: ${file}\n`);
  assert.equal(result.stdout, '');
});

test('defaults the root to the current directory', () => {
  const root = fixture('android-flavors');
  const json = JSON.parse(runCli([], { cwd: root }).stdout);
  assert.equal(json.root, realpathSync(root));
  assert.equal(json.apps.length, 4);
});

test('reports only android for a Gradle-only project without configs', () => {
  const root = makeTempRoot();
  writeFileSync(join(root, 'build.gradle'), "plugins { id 'com.android.application' }\n");
  const json = JSON.parse(runCli([root]).stdout);
  assert.deepEqual(json.platforms, ['android']);
  assert.deepEqual(json.apps, []);
});

test('reports only ios for an Xcode-only project without plists', () => {
  const root = makeTempRoot();
  mkdirSync(join(root, 'Kit.xcodeproj'));
  writeFileSync(join(root, 'Kit.xcodeproj', 'project.pbxproj'), '// !$*UTF8*$!\n{ objects = { }; }\n');
  const json = JSON.parse(runCli([root]).stdout);
  assert.deepEqual(json.platforms, ['ios']);
  assert.deepEqual(json.apps, []);
});

test('never writes into root', () => {
  const root = fixture('android-flavors');
  const before = snapshot(root);
  assert.equal(runCli([root]).status, 0);
  assert.deepEqual(snapshot(root), before);
});

function copyFixtureInto(root, relDir, gitFile) {
  cpSync(fixture('android-flavors'), join(root, relDir), { recursive: true });
  writeFileSync(join(root, relDir, '.git'), gitFile);
}

test('reports each app once when the root contains linked worktree copies', () => {
  const root = makeTempRoot();
  cpSync(fixture('android-flavors'), root, { recursive: true });
  mkdirSync(join(root, '.claude', 'worktrees'), { recursive: true });
  copyFixtureInto(root, '.claude/worktrees/a', 'gitdir: /work/shop/.git/worktrees/a\n');
  mkdirSync(join(root, 'nested'));
  copyFixtureInto(root, 'nested/b', 'gitdir: /work/shop/.git/worktrees/b\n');

  const json = discover(root);
  assert.equal(json.apps.length, 4);
  assert.equal(new Set(json.apps.map((a) => a.configPath)).size, 3);
  assert.ok(json.apps.every((a) => a.module === 'app'));
  assert.deepEqual(json.testStack.android.testSourceSets, ['app/src/test']);
  assert.deepEqual(json.warnings, ['nested/b: skipped nested git worktree']);
});

test('warns about a declared flavor whose config is not in the repo', () => {
  const root = makeTempRoot();
  cpSync(fixture('android-flavors'), root, { recursive: true });
  rmSync(join(root, 'app', 'google-services.json'));
  rmSync(join(root, 'app', 'src', 'prod'), { recursive: true });

  const json = discover(root);
  assert.deepEqual(
    json.declaredFlavors.map((f) => [f.flavor, f.hasConfig]),
    [['prod', false], ['staging', true]],
  );
  assert.deepEqual(json.warnings, [
    "app: flavor 'prod' has no google-services.json in the repo (likely injected by CI)",
  ]);
});

test('warns about a pbxproj whose build configurations could not be parsed', () => {
  const root = makeTempRoot();
  cpSync(fixture('ios-app'), root, { recursive: true });
  mkdirSync(join(root, 'Kit.xcodeproj'));
  writeFileSync(join(root, 'Kit.xcodeproj', 'project.pbxproj'), '{ objects = {');

  const json = discover(root);
  assert.deepEqual(json.symbolUpload.ios.unparsedPbxproj, ['Kit.xcodeproj/project.pbxproj']);
  assert.deepEqual(json.warnings, [
    'Kit.xcodeproj/project.pbxproj: build configurations not parsed (unsupported syntax)',
  ]);
});

function captureIo() {
  const io = { out: '', err: '' };
  io.stdout = { write: (text) => { io.out += text; } };
  io.stderr = { write: (text) => { io.err += text; } };
  return io;
}

test('exits 1 with "root not readable" for a directory that cannot be listed', (t) => {
  if (process.getuid?.() === 0) return t.skip('permissions are not enforced for root');
  const root = mkdtempSync(join(tmpdir(), 'crashpilot-discovery-'));
  chmodSync(root, 0o000);
  t.after(() => {
    chmodSync(root, 0o755);
    rmSync(root, { recursive: true, force: true });
  });
  const result = runCli([root]);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /^crashpilot-discovery: root not readable: /);
});

test('turns a detector failure into a one-line stderr message and exit code 2', () => {
  const io = captureIo();
  const failing = () => { throw Object.assign(new Error('boom'), { detector: 'testStack' }); };
  const status = main([fixture('android-flavors')], { ...io, discover: failing });
  assert.equal(status, 2);
  assert.equal(io.out, '');
  assert.equal(io.err, 'crashpilot-discovery: testStack: boom\n');
});

test('detectors use the Gradle sources they are given instead of re-reading the files', () => {
  const root = fixture('android-flavors');
  const files = walkFiles(root);
  const sources = new Map([['app/build.gradle.kts', 'android { productFlavors { create("only") { } } }']]);
  assert.deepEqual(discoverDeclaredFlavors(root, files, sources).declaredFlavors.map((f) => f.flavor), ['only']);
  const noPlugin = new Map([['build.gradle', 'plugins { id("com.google.firebase.crashlytics") }']]);
  assert.equal(detectSymbolUpload(root, files, noPlugin).android.crashlyticsPlugin, true);
});

test('discover() reads the Gradle sources once and every detector uses that map', () => {
  const root = mkdtempSync(join(tmpdir(), 'crashpilot-discovery-'));
  let reads = 0;
  const readSources = () => {
    reads += 1;
    return new Map([['app/build.gradle', 'plugins { id("com.android.application") }\nandroid { productFlavors { create("only") { } } }']]);
  };
  const json = discover(root, { readSources });
  assert.equal(reads, 1);
  assert.deepEqual(json.platforms, ['android']);
  assert.deepEqual(json.declaredFlavors.map((f) => f.flavor), ['only']);
  assert.deepEqual(json.symbolUpload.android.crashlyticsPlugin, false);
});

test('names the discovery step when a failure carries no detector', () => {
  const io = captureIo();
  const status = main([fixture('android-flavors')], { ...io, discover: () => { throw new Error('boom'); } });
  assert.equal(status, 2);
  assert.equal(io.err, 'crashpilot-discovery: discovery: boom\n');
});

test('step() tags an untagged failure with the detector name and wraps non-errors', () => {
  assert.throws(() => step('ios', () => { throw new Error('boom'); }), (error) => error.detector === 'ios' && error.message === 'boom');
  assert.throws(() => step('walk', () => { throw 'plain'; }), (error) => error.detector === 'walk' && error.message === 'plain');
  assert.equal(step('x', () => 7), 7);
});

test('hasAndroidGradle judges the shared Gradle sources, not the disk', () => {
  assert.equal(hasAndroidGradle(new Map([['a/build.gradle', 'plugins { id("com.android.application") }']])), true);
  assert.equal(hasAndroidGradle(new Map([['a/build.gradle', 'plugins { }']])), false);
});
