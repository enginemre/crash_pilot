import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { findReleaseBoundary } from '../scripts/lib/release-boundary.js';

const IDENTITY = ['-c', 'user.email=t@example.com', '-c', 'user.name=t', '-c', 'commit.gpgsign=false'];
const PBXPROJ = 'App.xcodeproj/project.pbxproj';
const tempDirs = [];
after(() => tempDirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const git = (repo, ...args) => execFileSync('git', ['-C', repo, ...IDENTITY, ...args], { encoding: 'utf8' }).trim();

function makeRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'crashpilot-boundary-ios-'));
  tempDirs.push(dir);
  execFileSync('git', ['-C', dir, 'init', '-q']);
  return dir;
}

function commitFile(repo, relPath, content) {
  const full = join(repo, relPath);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', `edit ${relPath}`);
  return git(repo, 'rev-parse', 'HEAD');
}

const pbxproj = (version) =>
  `\t\t\tbuildSettings = {\n\t\t\t\tCURRENT_PROJECT_VERSION = 1;\n\t\t\t\tMARKETING_VERSION = ${version};\n\t\t\t\tPRODUCT_NAME = App;\n\t\t\t};\n`;
const plist = (version) =>
  `<dict>\n\t<key>CFBundleName</key>\n\t<string>App</string>\n\t<key>CFBundleShortVersionString</key>\n\t<string>${version}</string>\n</dict>\n`;

test('pbxproj MARKETING_VERSION bump is the boundary and the removed literal is previous', () => {
  const repo = makeRepo();
  const first = commitFile(repo, PBXPROJ, pbxproj('4.11.0'));
  const bump = commitFile(repo, PBXPROJ, pbxproj('4.12.0'));
  const result = findReleaseBoundary(repo, '4.12.0');
  assert.equal(result.boundary.commit, bump);
  assert.equal(result.boundary.source, 'version-literal');
  assert.deepEqual(result.previous, { version: '4.11.0', commit: first, source: 'version-literal' });
});

test('xcconfig, XcodeGen and Tuist literals are found', () => {
  const cases = [
    ['Config/Base.xcconfig', (v) => `MARKETING_VERSION = ${v}\n`],
    ['project.yml', (v) => `settings:\n  base:\n    MARKETING_VERSION: "${v}"\n`],
    ['Project.swift', (v) => `settings: .settings(base: ["MARKETING_VERSION": "${v}"])\n`],
  ];
  for (const [path, render] of cases) {
    const repo = makeRepo();
    commitFile(repo, path, render('4.11.0'));
    const bump = commitFile(repo, path, render('4.12.0'));
    assert.equal(findReleaseBoundary(repo, '4.12.0').boundary?.commit, bump, path);
  }
});

test('Info.plist CFBundleShortVersionString on the line before the value counts', () => {
  const repo = makeRepo();
  const first = commitFile(repo, 'App/Info.plist', plist('4.11.0'));
  const bump = commitFile(repo, 'App/Info.plist', plist('4.12.0'));
  const result = findReleaseBoundary(repo, '4.12.0');
  assert.equal(result.boundary.commit, bump);
  assert.deepEqual(result.previous, { version: '4.11.0', commit: first, source: 'version-literal' });
});

test('a plist string that is not under CFBundleShortVersionString is not the boundary', () => {
  const repo = makeRepo();
  commitFile(repo, 'App/Info.plist', plist('4.11.0'));
  commitFile(repo, 'App/Info.plist', plist('4.11.0').replace('<string>App</string>', '<string>4.12.0</string>'));
  assert.equal(findReleaseBoundary(repo, '4.12.0').boundary, null);
});

test('a longer MARKETING_VERSION does not match 4.12.0', () => {
  const repo = makeRepo();
  commitFile(repo, PBXPROJ, pbxproj('14.12.0'));
  commitFile(repo, PBXPROJ, pbxproj('4.12.0.1'));
  assert.equal(findReleaseBoundary(repo, '4.12.0').boundary, null);
});
