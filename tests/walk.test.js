import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { walkFiles } from '../scripts/lib/walk.js';

const tempDirs = [];
after(() => tempDirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function makeTempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'crashpilot-walk-'));
  tempDirs.push(dir);
  return dir;
}

function writeTree(root, relPath, content = '') {
  const full = join(root, relPath);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
}

function walkWithSkips(root) {
  const skipped = [];
  const files = walkFiles(root, { onSkip: (path, reason) => skipped.push(`${path}: ${reason}`) });
  return { files, skipped };
}

test('skips a dir whose .git file points into .git/worktrees and reports it', () => {
  const root = makeTempDir();
  writeTree(root, 'app/build.gradle');
  writeTree(root, 'wt/copy/.git', 'gitdir: /work/shop/.git/worktrees/copy\n');
  writeTree(root, 'wt/copy/app/build.gradle');
  const { files, skipped } = walkWithSkips(root);
  assert.deepEqual(files, ['app/build.gradle']);
  assert.deepEqual(skipped, ['wt/copy: skipped nested git worktree']);
});

test('skips a worktree whose .git file uses a relative gitdir', () => {
  const root = makeTempDir();
  writeTree(root, 'wt/copy/.git', 'gitdir: ../../.git/worktrees/copy\n');
  writeTree(root, 'wt/copy/app/build.gradle');
  const { files, skipped } = walkWithSkips(root);
  assert.deepEqual(files, []);
  assert.deepEqual(skipped, ['wt/copy: skipped nested git worktree']);
});

test('descends into a submodule whose .git file points into .git/modules', () => {
  const root = makeTempDir();
  writeTree(root, 'libs/core/.git', 'gitdir: ../../.git/modules/libs/core\n');
  writeTree(root, 'libs/core/build.gradle');
  const { files, skipped } = walkWithSkips(root);
  assert.deepEqual(files, ['libs/core/.git', 'libs/core/build.gradle']);
  assert.deepEqual(skipped, []);
});

test('skips a dir with a .git directory and reports it as a nested repository', () => {
  const root = makeTempDir();
  writeTree(root, 'vendor/other/.git/HEAD', 'ref: refs/heads/main\n');
  writeTree(root, 'vendor/other/build.gradle');
  const { files, skipped } = walkWithSkips(root);
  assert.deepEqual(files, []);
  assert.deepEqual(skipped, ['vendor/other: skipped nested git repository']);
});

test('skips a dir with an unrecognised .git file and reports it as a nested repository', () => {
  const root = makeTempDir();
  writeTree(root, 'odd/.git', 'not a gitdir pointer\n');
  writeTree(root, 'odd/build.gradle');
  const { files, skipped } = walkWithSkips(root);
  assert.deepEqual(files, []);
  assert.deepEqual(skipped, ['odd: skipped nested git repository']);
});

test('skips a dir whose .git is a symlink and reports it as a nested repository', () => {
  const root = makeTempDir();
  const elsewhere = makeTempDir();
  mkdirSync(join(root, 'linked'));
  symlinkSync(elsewhere, join(root, 'linked', '.git'));
  writeTree(root, 'linked/build.gradle');
  const { files, skipped } = walkWithSkips(root);
  assert.deepEqual(files, []);
  assert.deepEqual(skipped, ['linked: skipped nested git repository']);
});

test('still scans a root that is itself a linked worktree', () => {
  const root = makeTempDir();
  writeTree(root, '.git', 'gitdir: /work/shop/.git/worktrees/feature\n');
  writeTree(root, 'app/build.gradle');
  const { files, skipped } = walkWithSkips(root);
  assert.deepEqual(files, ['.git', 'app/build.gradle']);
  assert.deepEqual(skipped, []);
});

test('never lists .claude contents and does not report them', () => {
  const root = makeTempDir();
  writeTree(root, '.claude/settings.json', '{}');
  writeTree(root, '.claude/worktrees/x/.git', 'gitdir: /work/shop/.git/worktrees/x\n');
  writeTree(root, '.claude/worktrees/x/app/google-services.json', '{}');
  writeTree(root, 'app/build.gradle');
  const { files, skipped } = walkWithSkips(root);
  assert.deepEqual(files, ['app/build.gradle']);
  assert.deepEqual(skipped, []);
});

test('never lists .crashpilot contents', () => {
  const root = makeTempDir();
  writeTree(root, '.crashpilot/doctor-report.md', '# report');
  writeTree(root, '.crashpilot/app/google-services.json', '{}');
  writeTree(root, 'app/build.gradle');
  const { files, skipped } = walkWithSkips(root);
  assert.deepEqual(files, ['app/build.gradle']);
  assert.deepEqual(skipped, []);
});

test('does not report nested repositories inside ignored dirs or beyond maxDepth', () => {
  const root = makeTempDir();
  writeTree(root, 'node_modules/pkg/.git/HEAD', 'ref: refs/heads/main\n');
  writeTree(root, 'a/b/.git/HEAD', 'ref: refs/heads/main\n');
  writeTree(root, 'top.txt');
  const skipped = [];
  const files = walkFiles(root, { maxDepth: 1, onSkip: (path) => skipped.push(path) });
  assert.deepEqual(files, ['top.txt']);
  assert.deepEqual(skipped, []);
});

test('works without an onSkip callback', () => {
  const root = makeTempDir();
  writeTree(root, 'vendor/other/.git/HEAD', 'ref: refs/heads/main\n');
  writeTree(root, 'vendor/other/build.gradle');
  writeTree(root, 'top.txt');
  assert.deepEqual(walkFiles(root), ['top.txt']);
});

test('skips a linked worktree of a submodule (gitdir under .git/modules/<name>/worktrees/)', () => {
  const root = makeTempDir();
  writeTree(root, 'sub/.git', 'gitdir: ../.git/modules/sub\n');
  writeTree(root, 'sub/app/google-services.json', '{}');
  writeTree(root, 'wt/sub/.git', 'gitdir: /work/shop/.git/modules/sub/worktrees/x\n');
  writeTree(root, 'wt/sub/app/google-services.json', '{}');
  const { files, skipped } = walkWithSkips(root);
  assert.deepEqual(files, ['sub/.git', 'sub/app/google-services.json']);
  assert.deepEqual(skipped, ['wt/sub: skipped nested git worktree']);
});

test('labels a linked worktree of a bare repository as a worktree', () => {
  const root = makeTempDir();
  writeTree(root, 'bare/.git', 'gitdir: /srv/shop.git/worktrees/bare\n');
  writeTree(root, 'bare/build.gradle');
  const { files, skipped } = walkWithSkips(root);
  assert.deepEqual(files, []);
  assert.deepEqual(skipped, ['bare: skipped nested git worktree']);
});
