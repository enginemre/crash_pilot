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

const ISSUE_ID = '9a8b7c6d5e4f30211203f4e5d6c7b8a9';
const APP_ID = '1:123456789012:ios:0a1b2c3d4e5f6a7b';
const CONSOLE_URI = `https://console.firebase.google.com/project/crashpilot-synthetic/crashlytics/app/${APP_ID}/issues/${ISSUE_ID}`;
const REPORT = `.crashpilot/reports/${ISSUE_ID}.md`;

// Reads the saved report by the literal keys of fix's step 2 and nothing else.
function readFixKeys(report) {
  const rows = report.split('\n').filter((line) => line.startsWith('|')).map((line) => line.split('|').slice(1, -1).map((cell) => cell.trim()));
  const chosen = rows.filter((cells) => cells.length === 6 && cells[3].startsWith('chosen'));
  const boundary = rows.filter((cells) => cells.length === 2 && /^boundary [0-9a-f]{7,40} \(toVersion[,)]/.test(cells[1]));
  return {
    chosen,
    blamed: /^Blamed exception \(([^)]*)\): `(.*)`$/m.exec(report),
    confidence: /^## Confidence\n(High|Medium|Low) - /m.exec(report)?.[1],
    boundary,
    uri: /https:\/\/console\.firebase\.google\.com\/\S+/.exec(report)?.[0],
  };
}

test('--with-report writes a report fix can parse, and keeps the working tree clean', () => withDemo(({ out, run, git }) => {
  assert.equal(run.status, 0, run.stderr);
  const report = readFileSync(join(out, REPORT), 'utf8');
  const keys = readFixKeys(report);
  assert.equal(keys.chosen.length, 1);
  const [symbol, location, owner, chosen, locate, mapped] = keys.chosen[0];
  assert.equal(location, 'CartViewModel.swift:11');
  assert.equal(symbol, '`CartViewModel.applyCoupon(expired:)`');
  assert.equal(owner, 'DEVELOPER');
  assert.equal(chosen.startsWith('chosen'), true);
  assert.equal(locate, 'found');
  assert.equal(mapped, CART);
  assert.deepEqual(keys.blamed.slice(1), ['6931204857710293846', 'SIGTRAP']);
  assert.equal(keys.confidence, 'High');
  assert.equal(keys.uri, CONSOLE_URI);
  assert.match(report, /^# RCA 9a8b7c6d5e4f30211203f4e5d6c7b8a9: \[DemoShop\] CartViewModel\.swift - CartViewModel\.applyCoupon\(expired:\)$/m);
  assert.equal(readFileSync(join(out, '.crashpilot', '.gitignore'), 'utf8').split('\n').includes('*'), true);
  assert.equal(git('status', '--porcelain'), '');
}, ['--with-report']));

test('--with-report puts the v4.12.0 tag commit in the toVersion boundary row, as release-boundary.js reports it', () => withDemo(({ out, git }) => {
  const [row] = readFixKeys(readFileSync(join(out, REPORT), 'utf8')).boundary;
  const commit = git('rev-parse', 'v4.12.0^{commit}');
  assert.equal(row[1].startsWith(`boundary ${commit} (toVersion)`), true, row[1]);
  assert.match(row[0], /release-boundary\.js/);
  assert.equal(findReleaseBoundary(out, '4.12.0').boundary.commit, commit);
}, ['--with-report']));

test('--with-report keeps the report synthetic and free of the absolute demo path', () => withDemo(({ out }) => {
  const report = readFileSync(join(out, REPORT), 'utf8');
  assert.equal(report.includes(out), false);
  assert.equal(report.includes('v4.12.0'), true);
  assert.doesNotMatch(report, /[\w.]+@[\w.]+\.[a-z]{2,}/i);
}, ['--with-report']));

test('without --with-report no .crashpilot folder exists, and the flag combines with --classic', () => {
  withDemo(({ out }) => assert.equal(existsSync(join(out, '.crashpilot')), false));
  withDemo(({ out, run }) => {
    assert.equal(run.status, 0, run.stderr);
    assert.equal(existsSync(join(out, REPORT)), true);
  }, ['--classic', '--with-report']);
  withDemo(({ out, run }) => {
    assert.equal(run.status, 0, run.stderr);
    assert.equal(existsSync(join(out, REPORT)), true);
  }, ['--with-report', '--classic']);
});

test('an unknown flag is a usage error', () => {
  withDemo(({ run }) => assert.equal(run.status, 2), ['--with-reports']);
});
