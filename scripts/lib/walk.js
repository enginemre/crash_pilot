import { readdirSync } from 'node:fs';
import { join } from 'node:path';

export const IGNORED_DIRS = [
  'node_modules', 'build', '.gradle', 'Pods', 'DerivedData', '.git',
  '.idea', '.dart_tool', 'Carthage', '.build', '.cxx',
];

const DEFAULT_MAX_DEPTH = 10;

function readEntries(dir) {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

function collectFiles(root, relDir, depth, maxDepth, out) {
  for (const entry of readEntries(join(root, relDir))) {
    if (entry.isSymbolicLink()) continue;
    const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
    if (entry.isFile()) {
      out.push(rel);
    } else if (entry.isDirectory() && depth < maxDepth && !IGNORED_DIRS.includes(entry.name)) {
      collectFiles(root, rel, depth + 1, maxDepth, out);
    }
  }
}

/** Lists files under root as sorted POSIX relative paths. Never follows symlinks. */
export function walkFiles(root, { maxDepth = DEFAULT_MAX_DEPTH } = {}) {
  const out = [];
  collectFiles(root, '', 0, maxDepth, out);
  return out.sort();
}
