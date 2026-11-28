import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { markSnapshot, restoreSnapshot, saveSnapshot, snapshotStatus } from '../scripts/lib/fix-snapshot.js';

const cliPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'fix-snapshot.js');
const ID = 'issue-1';
const EIGHT_MIB = 8 * 1024 * 1024;

function makeDir(t, prefix = 'crashpilot-snap-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function git(root, ...args) {
  return execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { encoding: 'utf8' });
}

function makeRepo(t, files = {}) {
  const root = makeDir(t);
  git(root, 'init', '-q');
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), content);
  }
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'init', '--no-gpg-sign');
  return root;
}

function runCli(args) {
  return spawnSync(process.execPath, [cliPath, ...args], { encoding: 'utf8' });
}

function assertRefusal(fn, pattern) {
  assert.throws(fn, (error) => {
    assert.match(error.message, pattern);
    return true;
  });
}

const SAMPLES = {
  'crlf.kt': Buffer.from('line one\r\nline two\r\n'),
  'no-newline.kt': Buffer.from('fun main() {}'),
  'utf8.kt': Buffer.from('val s = "héllo wörld, 日本語, 🚀"\n', 'utf8'),
  'empty.kt': Buffer.alloc(0),
};

test('save then restore is byte-exact for CRLF, no trailing newline, UTF-8 multibyte and an empty file', (t) => {
  const root = makeRepo(t, SAMPLES);
  saveSnapshot(root, ID, Object.keys(SAMPLES));
  for (const name of Object.keys(SAMPLES)) writeFileSync(join(root, name), 'patched\n');
  markSnapshot(root, ID, Object.keys(SAMPLES));
  const result = restoreSnapshot(root, ID);
  assert.deepEqual(result.failed, []);
  assert.deepEqual([...result.restored].sort(), Object.keys(SAMPLES).sort());
  for (const [name, bytes] of Object.entries(SAMPLES)) {
    assert.ok(readFileSync(join(root, name)).equals(bytes), name);
  }
});

test('restore keeps the file mode', (t) => {
  const root = makeRepo(t, { 'run.sh': '#!/bin/sh\n' });
  chmodSync(join(root, 'run.sh'), 0o755);
  saveSnapshot(root, ID, ['run.sh']);
  writeFileSync(join(root, 'run.sh'), 'changed\n');
  chmodSync(join(root, 'run.sh'), 0o600);
  markSnapshot(root, ID, ['run.sh']);
  restoreSnapshot(root, ID);
  assert.equal(statSync(join(root, 'run.sh')).mode & 0o7777, 0o755);
});

test('save reports session, existed, sha256 and new for each file', (t) => {
  const root = makeRepo(t, { 'a.kt': 'abc' });
  const result = saveSnapshot(root, ID, ['a.kt', 'missing/b.kt']);
  assert.equal(typeof result.session, 'string');
  assert.deepEqual(result.files, [
    { path: 'a.kt', existed: true, dirty: false, sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad', new: true },
    { path: 'missing/b.kt', existed: false, dirty: false, sha256: null, new: true },
  ]);
});

test('a file that did not exist is removed on restore, with directories created after the snapshot', (t) => {
  const root = makeRepo(t, { 'src/keep.kt': 'x' });
  saveSnapshot(root, ID, ['src/new/deep/Test.kt']);
  mkdirSync(join(root, 'src/new/deep'), { recursive: true });
  writeFileSync(join(root, 'src/new/deep/Test.kt'), 'test');
  markSnapshot(root, ID, ['src/new/deep/Test.kt']);
  const result = restoreSnapshot(root, ID);
  assert.deepEqual(result.removed, ['src/new/deep/Test.kt']);
  assert.deepEqual(result.removedDirs, ['src/new/deep', 'src/new']);
  assert.equal(existsSync(join(root, 'src/new')), false);
  assert.equal(existsSync(join(root, 'src/keep.kt')), true);
});

test('restore never removes a directory that was there at save or is not empty', (t) => {
  const root = makeRepo(t, { 'src/keep.kt': 'x' });
  saveSnapshot(root, ID, ['src/new/Test.kt', 'src/Other.kt']);
  mkdirSync(join(root, 'src/new'));
  writeFileSync(join(root, 'src/new/Test.kt'), 'test');
  markSnapshot(root, ID, ['src/new/Test.kt']);
  writeFileSync(join(root, 'src/new/user-note.txt'), 'mine');
  const result = restoreSnapshot(root, ID);
  assert.deepEqual(result.removed, ['src/new/Test.kt']);
  assert.deepEqual(result.removedDirs, []);
  assert.equal(readFileSync(join(root, 'src/new/user-note.txt'), 'utf8'), 'mine');
  assert.equal(existsSync(join(root, 'src')), true);
});

test('the first snapshot of a path wins and --fresh replaces the session', (t) => {
  const root = makeRepo(t, { 'a.kt': 'original\n' });
  const first = saveSnapshot(root, ID, ['a.kt']);
  writeFileSync(join(root, 'a.kt'), 'patched\n');
  const second = saveSnapshot(root, ID, ['a.kt']);
  assert.equal(second.files[0].new, false);
  assert.equal(second.files[0].sha256, first.files[0].sha256);
  assert.equal(second.session, first.session);
  markSnapshot(root, ID, ['a.kt']);
  restoreSnapshot(root, ID);
  assert.equal(readFileSync(join(root, 'a.kt'), 'utf8'), 'original\n');

  writeFileSync(join(root, 'a.kt'), 'second state\n');
  const fresh = saveSnapshot(root, ID, ['a.kt'], { fresh: true });
  assert.equal(fresh.files[0].new, true);
  assert.notEqual(fresh.session, first.session);
  writeFileSync(join(root, 'a.kt'), 'patched again\n');
  markSnapshot(root, ID, ['a.kt']);
  restoreSnapshot(root, ID);
  assert.equal(readFileSync(join(root, 'a.kt'), 'utf8'), 'second state\n');
});

test('a later save adds a new path to the same session', (t) => {
  const root = makeRepo(t, { 'a.kt': 'a', 'b.kt': 'b' });
  const first = saveSnapshot(root, ID, ['a.kt']);
  const second = saveSnapshot(root, ID, ['a.kt', 'b.kt']);
  assert.deepEqual(second.files.map((f) => f.new), [false, true]);
  assert.equal(second.session, first.session);
  writeFileSync(join(root, 'b.kt'), 'patched');
  markSnapshot(root, ID, ['b.kt']);
  restoreSnapshot(root, ID);
  assert.equal(readFileSync(join(root, 'b.kt'), 'utf8'), 'b');
});

test('dirty is true for a modified tracked file, false for a clean one and null outside a git repo', (t) => {
  const root = makeRepo(t, { 'clean.kt': 'c', 'dirty.kt': 'd' });
  writeFileSync(join(root, 'dirty.kt'), 'd changed');
  const { files } = saveSnapshot(root, ID, ['clean.kt', 'dirty.kt']);
  assert.deepEqual(files.map((f) => f.dirty), [false, true]);

  const plain = makeDir(t, 'crashpilot-nogit-');
  writeFileSync(join(plain, 'a.kt'), 'a');
  assert.equal(saveSnapshot(plain, ID, ['a.kt']).files[0].dirty, null);
});

test('dirty check does not touch the git index or create a lock', (t) => {
  const root = makeRepo(t, { 'a.kt': 'a' });
  const before = readFileSync(join(root, '.git', 'index'));
  saveSnapshot(root, ID, ['a.kt']);
  assert.ok(readFileSync(join(root, '.git', 'index')).equals(before));
  assert.equal(existsSync(join(root, '.git', 'index.lock')), false);
});

test('status reports changed after an edit and unchanged after restore', (t) => {
  const root = makeRepo(t, { 'a.kt': 'a', 'b.kt': 'b' });
  saveSnapshot(root, ID, ['a.kt', 'b.kt', 'new.kt']);
  assert.deepEqual(snapshotStatus(root, ID).files, [
    { path: 'a.kt', changed: false }, { path: 'b.kt', changed: false }, { path: 'new.kt', changed: false },
  ]);
  writeFileSync(join(root, 'a.kt'), 'edited');
  writeFileSync(join(root, 'new.kt'), 'created');
  assert.deepEqual(snapshotStatus(root, ID).files.map((f) => f.changed), [true, false, true]);
  markSnapshot(root, ID, ['a.kt', 'new.kt']);
  restoreSnapshot(root, ID);
  assert.deepEqual(snapshotStatus(root, ID).files.map((f) => f.changed), [false, false, false]);
});

test('snapshots are stored under .crashpilot/snapshots/<id> and the directory is self-ignoring', (t) => {
  const root = makeRepo(t, { 'a.kt': 'a' });
  saveSnapshot(root, 'abc/../x', ['a.kt']);
  assert.equal(readFileSync(join(root, '.crashpilot', '.gitignore'), 'utf8'), '*\n');
  const dir = join(root, '.crashpilot', 'snapshots', 'abc_.._x');
  assert.deepEqual(readdirSync(dir).sort(), ['files', 'manifest.json']);
  assert.equal(git(root, 'status', '--porcelain'), '');
});

test('refuses hostile paths and writes nothing', (t) => {
  const root = makeRepo(t, { 'a.kt': 'a' });
  const outside = makeDir(t, 'crashpilot-outside-');
  writeFileSync(join(outside, 'secret.txt'), 'secret');
  symlinkSync(join(outside, 'secret.txt'), join(root, 'link.txt'));
  symlinkSync(outside, join(root, 'linkdir'));
  const cases = [
    [join(root, 'a.kt'), /absolute/],
    ['/etc/passwd', /absolute/],
    ['../outside.kt', /parent/],
    ['src/../../x.kt', /parent/],
    ['link.txt', /symlink/],
    ['linkdir/secret.txt', /outside the root/],
    ['linkdir/new/x.kt', /outside the root/],
    ['.git/config', /\.git|\.crashpilot/],
    ['.GIT/config', /\.git|\.crashpilot/],
    ['sub/.git/config', /\.git|\.crashpilot/],
    ['.crashpilot/x.md', /\.git|\.crashpilot/],
    ['./.crashpilot/snapshots/y', /\.git|\.crashpilot/],
    ['', /empty|invalid/],
    ['a\0b', /invalid/],
  ];
  for (const [path, pattern] of cases) {
    assertRefusal(() => saveSnapshot(root, ID, ['a.kt', path]), pattern);
  }
  assert.equal(existsSync(join(root, '.crashpilot')), false);
  assert.equal(existsSync(join(root, 'outside.kt')), false);
  assert.equal(readFileSync(join(outside, 'secret.txt'), 'utf8'), 'secret');
});

test('refuses a symlinked parent that points inside .git', (t) => {
  const root = makeRepo(t, { 'a.kt': 'a' });
  symlinkSync(join(root, '.git'), join(root, 'gitlink'));
  assertRefusal(() => saveSnapshot(root, ID, ['gitlink/config']), /\.git|\.crashpilot/);
});

test('refuses a directory, and a file above 8 MiB, and writes nothing', (t) => {
  const root = makeRepo(t, { 'src/a.kt': 'a' });
  writeFileSync(join(root, 'big.bin'), Buffer.alloc(EIGHT_MIB + 1));
  writeFileSync(join(root, 'limit.bin'), Buffer.alloc(EIGHT_MIB));
  assertRefusal(() => saveSnapshot(root, ID, ['src']), /directory/);
  assertRefusal(() => saveSnapshot(root, ID, ['big.bin']), /8 MiB/);
  assert.equal(existsSync(join(root, '.crashpilot')), false);
  assert.equal(saveSnapshot(root, ID, ['limit.bin']).files[0].existed, true);
});

test('refuses an empty path list and an unusable root or id', (t) => {
  const root = makeRepo(t, { 'a.kt': 'a' });
  assertRefusal(() => saveSnapshot(root, ID, []), /no paths/);
  assertRefusal(() => saveSnapshot(join(root, 'nope'), ID, ['a.kt']), /root/);
  assertRefusal(() => saveSnapshot(root, '...', ['a.kt']), /issue id/);
});

test('restore and status refuse without a manifest and create nothing', (t) => {
  const root = makeRepo(t, { 'a.kt': 'a' });
  assertRefusal(() => restoreSnapshot(root, ID), /no snapshot/);
  assertRefusal(() => snapshotStatus(root, ID), /no snapshot/);
  assert.equal(existsSync(join(root, '.crashpilot')), false);
});

test('a corrupt manifest is refused by restore, status and save', (t) => {
  const root = makeRepo(t, { 'a.kt': 'a' });
  saveSnapshot(root, ID, ['a.kt']);
  const manifestPath = join(root, '.crashpilot', 'snapshots', ID, 'manifest.json');
  const entry = { path: 'a.kt', existed: true, dirty: false, mode: 420, sha256: 'a'.repeat(64), blob: 'files/0', missingDir: null };
  const manifest = (file) => JSON.stringify({ version: 1, session: 's', files: [{ ...entry, ...file }] });
  const bad = [
    '{not json',
    '[]',
    manifest({ path: '../x', existed: false, mode: null, sha256: null, blob: null }),
    manifest({ sha256: 'zz' }),
    manifest({ blob: '../../x' }),
    manifest({ existed: false, mode: null, sha256: null, blob: null, missingDir: 'other' }),
  ];
  for (const text of bad) {
    writeFileSync(manifestPath, text);
    assertRefusal(() => restoreSnapshot(root, ID), /corrupt/);
    assertRefusal(() => snapshotStatus(root, ID), /corrupt/);
    assertRefusal(() => saveSnapshot(root, ID, ['a.kt']), /corrupt/);
  }
  writeFileSync(manifestPath, bad[0]);
  assert.equal(saveSnapshot(root, ID, ['a.kt'], { fresh: true }).files[0].new, true);
});

test('restore verifies sha256 and lists mismatches in failed, leaving the file untouched', (t) => {
  const root = makeRepo(t, { 'a.kt': 'a', 'b.kt': 'b' });
  saveSnapshot(root, ID, ['a.kt', 'b.kt']);
  const dir = join(root, '.crashpilot', 'snapshots', ID);
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  writeFileSync(join(dir, manifest.files[0].blob), 'tampered');
  writeFileSync(join(root, 'a.kt'), 'patched a');
  writeFileSync(join(root, 'b.kt'), 'patched b');
  markSnapshot(root, ID, ['a.kt', 'b.kt']);
  const result = restoreSnapshot(root, ID);
  assert.deepEqual(result.restored, ['b.kt']);
  assert.deepEqual(result.failed.map((f) => f.path), ['a.kt']);
  assert.equal(readFileSync(join(root, 'a.kt'), 'utf8'), 'patched a');
  assert.equal(readFileSync(join(root, 'b.kt'), 'utf8'), 'b');
});

test('restore refuses to write through a symlink put in place of a file', (t) => {
  const root = makeRepo(t, { 'a.kt': 'a' });
  const outside = makeDir(t, 'crashpilot-outside-');
  writeFileSync(join(outside, 'target.txt'), 'untouched');
  saveSnapshot(root, ID, ['a.kt']);
  rmSync(join(root, 'a.kt'));
  symlinkSync(join(outside, 'target.txt'), join(root, 'a.kt'));
  const result = restoreSnapshot(root, ID);
  assert.deepEqual(result.failed.map((f) => f.path), ['a.kt']);
  assert.equal(readFileSync(join(outside, 'target.txt'), 'utf8'), 'untouched');
});

test('a symlinked .crashpilot is refused and nothing is written through it', (t) => {
  const root = makeRepo(t, { 'a.kt': 'a' });
  const outside = makeDir(t, 'crashpilot-outside-');
  symlinkSync(outside, join(root, '.crashpilot'));
  assertRefusal(() => saveSnapshot(root, ID, ['a.kt']), /\.crashpilot is not a plain directory/);
  assertRefusal(() => restoreSnapshot(root, ID), /\.crashpilot is not a plain directory/);
  assertRefusal(() => snapshotStatus(root, ID), /\.crashpilot is not a plain directory/);
  assert.deepEqual(readdirSync(outside), []);
  assert.ok(lstatSync(join(root, '.crashpilot')).isSymbolicLink());
});

test('a symlinked snapshots directory is refused', (t) => {
  const root = makeRepo(t, { 'a.kt': 'a' });
  const outside = makeDir(t, 'crashpilot-outside-');
  mkdirSync(join(root, '.crashpilot'));
  symlinkSync(outside, join(root, '.crashpilot', 'snapshots'));
  assertRefusal(() => saveSnapshot(root, ID, ['a.kt']), /snapshots is not a plain directory/);
  assert.deepEqual(readdirSync(outside), []);
});

test('CLI: save, status and restore print JSON and exit 0', (t) => {
  const root = makeRepo(t, { 'a.kt': 'original' });
  const saved = runCli(['save', root, ID, '--fresh', 'a.kt', 'new/b.kt']);
  assert.equal(saved.status, 0, saved.stderr);
  assert.equal(JSON.parse(saved.stdout).files.length, 2);
  writeFileSync(join(root, 'a.kt'), 'patched');
  assert.equal(runCli(['mark', root, ID, 'a.kt']).status, 0);
  const status = runCli(['status', root, ID]);
  assert.equal(status.status, 0);
  assert.deepEqual(JSON.parse(status.stdout).files.map((f) => f.changed), [true, false]);
  const restored = runCli(['restore', root, ID]);
  assert.equal(restored.status, 0);
  assert.deepEqual(JSON.parse(restored.stdout).restored, ['a.kt']);
  assert.equal(readFileSync(join(root, 'a.kt'), 'utf8'), 'original');
});

test('CLI: a refusal exits 1 with one stderr line and no stdout', (t) => {
  const root = makeRepo(t, { 'a.kt': 'a' });
  for (const args of [['save', root, ID, '../x'], ['restore', root, ID], ['status', root, ID]]) {
    const result = runCli(args);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^crashpilot-fix-snapshot: [^\n]+\n$/);
    assert.ok(!result.stderr.includes(root));
  }
});

test('CLI: a restore with failures exits 1 and still prints the result', (t) => {
  const root = makeRepo(t, { 'a.kt': 'a' });
  saveSnapshot(root, ID, ['a.kt']);
  const dir = join(root, '.crashpilot', 'snapshots', ID);
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  writeFileSync(join(dir, manifest.files[0].blob), 'tampered');
  writeFileSync(join(root, 'a.kt'), 'patched');
  markSnapshot(root, ID, ['a.kt']);
  const result = runCli(['restore', root, ID]);
  assert.equal(result.status, 1);
  assert.equal(JSON.parse(result.stdout).failed.length, 1);
  assert.match(result.stderr, /^crashpilot-fix-snapshot: [^\n]+\n$/);
});

test('a failing --fresh leaves the old snapshot restorable byte-exact', (t) => {
  if (process.getuid?.() === 0) return t.skip('root can read any file');
  const root = makeRepo(t, { 'a.kt': 'original\r\n', 'b.kt': 'b' });
  saveSnapshot(root, ID, ['a.kt']);
  writeFileSync(join(root, 'a.kt'), 'patched');
  markSnapshot(root, ID, ['a.kt']);
  chmodSync(join(root, 'b.kt'), 0o000);
  const cli = runCli(['save', root, ID, '--fresh', 'a.kt', 'b.kt']);
  assert.equal(cli.status, 1);
  assert.equal(runCli(['status', root, ID]).status, 0);
  const result = restoreSnapshot(root, ID);
  assert.deepEqual(result.failed, []);
  assert.equal(readFileSync(join(root, 'a.kt'), 'utf8'), 'original\r\n');
  assert.equal(readdirSync(join(root, '.crashpilot', 'snapshots', ID, 'files')).length, 1);
});

test('a successful --fresh drops the blobs of the old session', (t) => {
  const root = makeRepo(t, { 'a.kt': 'a', 'b.kt': 'b' });
  saveSnapshot(root, ID, ['a.kt', 'b.kt']);
  saveSnapshot(root, ID, ['a.kt'], { fresh: true });
  assert.equal(readdirSync(join(root, '.crashpilot', 'snapshots', ID, 'files')).length, 1);
  writeFileSync(join(root, 'a.kt'), 'patched');
  markSnapshot(root, ID, ['a.kt']);
  assert.deepEqual(restoreSnapshot(root, ID).restored, ['a.kt']);
  assert.equal(readFileSync(join(root, 'a.kt'), 'utf8'), 'a');
});

test('a leftover that cannot be cleaned up does not undo a --fresh save that already swapped', (t) => {
  const root = makeRepo(t, { 'a.kt': 'original\r\n' });
  saveSnapshot(root, ID, ['a.kt']);
  mkdirSync(join(root, '.crashpilot', 'snapshots', ID, 'files', 'unexpected-dir'));
  const saved = saveSnapshot(root, ID, ['a.kt'], { fresh: true });
  assert.equal(saved.files[0].new, true);
  writeFileSync(join(root, 'a.kt'), 'patched');
  markSnapshot(root, ID, ['a.kt']);
  const result = restoreSnapshot(root, ID);
  assert.deepEqual(result.failed, []);
  assert.equal(readFileSync(join(root, 'a.kt'), 'utf8'), 'original\r\n');
});

// A unix socket stands in for a FIFO: both are existing non-regular files, and a socket needs no external command.
function listenOnSocket(t, path) {
  const server = createServer();
  t.after(() => server.close());
  return new Promise((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(path, resolveListen);
  });
}

test('restore refuses a target that exists and is not a regular file', async (t) => {
  const root = makeRepo(t, { 'a.kt': 'a' });
  saveSnapshot(root, ID, ['a.kt', 'new.kt']);
  rmSync(join(root, 'a.kt'));
  try {
    await listenOnSocket(t, join(root, 'a.kt'));
    await listenOnSocket(t, join(root, 'new.kt'));
  } catch {
    return t.skip('unix sockets are not available');
  }
  const result = restoreSnapshot(root, ID);
  assert.deepEqual(result.failed.map((f) => f.path), ['a.kt', 'new.kt']);
  assert.ok(result.failed.every((f) => f.reason === 'path is not a regular file'));
  assert.ok(lstatSync(join(root, 'a.kt')).isSocket());
  assert.ok(lstatSync(join(root, 'new.kt')).isSocket());
});

test('CLI: usage errors exit 2', (t) => {
  const root = makeRepo(t, { 'a.kt': 'a' });
  const cases = [[], ['bogus', root, ID], ['save', root, ID], ['save', root, ID, '--fresh'], ['restore', root], ['status', root, ID, 'extra']];
  for (const args of cases) {
    const result = runCli(args);
    assert.equal(result.status, 2, args.join(' '));
    assert.match(result.stderr, /^crashpilot-fix-snapshot: usage: [^\n]+\n$/);
  }
});

const OUTSIDE = 'changed outside CrashPilot';
const manifestOf = (root) => JSON.parse(readFileSync(join(root, '.crashpilot', 'snapshots', ID, 'manifest.json'), 'utf8'));
const sha256 = (text) => createHash('sha256').update(text).digest('hex');

test('mark records the sha256 of the bytes CrashPilot just wrote, per snapshotted path', (t) => {
  const root = makeRepo(t, { 'a.kt': 'a' });
  saveSnapshot(root, ID, ['a.kt', 'src/new/T.kt']);
  writeFileSync(join(root, 'a.kt'), 'patched');
  mkdirSync(join(root, 'src/new'), { recursive: true });
  writeFileSync(join(root, 'src/new/T.kt'), 'test');
  const result = markSnapshot(root, ID, ['a.kt', 'src/new/T.kt']);
  assert.deepEqual(result.files, [{ path: 'a.kt', marked: sha256('patched') }, { path: 'src/new/T.kt', marked: sha256('test') }]);
  assert.deepEqual(manifestOf(root).files.map((f) => f.marked), [sha256('patched'), sha256('test')]);
});

test('save writes marked null, a later save keeps a mark and --fresh drops it', (t) => {
  const root = makeRepo(t, { 'a.kt': 'a', 'b.kt': 'b' });
  saveSnapshot(root, ID, ['a.kt']);
  assert.equal(manifestOf(root).files[0].marked, null);
  writeFileSync(join(root, 'a.kt'), 'patched');
  markSnapshot(root, ID, ['a.kt']);
  saveSnapshot(root, ID, ['a.kt', 'b.kt']);
  assert.deepEqual(manifestOf(root).files.map((f) => f.marked), [sha256('patched'), null]);
  saveSnapshot(root, ID, ['a.kt'], { fresh: true });
  assert.equal(manifestOf(root).files[0].marked, null);
});

test('mark refuses a path that is not in the snapshot, a missing file and a symlink, and writes nothing', (t) => {
  const root = makeRepo(t, { 'a.kt': 'a', 'other.kt': 'o' });
  saveSnapshot(root, ID, ['a.kt', 'new.kt', 'link.kt']);
  symlinkSync(join(root, 'other.kt'), join(root, 'link.kt'));
  const before = readFileSync(join(root, '.crashpilot', 'snapshots', ID, 'manifest.json'));
  assertRefusal(() => markSnapshot(root, ID, ['a.kt', 'other.kt']), /not in the snapshot/);
  assertRefusal(() => markSnapshot(root, ID, ['a.kt', 'new.kt']), /missing/);
  assertRefusal(() => markSnapshot(root, ID, ['link.kt']), /symlink/);
  assertRefusal(() => markSnapshot(root, ID, ['../x.kt']), /parent/);
  assertRefusal(() => markSnapshot(root, ID, []), /no paths/);
  assert.ok(readFileSync(join(root, '.crashpilot', 'snapshots', ID, 'manifest.json')).equals(before));
});

test('mark refuses without a snapshot and creates nothing', (t) => {
  const root = makeRepo(t, { 'a.kt': 'a' });
  assertRefusal(() => markSnapshot(root, ID, ['a.kt']), /no snapshot/);
  assert.equal(existsSync(join(root, '.crashpilot')), false);
});

test('restore leaves a snapshotted file that CrashPilot never changed alone and does not list it', (t) => {
  const root = makeRepo(t, { 'a.kt': 'a' });
  saveSnapshot(root, ID, ['a.kt', 'new.kt']);
  assert.deepEqual(restoreSnapshot(root, ID), { restored: [], removed: [], removedDirs: [], failed: [] });
  assert.equal(readFileSync(join(root, 'a.kt'), 'utf8'), 'a');
});

test('restore never overwrites a file changed outside CrashPilot and lists it in failed', (t) => {
  const root = makeRepo(t, { 'edited.kt': 'e', 'unmarked.kt': 'u', 'kept.kt': 'k', 'gone.kt': 'g' });
  saveSnapshot(root, ID, ['edited.kt', 'unmarked.kt', 'kept.kt', 'gone.kt', 'created.kt', 'user-new.kt']);
  writeFileSync(join(root, 'edited.kt'), 'patched');
  writeFileSync(join(root, 'created.kt'), 'test');
  markSnapshot(root, ID, ['edited.kt', 'created.kt']);
  writeFileSync(join(root, 'edited.kt'), 'patched, then the user typed here');
  writeFileSync(join(root, 'created.kt'), 'test, then the user typed here');
  writeFileSync(join(root, 'unmarked.kt'), 'the user typed here');
  writeFileSync(join(root, 'user-new.kt'), 'the user made this');
  rmSync(join(root, 'gone.kt'));
  const result = restoreSnapshot(root, ID);
  assert.deepEqual(result.restored, []);
  assert.deepEqual(result.removed, []);
  assert.deepEqual(result.failed, ['edited.kt', 'unmarked.kt', 'gone.kt', 'created.kt', 'user-new.kt'].map((path) => ({ path, reason: OUTSIDE })));
  assert.equal(readFileSync(join(root, 'edited.kt'), 'utf8'), 'patched, then the user typed here');
  assert.equal(readFileSync(join(root, 'created.kt'), 'utf8'), 'test, then the user typed here');
  assert.equal(readFileSync(join(root, 'unmarked.kt'), 'utf8'), 'the user typed here');
  assert.equal(readFileSync(join(root, 'user-new.kt'), 'utf8'), 'the user made this');
  assert.equal(existsSync(join(root, 'gone.kt')), false);
  assert.equal(readFileSync(join(root, 'kept.kt'), 'utf8'), 'k');
});

test('Gate 2 cancelled: Revert removes the marked test file and leaves the never-edited target alone', (t) => {
  const root = makeRepo(t, { 'app/src/main/Cart.kt': 'shipped\n' });
  writeFileSync(join(root, 'app/src/main/Cart.kt'), 'shipped\n// local note\n');
  const test = 'app/src/test/java/CartTest.kt';
  saveSnapshot(root, ID, [test], { fresh: true });
  mkdirSync(join(root, 'app/src/test/java'), { recursive: true });
  writeFileSync(join(root, test), 'class CartTest');
  markSnapshot(root, ID, [test]);
  assert.equal(saveSnapshot(root, ID, ['app/src/main/Cart.kt']).files[0].dirty, true);
  writeFileSync(join(root, 'app/src/main/Cart.kt'), 'shipped\n// local note\n// typed while Gate 2 was open\n');
  const result = restoreSnapshot(root, ID);
  assert.deepEqual(result.removed, [test]);
  assert.deepEqual(result.removedDirs, ['app/src/test/java', 'app/src/test']);
  assert.deepEqual(result.failed, [{ path: 'app/src/main/Cart.kt', reason: OUTSIDE }]);
  assert.equal(readFileSync(join(root, 'app/src/main/Cart.kt'), 'utf8'), 'shipped\n// local note\n// typed while Gate 2 was open\n');
});

test('a manifest with a malformed mark is corrupt', (t) => {
  const root = makeRepo(t, { 'a.kt': 'a' });
  saveSnapshot(root, ID, ['a.kt']);
  const manifestPath = join(root, '.crashpilot', 'snapshots', ID, 'manifest.json');
  const manifest = manifestOf(root);
  for (const marked of ['zz', 1, true]) {
    writeFileSync(manifestPath, JSON.stringify({ ...manifest, files: [{ ...manifest.files[0], marked }] }));
    assertRefusal(() => restoreSnapshot(root, ID), /corrupt/);
    assertRefusal(() => markSnapshot(root, ID, ['a.kt']), /corrupt/);
  }
});

test('CLI: mark prints JSON and exits 0, refuses an unknown path with exit 1', (t) => {
  const root = makeRepo(t, { 'a.kt': 'a' });
  assert.equal(runCli(['save', root, ID, '--fresh', 'a.kt']).status, 0);
  writeFileSync(join(root, 'a.kt'), 'patched');
  const marked = runCli(['mark', root, ID, 'a.kt']);
  assert.equal(marked.status, 0, marked.stderr);
  assert.deepEqual(JSON.parse(marked.stdout), { files: [{ path: 'a.kt', marked: sha256('patched') }] });
  const refused = runCli(['mark', root, ID, 'b.kt']);
  assert.equal(refused.status, 1);
  assert.equal(refused.stdout, '');
  assert.match(refused.stderr, /^crashpilot-fix-snapshot: path is not in the snapshot\n$/);
  assert.equal(runCli(['mark', root, ID]).status, 2);
  assert.equal(runCli(['mark', root, ID, '--fresh', 'a.kt']).status, 1);
});

test('restore lists an oversize file at a path that did not exist as changed outside CrashPilot, and keeps it', (t) => {
  const root = makeRepo(t, { 'a.kt': 'a' });
  saveSnapshot(root, ID, ['big.bin']);
  writeFileSync(join(root, 'big.bin'), Buffer.alloc(EIGHT_MIB + 1));
  const result = restoreSnapshot(root, ID);
  assert.deepEqual(result.failed, [{ path: 'big.bin', reason: OUTSIDE }]);
  assert.equal(statSync(join(root, 'big.bin')).size, EIGHT_MIB + 1);
});
