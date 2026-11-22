#!/usr/bin/env node
// The only file the rca skill writes: the redacted report under <root>/.crashpilot/reports/.
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { redactText } from './lib/redact-core.js';
import { readStdin } from './lib/hook-stdin.js';
import {
  CrashpilotError, assertExistingRoot, ensureChildDir, ensureCrashpilotDir, sanitizeIssueId, writeReplacing,
} from './lib/crashpilot-dir.js';

const PREFIX = 'crashpilot-save-report:';

export { sanitizeIssueId };
export const SaveReportError = CrashpilotError;

function assertContent(markdown) {
  if (typeof markdown !== 'string' || markdown.trim() === '') throw new SaveReportError('report is empty');
}

/** Redacts the markdown and saves it as <root>/.crashpilot/reports/<sanitized id>.md. */
export function saveReport(root, issueId, markdown) {
  assertExistingRoot(root);
  const name = sanitizeIssueId(issueId);
  assertContent(markdown);
  const { text, count } = redactText(markdown);
  const reportsDir = ensureChildDir(ensureCrashpilotDir(root), 'reports');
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
    process.stderr.write(`${PREFIX} ${error instanceof CrashpilotError ? error.message : error.code ?? error.name}\n`);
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
