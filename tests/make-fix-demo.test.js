import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const maker = join(here, 'e2e', 'make-fix-demo.js');
const lifecycleDir = join(here, 'fixtures', 'fix-lifecycle');
const fakeServer = join(here, 'e2e', 'fake-crashlytics-mcp.js');

// Stands in for Gradle: records how it was called and creates only the wrapper files. Real Gradle never runs in npm test.
const STUB = (log) => `#!/bin/sh
echo "$PWD|$*" > "${log}"
mkdir -p gradle/wrapper
echo '#!/bin/sh' > gradlew
echo '@echo off' > gradlew.bat
echo 'distributionUrl=gradle-9.6.0-bin.zip' > gradle/wrapper/gradle-wrapper.properties
echo 'jar' > gradle/wrapper/gradle-wrapper.jar
`;

function withDemo(body, { stub, env = {} } = {}) {
  const base = mkdtempSync(join(tmpdir(), 'fix-demo-'));
  try {
    const gradle = join(base, 'stub-gradle');
    const log = join(base, 'gradle-call.txt');
    writeFileSync(gradle, stub ?? STUB(log));
    chmodSync(gradle, 0o755);
    const out = join(base, 'demo');
    const spawn = (args) => spawnSync(process.execPath, [maker, ...args], { encoding: 'utf8', env: { ...process.env, ANDROID_HOME: '', ...env } });
    const git = (...args) => spawnSync('git', ['-C', out, ...args], { encoding: 'utf8' });
    return body({ base, out, gradle, log, spawn, git });
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

const lineOf = (text, n) => text.split('\n')[n - 1];
const CART = 'app/src/main/java/com/example/crashpilot/checkout/CartViewModel.kt';
const ACTIVITY = 'app/src/main/java/com/example/crashpilot/checkout/CheckoutActivity.kt';

test('creates the repo, the wrapper commit, the files and the tags', () => withDemo(({ out, gradle, log, spawn, git }) => {
  const run = spawn([out, '--gradle', gradle]);
  assert.equal(run.status, 0, run.stderr);
  const [cwd, args] = readFileSync(log, 'utf8').trim().split('|');
  assert.ok(cwd.endsWith('/demo'));
  assert.equal(args, 'wrapper --gradle-version 9.6.0');
  for (const file of ['gradlew', 'gradle/wrapper/gradle-wrapper.properties', 'settings.gradle.kts', 'build.gradle.kts', 'app/build.gradle.kts',
    'app/src/main/AndroidManifest.xml', CART, ACTIVITY, '.gitignore']) assert.ok(existsSync(join(out, file)), file);
  assert.equal(git('status', '--porcelain').stdout, '');
  assert.deepEqual(git('tag', '--list').stdout.split('\n').filter(Boolean).sort(), ['v4.10.0', 'v4.11.0', 'v4.12.0']);
  assert.ok(git('ls-files').stdout.split('\n').includes('gradlew'), 'wrapper is committed');
}));

test('toolchain matches the verified spike', () => withDemo(({ out, gradle, spawn }) => {
  spawn([out, '--gradle', gradle]);
  const root = readFileSync(join(out, 'build.gradle.kts'), 'utf8');
  const app = readFileSync(join(out, 'app/build.gradle.kts'), 'utf8');
  assert.match(root, /com\.android\.application"\) version "9\.4\.1"/);
  assert.doesNotMatch(root + app, /kotlin/i, 'AGP 9 built-in Kotlin: no Kotlin plugin');
  assert.match(app, /junit:junit:4\.13\.2/);
  assert.match(app, /compileSdk = 36/);
  assert.match(app, /minSdk = 24/);
  assert.match(app, /namespace = "com\.example\.crashpilot"/);
}));

test('CartViewModel has the coupon check on line 142 at HEAD and at v4.11.0', () => withDemo(({ out, gradle, spawn, git }) => {
  spawn([out, '--gradle', gradle]);
  const head = readFileSync(join(out, CART), 'utf8');
  assert.equal(lineOf(head, 142).trim(), 'check(!expired) { "Coupon expired" }');
  assert.match(lineOf(head, 141), /fun applyCoupon\(/);
  assert.equal(lineOf(git('show', `v4.11.0:${CART}`).stdout, 142).trim(), 'check(!expired) { "Coupon expired" }');
  assert.doesNotMatch(git('show', `v4.10.0:${CART}`).stdout, /Coupon expired/);
}));

test('there is exactly one CartViewModel.kt and applyCoupon needs no Android or coroutines', () => withDemo(({ out, gradle, spawn, git }) => {
  spawn([out, '--gradle', gradle]);
  const files = git('ls-files').stdout.split('\n').filter((f) => f.endsWith('CartViewModel.kt'));
  assert.deepEqual(files, [CART]);
  const head = readFileSync(join(out, CART), 'utf8');
  assert.doesNotMatch(head, /import (android|kotlinx)/);
  assert.match(git('ls-files').stdout, /app\/src\/test\/java\/.*CartViewModelTest\.kt/);
  const test = readFileSync(join(out, 'app/src/test/java/com/example/crashpilot/checkout/CartViewModelTest.kt'), 'utf8');
  assert.match(test, /import org\.junit\.Test/);
}));

test('CheckoutActivity throws the lifecycle exception on line 57', () => withDemo(({ out, gradle, spawn }) => {
  spawn([out, '--gradle', gradle]);
  const text = readFileSync(join(out, ACTIVITY), 'utf8');
  assert.match(lineOf(text, 57), /Can not perform this action after onSaveInstanceState/);
  assert.match(lineOf(text, 56) + lineOf(text, 55) + lineOf(text, 54), /onResume/);
}));

test('versionName follows the slice-2 gate history, tagged per release', () => withDemo(({ out, gradle, spawn, git }) => {
  spawn([out, '--gradle', gradle]);
  for (const version of ['4.10.0', '4.11.0', '4.12.0']) {
    assert.match(git('show', `v${version}:app/build.gradle.kts`).stdout, new RegExp(`versionName = "${version}"`));
  }
  assert.match(git('show', 'v4.12.0:app/build.gradle.kts').stdout, /versionCode = 4120/);
  const subjects = git('log', '--format=%s', 'main').stdout.split('\n').filter(Boolean);
  assert.deepEqual(subjects, ['Release 4.12.0', 'Validate coupon state in CartViewModel.applyCoupon', 'Initial cart module']);
  assert.equal(git('rev-parse', 'v4.12.0').stdout, git('rev-parse', 'main').stdout);
}));

test('already-fixed branch returns false for expired coupons and the repo ends on main', () => withDemo(({ out, gradle, spawn, git }) => {
  spawn([out, '--gradle', gradle]);
  assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD').stdout.trim(), 'main');
  const fixed = git('show', `already-fixed:${CART}`).stdout;
  assert.doesNotMatch(fixed, /Coupon expired/);
  assert.match(fixed, /if \(expired\) return false/);
  assert.equal(lineOf(fixed, 142).trim(), 'if (expired) return false');
  assert.equal(git('merge-base', '--is-ancestor', 'v4.12.0', 'already-fixed').status, 0);
}));

test('commits use the synthetic identity and the user config is not used', () => withDemo(({ out, gradle, spawn, git }) => {
  spawn([out, '--gradle', gradle]);
  const people = git('log', '--all', '--format=%an <%ae>|%cn <%ce>').stdout.split('\n').filter(Boolean);
  assert.ok(people.length >= 4);
  for (const line of people) assert.equal(line, 'gate <gate@example.com>|gate <gate@example.com>');
  assert.equal(git('config', '--local', '--list').stdout.includes('user.'), false);
}));

test('.gitignore lists build outputs, and no local.properties is written without ANDROID_HOME', () => withDemo(({ out, gradle, spawn, git }) => {
  const run = spawn([out, '--gradle', gradle]);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(readFileSync(join(out, '.gitignore'), 'utf8').split('\n').filter(Boolean).join(','), 'build/,.gradle/,local.properties');
  assert.equal(existsSync(join(out, 'local.properties')), false, 'no ANDROID_HOME, no file');
}));

test('with ANDROID_HOME set, sdk.dir is written and git status stays clean', () => withDemo(({ out, gradle, spawn, git }) => {
  const run = spawn([out, '--gradle', gradle]);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(readFileSync(join(out, 'local.properties'), 'utf8').trim(), 'sdk.dir=/opt/synthetic-sdk');
  assert.equal(git('status', '--porcelain').stdout, '');
  assert.equal(git('ls-files').stdout.includes('local.properties'), false);
}, { env: { ANDROID_HOME: '/opt/synthetic-sdk' } }));

test('uses synthetic identifiers only', () => withDemo(({ out, gradle, spawn, git }) => {
  spawn([out, '--gradle', gradle]);
  const text = git('grep', '-I', '-h', 'com\\.', 'main', '--', 'app').stdout;
  assert.ok(text.includes('com.example.crashpilot'));
  assert.doesNotMatch(text.replaceAll('com.example.crashpilot', '').replaceAll('com.android', ''), /\bcom\.(?!example)[a-z]+\.[a-z]+/);
}));

test('refuses a missing --gradle, a missing gradle binary and a non-empty outDir', () => withDemo(({ base, out, gradle, spawn }) => {
  assert.equal(spawn([out]).status, 2);
  assert.equal(spawn([out, '--gradle', join(base, 'nope')]).status, 2);
  mkdirSync(out);
  writeFileSync(join(out, 'keep.txt'), 'x');
  const run = spawn([out, '--gradle', gradle]);
  assert.equal(run.status, 2);
  assert.match(run.stderr, /not empty/);
  assert.equal(readFileSync(join(out, 'keep.txt'), 'utf8'), 'x');
}));

test('accepts a gradle bin directory', () => withDemo(({ base, out, spawn }) => {
  const bin = join(base, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'gradle'), STUB(join(base, 'dir-call.txt')));
  chmodSync(join(bin, 'gradle'), 0o755);
  assert.equal(spawn([out, '--gradle', bin]).status, 0);
}));

test('a gradle failure exits 1 and says so', () => withDemo(({ out, gradle, spawn }) => {
  const run = spawn([out, '--gradle', gradle]);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /gradle wrapper failed/);
}, { stub: '#!/bin/sh\nexit 1\n' }));

test('a gradle run that creates no wrapper exits 1', () => withDemo(({ out, gradle, spawn }) => {
  const run = spawn([out, '--gradle', gradle]);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /gradlew/);
}, { stub: '#!/bin/sh\nexit 0\n' }));

test('prints the next steps', () => withDemo(({ out, gradle, spawn }) => {
  const { stdout } = spawn([out, '--gradle', gradle]);
  assert.ok(stdout.includes(out));
  assert.match(stdout, /already-fixed/);
  assert.match(stdout, /fix-lifecycle/);
}));

test('fix-lifecycle fixtures are served by the fake MCP and match the demo', () => {
  for (const file of ['get_issue.yaml.txt', 'list_events.yaml.txt', 'batch_get_events.yaml.txt']) {
    assert.ok(existsSync(join(lifecycleDir, file)), file);
  }
  const events = readFileSync(join(lifecycleDir, 'list_events.yaml.txt'), 'utf8');
  assert.match(events, /symbol: com\.example\.crashpilot\.checkout\.CheckoutActivity\.onResume/);
  assert.match(events, /file: CheckoutActivity\.kt\n {4}line: 57/);
  assert.match(events, /java\.lang\.IllegalStateException: Can not perform this action after onSaveInstanceState/);
  assert.match(events, /displayVersion: 4\.12\.0 \(4120\)/);
  const issue = readFileSync(join(lifecycleDir, 'get_issue.yaml.txt'), 'utf8');
  assert.doesNotMatch(issue, /5f2c9a7d3e1b4c6a8f0e2d4b6a8c0e1f/, 'a different issue id than fixtures/rca');
  const { stdout, status } = spawnSync(process.execPath, [fakeServer], {
    input: `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })}\n`, encoding: 'utf8',
    env: { ...process.env, CRASHPILOT_FAKE_FIXTURES: lifecycleDir },
  });
  assert.equal(status, 0);
  assert.equal(JSON.parse(stdout.split('\n')[0]).result.tools.length, 3);
});

test('fix-lifecycle fixtures carry the PII values that forbidden.txt expects the redactor to remove', () => {
  const forbidden = readFileSync(join(here, 'fixtures', 'rca', 'forbidden.txt'), 'utf8').split('\n').filter(Boolean);
  const all = ['get_issue', 'list_events', 'batch_get_events'].map((n) => readFileSync(join(lifecycleDir, `${n}.yaml.txt`), 'utf8')).join('\n');
  const present = forbidden.filter((v) => all.includes(v));
  assert.ok(present.length >= 8, `only ${present.length} forbidden values are present`);
});
