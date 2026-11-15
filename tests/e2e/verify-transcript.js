#!/usr/bin/env node
import { readFileSync, existsSync } from 'node:fs';
import { checkRedaction, localRecordLeaks, parseJsonl } from './transcript-checks.js';

const [transcriptPath, shapePath] = process.argv.slice(2);
if (!transcriptPath) {
  console.error('usage: verify-transcript.js <transcript.jsonl> [shape.jsonl]');
  process.exit(2);
}
const events = parseJsonl(readFileSync(transcriptPath, 'utf8'));
const { ok, problems } = checkRedaction(events);
if (ok) console.log('PASS redaction checks (tool_result, final text, no hook shape error)');
for (const problem of problems) console.log(`FAIL ${problem}`);
console.log(
  `info: local record (toolUseResult) ${localRecordLeaks(events) ? 'contains' : 'does not contain'} raw PII (local record only, not model-visible)`,
);
if (shapePath) {
  console.log(existsSync(shapePath) ? `shape log:\n${readFileSync(shapePath, 'utf8')}` : 'FAIL shape log missing');
} else {
  console.log('info: shape log not checked (no shape.jsonl path given), so PASS does not prove the hook ran');
}
process.exit(ok && (!shapePath || existsSync(shapePath)) ? 0 : 1);
