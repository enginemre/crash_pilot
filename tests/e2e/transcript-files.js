// Finds a session's subagent transcripts. Shared by the manual verifiers, so no verifier misses a subagent.
import { readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { parseJsonlReport } from './transcript-checks.js';

const SUBAGENT_MAX_DEPTH = 4;

// A missing folder means the session had no subagents. Any other failure could hide a transcript, so it is a failure.
function listDir(dir) {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    if (error?.code === 'ENOENT') return [];
    throw error;
  }
}

export function collectJsonl(dir, depth) {
  return listDir(dir).sort((a, b) => a.name.localeCompare(b.name)).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return depth < SUBAGENT_MAX_DEPTH ? collectJsonl(path, depth + 1) : [];
    return entry.name.endsWith('.jsonl') ? [path] : [];
  });
}

// Claude Code keeps a session's subagent transcripts in `<session-id>/subagents/`, next to `<session-id>.jsonl`.
const subagentDir = (transcriptPath) => join(transcriptPath.replace(/\.jsonl$/, ''), 'subagents');

// Returns the paths, or undefined when the folder could not be listed.
export function subagentPaths(transcriptPath) {
  try {
    return collectJsonl(subagentDir(transcriptPath), 1);
  } catch {
    return undefined;
  }
}

/**
 * The main transcript first, then every subagent transcript, each as `{ label, events, badLines }`. The main
 * one has no label. `readText(path)` supplies the file text, so each verifier keeps its own read-failure policy.
 */
export function loadTranscriptSources(transcriptPath, readText) {
  const load = (path, label) => ({ label, ...parseJsonlReport(readText(path)) });
  const main = load(transcriptPath, undefined);
  const paths = subagentPaths(transcriptPath);
  if (!paths) return { sources: [main], listFailed: true };
  const dir = subagentDir(transcriptPath);
  return { sources: [main, ...paths.map((path) => load(path, relative(dir, path)))], listFailed: false };
}
