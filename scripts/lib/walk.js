import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const IGNORED_DIRS = [
  'node_modules', 'build', '.gradle', 'Pods', 'DerivedData', '.git',
  '.idea', '.dart_tool', 'Carthage', '.build', '.cxx', '.claude', '.crashpilot',
];

const DEFAULT_MAX_DEPTH = 10;
const GITDIR_LINE = /^gitdir:\s*(.+?)\s*$/m;
// `…/.git/worktrees/<name>`, `…/.git/modules/<sub>/worktrees/<name>` and `<bare>.git/worktrees/<name>` all end like this.
const WORKTREE_GITDIR = /\/worktrees\/[^/]+\/?$/;
const SUBMODULE_GITDIR = /(?:^|\/)\.git\/modules\//;

const SKIP_REASONS = {
  worktree: 'skipped nested git worktree',
  repository: 'skipped nested git repository',
};

function readEntries(dir) {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

function readGitdir(gitPath) {
  try {
    if (!lstatSync(gitPath).isFile()) return null;
    const match = GITDIR_LINE.exec(readFileSync(gitPath, 'utf8'));
    return match ? match[1].replaceAll('\\', '/') : null;
  } catch {
    return null;
  }
}

function hasGitEntry(dir) {
  try {
    lstatSync(join(dir, '.git'));
    return true;
  } catch {
    return false;
  }
}

/** Returns why a nested directory must be skipped, or null when it belongs to the project (incl. submodules). */
function nestedGitSkipReason(dir) {
  if (!hasGitEntry(dir)) return null;
  const gitdir = readGitdir(join(dir, '.git'));
  if (gitdir && WORKTREE_GITDIR.test(gitdir)) return SKIP_REASONS.worktree;
  if (gitdir && SUBMODULE_GITDIR.test(gitdir)) return null;
  return SKIP_REASONS.repository;
}

function collectFiles(root, relDir, depth, options, out) {
  for (const entry of readEntries(join(root, relDir))) {
    if (entry.isSymbolicLink()) continue;
    const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
    if (entry.isFile()) {
      out.push(rel);
    } else if (entry.isDirectory() && depth < options.maxDepth && !IGNORED_DIRS.includes(entry.name)) {
      const skipReason = nestedGitSkipReason(join(root, rel));
      if (skipReason) options.onSkip(rel, skipReason);
      else collectFiles(root, rel, depth + 1, options, out);
    }
  }
}

/**
 * Lists files under root as sorted POSIX relative paths. Never follows symlinks.
 * Nested linked worktrees and independent repositories are not scanned; each is reported via onSkip(relPath, reason).
 */
export function walkFiles(root, { maxDepth = DEFAULT_MAX_DEPTH, onSkip = () => {} } = {}) {
  const out = [];
  collectFiles(root, '', 0, { maxDepth, onSkip }, out);
  return out.sort();
}
