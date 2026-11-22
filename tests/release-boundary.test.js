import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findReleaseBoundary, parseDisplayVersion, runGit } from '../scripts/lib/release-boundary.js';
import { main } from '../scripts/release-boundary.js';
import { findTagForVersion, findTagsForVersion } from '../scripts/lib/release-tags.js';

const here = dirname(fileURLToPath(import.meta.url));
const cliPath = join(here, '..', 'scripts', 'release-boundary.js');
const IDENTITY = ['-c', 'user.email=t@example.com', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false'];
const GRADLE_PATH = 'buildSrc/src/main/java/BuildVersions.kt';

const tempDirs = [];
after(() => tempDirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function git(repo, ...args) {
  return execFileSync('git', ['-C', repo, ...IDENTITY, ...args], { encoding: 'utf8' }).trim();
}

function makeRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'crashpilot-boundary-'));
  tempDirs.push(dir);
  execFileSync('git', ['-C', dir, 'init', '-q']);
  return dir;
}

function commitFile(repo, relPath, content, message = `edit ${relPath}`) {
  const full = join(repo, relPath);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', message);
  return git(repo, 'rev-parse', 'HEAD');
}

function kotlinVersion(version) {
  return `object BuildVersions {\n    const val versionName = "${version}"\n}\n`;
}

test('parseDisplayVersion splits name and code', () => {
  assert.deepEqual(parseDisplayVersion('4.12.0 (4120)'), { name: '4.12.0', code: '4120' });
  assert.deepEqual(parseDisplayVersion('  4.12.0  '), { name: '4.12.0', code: null });
  assert.deepEqual(parseDisplayVersion('4.12.0-beta.1 ( 77 )'), { name: '4.12.0-beta.1', code: '77' });
  assert.deepEqual(parseDisplayVersion('4.12.0 ()'), { name: '4.12.0', code: null });
});

for (const tag of ['v4.12.0', '4.12.0', 'release/4.12.0', 'android-4.12.0']) {
  test(`tag form ${tag} is the boundary`, () => {
    const repo = makeRepo();
    const previous = commitFile(repo, 'a.txt', '1');
    git(repo, 'tag', tag.replace('4.12.0', '4.11.3'));
    commitFile(repo, 'a.txt', '2');
    const boundary = commitFile(repo, 'a.txt', '3');
    git(repo, 'tag', tag);
    commitFile(repo, 'a.txt', '4');
    const result = findReleaseBoundary(repo, '4.12.0');
    assert.equal(result.version, '4.12.0');
    assert.equal(result.boundary.source, 'tag');
    assert.equal(result.boundary.ref, tag);
    assert.equal(result.boundary.commit, boundary);
    assert.match(result.boundary.date, /^\d{4}-\d\d-\d\dT/);
    assert.deepEqual(result.previous, { version: '4.11.3', commit: previous, source: 'tag' });
  });
}

test('tag boundary resolves annotated tags to the commit and picks the highest lower version', () => {
  const repo = makeRepo();
  commitFile(repo, 'a.txt', '1');
  git(repo, 'tag', 'v4.2.0');
  const highestLower = commitFile(repo, 'a.txt', '2');
  git(repo, 'tag', 'v4.11.3');
  commitFile(repo, 'a.txt', '3');
  git(repo, 'tag', 'v4.13.0');
  const boundary = commitFile(repo, 'a.txt', '4');
  git(repo, 'tag', '-a', 'v4.12.0', '-m', 'release');
  const result = findReleaseBoundary(repo, '4.12.0');
  assert.equal(result.boundary.commit, boundary);
  assert.equal(result.previous.version, '4.11.3');
  assert.equal(result.previous.commit, highestLower);
});

test('findTagForVersion prefers no prefix, then v, then android, then the rest in sort order', () => {
  const all = ['release/4.12.0', 'android-4.12.0', 'v4.12.0', '4.12.0', 'abc-4.12.0'];
  assert.equal(findTagForVersion(all, '4.12.0'), '4.12.0');
  assert.equal(findTagForVersion(all.filter((tag) => tag !== '4.12.0'), '4.12.0'), 'v4.12.0');
  assert.equal(findTagForVersion(['release/4.12.0', 'android-4.12.0', 'abc-4.12.0'], '4.12.0'), 'android-4.12.0');
  assert.equal(findTagForVersion(['release/4.12.0', 'abc-4.12.0'], '4.12.0'), 'abc-4.12.0');
  assert.deepEqual(findTagsForVersion(all, '4.12.0'), ['4.12.0', 'v4.12.0', 'android-4.12.0', 'abc-4.12.0', 'release/4.12.0']);
  assert.equal(findTagForVersion(['v4.11.0'], '4.12.0'), null);
});

test('several tags for one version: the preferred one wins and a note says so', () => {
  const repo = makeRepo();
  commitFile(repo, 'a.txt', '1');
  git(repo, 'tag', 'android-4.11.0');
  const previous = commitFile(repo, 'a.txt', '2');
  git(repo, 'tag', 'v4.11.0');
  commitFile(repo, 'a.txt', '3');
  git(repo, 'tag', 'android-4.12.0');
  const boundary = commitFile(repo, 'a.txt', '4');
  git(repo, 'tag', 'v4.12.0');
  const result = findReleaseBoundary(repo, '4.12.0');
  assert.equal(result.boundary.commit, boundary);
  assert.equal(result.boundary.ref, 'v4.12.0');
  assert.deepEqual(result.previous, { version: '4.11.0', commit: previous, source: 'tag' });
  assert.deepEqual(result.notes, ['several tags match 4.12.0; using v4.12.0', 'several tags match 4.11.0; using v4.11.0']);
});

test('one tag per version adds no note', () => {
  const repo = makeRepo();
  commitFile(repo, 'a.txt', '1');
  git(repo, 'tag', 'v4.11.0');
  commitFile(repo, 'a.txt', '2');
  git(repo, 'tag', 'v4.12.0');
  assert.deepEqual(findReleaseBoundary(repo, '4.12.0').notes, []);
});

test('a tag of another version that merely contains the digits is not matched', () => {
  const repo = makeRepo();
  commitFile(repo, 'a.txt', '1');
  git(repo, 'tag', 'v14.12.0');
  git(repo, 'tag', 'v4.12.01');
  git(repo, 'tag', 'v4.12.0-rc1');
  const result = findReleaseBoundary(repo, '4.12.0');
  assert.equal(result.boundary, null);
});

test('lagging tags do not match; the buildSrc constant is found by literal', () => {
  const repo = makeRepo();
  commitFile(repo, GRADLE_PATH, kotlinVersion('9.8.12'));
  git(repo, 'tag', '7.8.1');
  git(repo, 'tag', '7.8.0');
  const filler = commitFile(repo, 'src/Main.kt', 'class Main\n');
  const bump = commitFile(repo, GRADLE_PATH, kotlinVersion('9.8.13'));
  commitFile(repo, 'src/Main.kt', 'class Main2\n');
  const result = findReleaseBoundary(repo, '9.8.13');
  assert.equal(result.boundary.source, 'version-literal');
  assert.equal(result.boundary.commit, bump);
  assert.equal(result.boundary.ref, null);
  assert.equal(result.previous.version, '9.8.12');
  assert.equal(result.previous.source, 'version-literal');
  assert.notEqual(result.previous.commit, filler);
  assert.equal(result.previous.commit, git(repo, 'rev-list', '--max-parents=0', 'HEAD'));
});

test('buildSrc constant without tags: commit adds the literal and previous is the removed literal', () => {
  const repo = makeRepo();
  const first = commitFile(repo, GRADLE_PATH, kotlinVersion('4.11.3'));
  commitFile(repo, 'src/Main.kt', 'class Main\n');
  const bump = commitFile(repo, GRADLE_PATH, kotlinVersion('4.12.0'));
  commitFile(repo, GRADLE_PATH, kotlinVersion('4.12.1'));
  const result = findReleaseBoundary(repo, '4.12.0');
  assert.equal(result.boundary.source, 'version-literal');
  assert.equal(result.boundary.commit, bump);
  assert.deepEqual(result.previous, { version: '4.11.3', commit: first, source: 'version-literal' });
});

test('previous uses a tag when the previous literal is tagged', () => {
  const repo = makeRepo();
  commitFile(repo, GRADLE_PATH, kotlinVersion('4.11.3'));
  const tagged = commitFile(repo, 'src/Main.kt', 'class Main\n');
  git(repo, 'tag', 'v4.11.3');
  commitFile(repo, GRADLE_PATH, kotlinVersion('4.12.0'));
  const result = findReleaseBoundary(repo, '4.12.0');
  assert.equal(result.boundary.source, 'version-literal');
  assert.deepEqual(result.previous, { version: '4.11.3', commit: tagged, source: 'tag' });
});

const VERSION_FILES = [
  ['app/build.gradle', (v) => `android {\n    defaultConfig {\n        versionName "${v}"\n    }\n}\n`],
  ['app/build.gradle.kts', (v) => `android {\n    defaultConfig {\n        versionName = "${v}"\n    }\n}\n`],
  ['gradle.properties', (v) => `org.gradle.jvmargs=-Xmx2g\nVERSION_NAME=${v}\n`],
  ['gradle/libs.versions.toml', (v) => `[versions]\nversionName = "${v}"\n`],
];

for (const [path, render] of VERSION_FILES) {
  test(`literal found in ${path}`, () => {
    const repo = makeRepo();
    const first = commitFile(repo, path, render('4.11.3'));
    const bump = commitFile(repo, path, render('4.12.0'));
    const result = findReleaseBoundary(repo, '4.12.0');
    assert.equal(result.boundary.source, 'version-literal');
    assert.equal(result.boundary.commit, bump);
    assert.deepEqual(result.previous, { version: '4.11.3', commit: first, source: 'version-literal' });
  });
}

test('version never present: boundary null with note', () => {
  const repo = makeRepo();
  commitFile(repo, GRADLE_PATH, kotlinVersion('4.11.3'));
  git(repo, 'tag', 'v4.11.3');
  const result = findReleaseBoundary(repo, '4.12.0');
  assert.equal(result.boundary, null);
  assert.equal(result.previous, null);
  assert.ok(result.notes.includes('no tag or version literal for 4.12.0'));
});

test('version only in README or a dependency line is not the boundary', () => {
  const repo = makeRepo();
  commitFile(repo, 'README.md', 'Released 4.12.0 today\n');
  commitFile(repo, 'app/build.gradle', 'dependencies {\n    implementation "com.example:lib:4.12.0"\n}\n');
  commitFile(repo, GRADLE_PATH, kotlinVersion('14.12.0'));
  const result = findReleaseBoundary(repo, '4.12.0');
  assert.equal(result.boundary, null);
  assert.ok(result.notes.includes('no tag or version literal for 4.12.0'));
});

test('literal with no removed version has no previous', () => {
  const repo = makeRepo();
  const bump = commitFile(repo, GRADLE_PATH, kotlinVersion('4.12.0'));
  const result = findReleaseBoundary(repo, '4.12.0');
  assert.equal(result.boundary.commit, bump);
  assert.equal(result.previous, null);
  assert.ok(result.notes.some((note) => note.includes('previous')));
});

test('shell-metacharacter version is rejected before any git call', () => {
  const calls = [];
  const spy = (...args) => {
    calls.push(args);
    return '';
  };
  for (const bad of ['4.12.0; rm -rf /', '4.12.0 && id', '$(id)', '', 'a'.repeat(65), '4.12.0\n']) {
    assert.throws(() => findReleaseBoundary('/nonexistent', bad, { git: spy }), /invalid version/i);
  }
  assert.equal(calls.length, 0);
});

test('runGit runs read-only git against the repo', () => {
  const repo = makeRepo();
  const head = commitFile(repo, 'a.txt', '1');
  assert.equal(runGit(repo, ['rev-parse', 'HEAD']).trim(), head);
});

test('non-repository is an error, not an unknown boundary', () => {
  const dir = mkdtempSync(join(tmpdir(), 'crashpilot-boundary-'));
  tempDirs.push(dir);
  assert.throws(() => findReleaseBoundary(dir, '4.12.0'), /not a git repository/);
});

test('a failing history search is reported in notes, not thrown', () => {
  const repo = makeRepo();
  commitFile(repo, 'a.txt', '1');
  const failing = (repoArg, args) => {
    if (args[0] === 'log') throw execError({ code: 'ETIMEDOUT' }, repoArg);
    return runGit(repoArg, args);
  };
  const result = findReleaseBoundary(repo, '4.12.0', { git: failing });
  assert.equal(result.boundary, null);
  assert.ok(result.notes.includes('version literal search failed: timed out after 10 s'));
  assert.ok(result.notes.includes('no tag or version literal for 4.12.0'));
});

function runCli(args) {
  return spawnSync(process.execPath, [cliPath, ...args], { encoding: 'utf8' });
}

test('CLI prints JSON for a display version', () => {
  const repo = makeRepo();
  commitFile(repo, GRADLE_PATH, kotlinVersion('4.11.3'));
  const bump = commitFile(repo, GRADLE_PATH, kotlinVersion('4.12.0'));
  const result = runCli([repo, '4.12.0 (4120)']);
  assert.equal(result.status, 0);
  assert.equal(result.stderr, '');
  const json = JSON.parse(result.stdout);
  assert.equal(json.version, '4.12.0');
  assert.equal(json.boundary.commit, bump);
});

test('CLI exit codes', () => {
  const repo = makeRepo();
  commitFile(repo, 'a.txt', '1');
  const usage = runCli([repo]);
  assert.equal(usage.status, 1);
  assert.match(usage.stderr, /^crashpilot-release-boundary: usage:/);
  const badVersion = runCli([repo, '4.12.0; rm -rf /']);
  assert.equal(badVersion.status, 1);
  assert.match(badVersion.stderr, /invalid version/);
  assert.equal(badVersion.stdout, '');
  const missing = runCli([join(repo, 'nope'), '4.12.0']);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /repo not found or not a directory/);
  const notRepo = mkdtempSync(join(tmpdir(), 'crashpilot-boundary-'));
  tempDirs.push(notRepo);
  const plain = runCli([notRepo, '4.12.0']);
  assert.equal(plain.status, 1);
  assert.match(plain.stderr, /not a git repository/);
});

test('main exits 2 with a fixed message when the search throws an unexpected error', () => {
  const repo = makeRepo();
  const errors = [];
  const code = main([repo, '4.12.0'], {
    find: () => {
      throw execError({ status: 128 }, repo);
    },
    stdout: { write() {} },
    stderr: { write: (text) => errors.push(text) },
  });
  assert.equal(code, 2);
  assert.equal(errors.join(''), 'crashpilot-release-boundary: git exited with status 128\n');
});

/** Mimics execFileSync failures: the message carries the command line and stderr carries paths. */
function execError({ code, status }, repo) {
  return Object.assign(new Error(`Command failed: git -C ${repo} log --reverse`), {
    code,
    status,
    stderr: `fatal: bad object in ${repo}`,
  });
}

function failingOn(commands, error) {
  return (repo, args) => {
    if (commands.includes(args[0])) throw error(repo);
    return runGit(repo, args);
  };
}

test('git failures reach notes only as a fixed vocabulary, never the message, command line or repo path', () => {
  const cases = [
    [{ code: 'ETIMEDOUT' }, 'timed out after 10 s'],
    [{ code: 'ENOBUFS' }, 'output too large'],
    [{ code: 'ENOENT' }, 'git not found'],
    [{ status: 128 }, 'git exited with status 128'],
  ];
  for (const [shape, expected] of cases) {
    const repo = makeRepo();
    commitFile(repo, 'a.txt', '1');
    const result = findReleaseBoundary(repo, '4.12.0', { git: failingOn(['tag', 'log'], (r) => execError(shape, r)) });
    assert.ok(result.notes.includes(`tag listing failed: ${expected}`), result.notes.join('|'));
    assert.ok(result.notes.includes(`version literal search failed: ${expected}`), result.notes.join('|'));
    assert.equal(JSON.stringify(result).includes(repo), false);
    assert.equal(JSON.stringify(result).includes('Command failed'), false);
  }
});

test('CLI exit-2 error line carries no repo path or command line', () => {
  const repo = makeRepo();
  const errors = [];
  const code = main([repo, '4.12.0'], {
    find: (repoArg, version) => findReleaseBoundary(repoArg, version, { git: failingOn(['rev-parse'], (r) => execError({ status: 1 }, r)) }),
    stdout: { write() {} },
    stderr: { write: (text) => errors.push(text) },
  });
  assert.equal(code, 2);
  assert.equal(errors.join(''), 'crashpilot-release-boundary: git rev-parse failed: git exited with status 1\n');
  assert.equal(errors.join('').includes(repo), false);
});

test('git missing from PATH is exit 2 with "git not found"', () => {
  const repo = makeRepo();
  const result = spawnSync(process.execPath, [cliPath, repo, '4.12.0'], { encoding: 'utf8', env: { ...process.env, PATH: '' } });
  assert.equal(result.status, 2);
  assert.equal(result.stderr, 'crashpilot-release-boundary: git rev-parse failed: git not found\n');
});

test('assertRepository: timeout is exit-2 vocabulary, only "not a git repository" is a user error', () => {
  const repo = makeRepo();
  const timeout = failingOn(['rev-parse'], (r) => execError({ code: 'ETIMEDOUT' }, r));
  assert.throws(() => findReleaseBoundary(repo, '4.12.0', { git: timeout }), { code: 'GIT_FAILED', message: 'git rev-parse failed: timed out after 10 s' });
  const notRepo = failingOn(['rev-parse'], (r) =>
    Object.assign(execError({ status: 128 }, r), { stderr: 'fatal: not a git repository (or any of the parent directories): .git' }),
  );
  assert.throws(() => findReleaseBoundary(repo, '4.12.0', { git: notRepo }), { code: 'NOT_A_REPOSITORY', message: 'not a git repository' });
  const dubious = failingOn(['rev-parse'], (r) => Object.assign(execError({ status: 128 }, r), { stderr: 'fatal: detected dubious ownership' }));
  assert.throws(() => findReleaseBoundary(repo, '4.12.0', { git: dubious }), { code: 'GIT_FAILED' });
});

test('tag boundary survives a failing previous-tag lookup', () => {
  const repo = makeRepo();
  commitFile(repo, 'a.txt', '1');
  git(repo, 'tag', 'v4.11.3');
  const boundary = commitFile(repo, 'a.txt', '2');
  git(repo, 'tag', 'v4.12.0');
  const failOnPrevious = (repoArg, args) => {
    if (args[0] === 'rev-list' && args.at(-1) === 'refs/tags/v4.11.3') throw execError({ status: 128 }, repoArg);
    return runGit(repoArg, args);
  };
  const result = findReleaseBoundary(repo, '4.12.0', { git: failOnPrevious });
  assert.equal(result.boundary.source, 'tag');
  assert.equal(result.boundary.commit, boundary);
  assert.equal(result.previous, null);
  assert.ok(result.notes.includes('previous tag lookup failed: git exited with status 128'));
  assert.equal(JSON.stringify(result).includes(repo), false);
});

test('a failing git show skips that candidate with a note and the search continues', () => {
  const repo = makeRepo();
  commitFile(repo, GRADLE_PATH, kotlinVersion('4.11.3'));
  const first = commitFile(repo, GRADLE_PATH, kotlinVersion('4.12.0'));
  commitFile(repo, GRADLE_PATH, kotlinVersion('4.12.1'));
  const second = commitFile(repo, GRADLE_PATH, kotlinVersion('4.12.0'));
  const failOnFirst = (repoArg, args) => {
    if (args[0] === 'show' && args.includes(first)) throw execError({ code: 'ENOBUFS' }, repoArg);
    return runGit(repoArg, args);
  };
  const result = findReleaseBoundary(repo, '4.12.0', { git: failOnFirst });
  assert.equal(result.boundary.commit, second);
  assert.ok(result.notes.includes(`skipped commit ${first.slice(0, 12)}: output too large`), result.notes.join('|'));
  assert.equal(JSON.stringify(result).includes(repo), false);
});

test('SNAPSHOT flow: previous skips the same-base SNAPSHOT and finds the earlier release', () => {
  const repo = makeRepo();
  const earlier = commitFile(repo, GRADLE_PATH, kotlinVersion('9.8.12'));
  commitFile(repo, GRADLE_PATH, kotlinVersion('9.8.13-SNAPSHOT'));
  const release = commitFile(repo, GRADLE_PATH, kotlinVersion('9.8.13'));
  const result = findReleaseBoundary(repo, '9.8.13');
  assert.equal(result.boundary.commit, release);
  assert.deepEqual(result.previous, { version: '9.8.12', commit: earlier, source: 'version-literal' });
});

test('SNAPSHOT flow with no earlier release: previous is null with a note, never the SNAPSHOT', () => {
  const repo = makeRepo();
  commitFile(repo, GRADLE_PATH, kotlinVersion('9.8.13-SNAPSHOT'));
  const release = commitFile(repo, GRADLE_PATH, kotlinVersion('9.8.13'));
  const result = findReleaseBoundary(repo, '9.8.13');
  assert.equal(result.boundary.commit, release);
  assert.equal(result.previous, null);
  assert.ok(result.notes.some((note) => note.includes('chain ended without an earlier version')), result.notes.join('|'));
  assert.equal(result.notes.some((note) => note.includes('not found in the commit')), false);
});

for (const lookalike of ['4.12.0.1', '4.12.0-rc1', '4.12.01']) {
  test(`literal ${lookalike} on a version key is not the boundary for 4.12.0`, () => {
    const repo = makeRepo();
    commitFile(repo, GRADLE_PATH, kotlinVersion('4.11.3'));
    commitFile(repo, GRADLE_PATH, kotlinVersion(lookalike));
    const result = findReleaseBoundary(repo, '4.12.0');
    assert.equal(result.boundary, null);
    assert.ok(result.notes.includes('no tag or version literal for 4.12.0'));
  });
}

test('pickaxe loop skips a rejected first candidate, then finds the real bump', () => {
  const repo = makeRepo();
  const first = commitFile(repo, GRADLE_PATH, kotlinVersion('4.11.3'));
  commitFile(repo, 'app/build.gradle', 'android {\n    defaultConfig {\n        versionName "4.12.0.1"\n    }\n}\n');
  const bump = commitFile(repo, GRADLE_PATH, kotlinVersion('4.12.0'));
  const result = findReleaseBoundary(repo, '4.12.0');
  assert.equal(result.boundary.commit, bump);
  assert.deepEqual(result.previous, { version: '4.11.3', commit: first, source: 'version-literal' });
});

test('a failing same-base follow-up search keeps the boundary and notes the failure', () => {
  const repo = makeRepo();
  commitFile(repo, GRADLE_PATH, kotlinVersion('9.8.12'));
  commitFile(repo, GRADLE_PATH, kotlinVersion('9.8.13-SNAPSHOT'));
  const release = commitFile(repo, GRADLE_PATH, kotlinVersion('9.8.13'));
  let logCalls = 0;
  const failOnSecondLog = (repoArg, args) => {
    if (args[0] === 'log' && (logCalls += 1) === 2) throw execError({ code: 'ETIMEDOUT' }, repoArg);
    return runGit(repoArg, args);
  };
  const result = findReleaseBoundary(repo, '9.8.13', { git: failOnSecondLog });
  assert.equal(result.boundary.commit, release);
  assert.equal(result.boundary.source, 'version-literal');
  assert.equal(result.previous, null);
  assert.ok(result.notes.includes('same-base lookup failed: timed out after 10 s'), result.notes.join('|'));
  assert.equal(JSON.stringify(result).includes(repo), false);
});

test('runGit forces the C locale so git messages are not translated', () => {
  const binDir = mkdtempSync(join(tmpdir(), 'crashpilot-boundary-bin-'));
  tempDirs.push(binDir);
  const fakeGit = join(binDir, 'git');
  writeFileSync(fakeGit, '#!/bin/sh\necho "locale=$LC_ALL/$LANG" >&2\nexit 1\n');
  chmodSync(fakeGit, 0o755);
  const originalPath = process.env.PATH;
  process.env.PATH = `${binDir}:${originalPath}`;
  try {
    assert.throws(() => runGit(binDir, ['rev-parse']), (error) => String(error.stderr).includes('locale=C/C'));
  } finally {
    process.env.PATH = originalPath;
  }
});
