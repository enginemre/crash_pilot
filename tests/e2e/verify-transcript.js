#!/usr/bin/env node
import { readFileSync, existsSync } from 'node:fs';
import { checkRedaction, parseJsonl } from './transcript-checks.js';

const [transcriptPath, shapePath] = process.argv.slice(2);
if (!transcriptPath) {
  console.error('usage: verify-transcript.js <transcript.jsonl> [shape.jsonl]');
  process.exit(2);
}
const { ok, problems } = checkRedaction(parseJsonl(readFileSync(transcriptPath, 'utf8')));
if (ok) console.log('PASS redaction checks (tool_result, final text, no hook shape error)');
for (const problem of problems) console.log(`FAIL ${problem}`);
if (shapePath) {
  console.log(existsSync(shapePath) ? `shape log:\n${readFileSync(shapePath, 'utf8')}` : 'FAIL shape log missing');
}
process.exit(ok && (!shapePath || existsSync(shapePath)) ? 0 : 1);
