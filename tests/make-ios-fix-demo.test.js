import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { discover } from '../scripts/discovery.js';
import { findReleaseBoundary } from '../scripts/lib/release-boundary.js';
import { locateFrame } from '../scripts/lib/locate-frame.js';
import { walkFiles } from '../scripts/lib/walk.js';

const here = dirname(fileURLToPath(import.meta.url));
const maker = join(here, 'e2e', 'make-ios-fix-demo.js');
const CART = 'DemoShop/CartViewModel.swift';

function withDemo(body, extraArgs = []) {
  const base = mkdtempSync(join(tmpdir(), 'ios-demo-'));
  try {
    const out = join(base, 'demo');
    const run = spawnSync(process.execPath, [maker, out, ...extraArgs], { encoding: 'utf8' });
    const git = (...args) => spawnSync('git', ['-C', out, ...args], { encoding: 'utf8' }).stdout.trim();
    return body({ out, run, git });
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

test('history has tags v4.10.0..v4.12.0, each with its MARKETING_VERSION, on main', () => withDemo(({ out, run, git }) => {
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(git('tag', '--list').split('\n'), ['v4.10.0', 'v4.11.0', 'v4.12.0']);
  for (const version of ['4.10.0', '4.11.0', '4.12.0']) {
    assert.match(git('show', `v${version}:DemoShop.xcodeproj/project.pbxproj`), new RegExp(`MARKETING_VERSION = ${version.replaceAll('.', '\\.')};`));
  }
  assert.equal(git('branch', '--show-current'), 'main');
  assert.equal(git('status', '--porcelain'), '');
  assert.equal(readFileSync(join(out, '.gitignore'), 'utf8').includes('.crashpilot'), true);
}));

test('v4.11.0 adds the crash line, v4.10.0 has none, already-fixed returns instead', () => withDemo(({ git }) => {
  assert.doesNotMatch(git('show', `v4.10.0:${CART}`), /fatalError/);
  const crashing = git('show', `v4.12.0:${CART}`).split('\n');
  assert.match(crashing[10], /fatalError\("Coupon expired"\)/); // line 11, as in the xcresult spike
  assert.doesNotMatch(git('show', `already-fixed:${CART}`), /fatalError/);
  assert.equal(git('log', '--format=%s', '-1', 'already-fixed').length > 0, true);
}));

test('commits use the fixed demo identity', () => withDemo(({ git }) => {
  assert.equal(git('log', '--format=%ae %ce', '-1'), 'gate@example.com gate@example.com');
}));

test('the synchronized variant is found by discovery, release-boundary and locate-frame', () => withDemo(({ out }) => {
  const found = discover(out);
  assert.deepEqual(found.platforms, ['ios']);
  const tests = found.xcode[0].targets.find((t) => t.name === 'DemoShopTests');
  assert.equal(tests.sources, 'synchronized');
  assert.deepEqual(found.xcode[0].schemes[0].testables, [{ target: 'DemoShopTests', project: 'DemoShop.xcodeproj' }]);
  const boundary = findReleaseBoundary(out, '4.12.0');
  assert.equal(boundary.boundary.source, 'tag');
  const frame = locateFrame(out, walkFiles(out), { symbol: 'CartViewModel.applyCoupon(expired:)', file: 'CartViewModel.swift', line: 11 });
  assert.equal(frame.status, 'found');
  assert.equal(frame.candidates[0].path, CART);
}));

test('--classic builds a classic-group test target', () => withDemo(({ out, run }) => {
  assert.equal(run.status, 0, run.stderr);
  const tests = discover(out).xcode[0].targets.find((t) => t.name === 'DemoShopTests');
  assert.equal(tests.sources, 'classic');
}, ['--classic']));

test('usage errors exit 2; a non-empty outDir is refused', () => {
  assert.equal(spawnSync(process.execPath, [maker], { encoding: 'utf8' }).status, 2);
  withDemo(({ out }) => {
    assert.equal(existsSync(out), true);
    const again = spawnSync(process.execPath, [maker, out], { encoding: 'utf8' });
    assert.equal(again.status, 2);
  });
});
