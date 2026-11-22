#!/usr/bin/env node
// The only file the rca skill writes: the redacted report under <root>/.crashpilot/reports/.
import { lstatSync, mkdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { redactText } from './lib/redact-core.js';
import { readStdin } from './lib/hook-stdin.js';

const PREFIX = 'crashpilot-save-report:';
const MAX_ID_LENGTH = 100;
const GITIGNORE_CONTENT = '*\n';

export class SaveReportError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SaveReportError';
  }
}

// Messages never carry the root or the id: the CLI prints them and either may be untrusted.
function assertExistingRoot(root) {
  let isDirectory = false;
  try {
    isDirectory = typeof root === 'string' && root !== '' && statSync(root).isDirectory();
  } catch {
    isDirectory = false;
  }
  if (!isDirectory) throw new SaveReportError('root is not an existing directory');
}

/** Reduces an untrusted issue id to a safe file basename; leading dots go so it is never hidden or `..`. */
export function sanitizeIssueId(issueId) {
  const safe = String(issueId ?? '')
    .replace(/[^A-Za-z0-9._-]/g, '_')
    .replace(/^\.+/, '')
    .slice(0, MAX_ID_LENGTH);
  if (safe === '') throw new SaveReportError('issue id is empty after sanitizing');
  return safe;
}

function assertContent(markdown) {
  if (typeof markdown !== 'string' || markdown.trim() === '') throw new SaveReportError('report is empty');
}

/**
 * Creates `name` under a verified parent, or verifies an existing one, and returns its real path.
 * It must be a real directory directly below the parent: a symlink to the root itself or outside it would
 * redirect the report and the `.gitignore` write.
 */
function ensureChildDir(parentReal, name) {
  const dir = join(parentReal, name);
  if (lstatSync(dir, { throwIfNoEntry: false }) === undefined) mkdirSync(dir);
  let real;
  try {
    real = realpathSync(dir);
  } catch {
    real = null;
  }
  if (real !== dir) throw new SaveReportError(`${name} is not a plain directory inside the root`);
  return dir;
}

function writeGitignoreIfMissing(crashpilotDir) {
  const path = join(crashpilotDir, '.gitignore');
  try {
    // 'wx' fails on any existing entry, so a present file is never rewritten.
    writeFileSync(path, GITIGNORE_CONTENT, { flag: 'wx' });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
}

// Write-then-rename replaces a symlinked report instead of writing through it.
function writeReplacing(path, content) {
  const temp = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(temp, content, { flag: 'wx' });
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}

/** Redacts the markdown and saves it as <root>/.crashpilot/reports/<sanitized id>.md. */
export function saveReport(root, issueId, markdown) {
  assertExistingRoot(root);
  const name = sanitizeIssueId(issueId);
  assertContent(markdown);
  const { text, count } = redactText(markdown);
  const rootReal = realpathSync(root);
  const crashpilotDir = ensureChildDir(rootReal, '.crashpilot');
  const reportsDir = ensureChildDir(crashpilotDir, 'reports');
  writeGitignoreIfMissing(crashpilotDir);
  writeReplacing(join(reportsDir, `${name}.md`), text);
  // Reported under the root as the caller spelled it, not under its resolved real path.
  return { path: join(root, '.crashpilot', 'reports', `${name}.md`), redactions: count };
}

async function main(args) {
  const [root, issueId] = args;
  if (args.length !== 2) {
    process.stderr.write(`${PREFIX} usage: save-report.js <root> <issueId> < report.md\n`);
    return 1;
  }
  try {
    // Fails before stdin is read, so a bad root never waits on or buffers the report.
    assertExistingRoot(root);
    const result = saveReport(root, issueId, await readStdin());
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return 0;
  } catch (error) {
    process.stderr.write(`${PREFIX} ${error instanceof SaveReportError ? error.message : error.code ?? error.name}\n`);
    return 1;
  }
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
}

if (isMainModule()) {
  process.exitCode = await main(process.argv.slice(2));
}
