#!/usr/bin/env node
// Gate for a real session: no PII may survive in any model-visible Crashlytics tool_result.
// Prints counts only, never the matched values, so the output is safe to paste.
import { readFileSync } from 'node:fs';
import { findCrashlyticsReadResults, findUnredactedPii, parseJsonl } from './transcript-checks.js';

const [transcriptPath] = process.argv.slice(2);
if (!transcriptPath) {
  console.error('usage: verify-real-transcript.js <transcript.jsonl>');
  process.exit(2);
}
const events = parseJsonl(readFileSync(transcriptPath, 'utf8'));
const checked = findCrashlyticsReadResults(events).length;
const leaks = findUnredactedPii(events);
if (checked === 0) console.log('FAIL no crashlytics results found, so nothing was verified');
for (const { tool, toolUseId, count } of leaks) console.log(`FAIL ${tool} ${toolUseId} ${count}`);
if (checked > 0 && leaks.length === 0) console.log(`PASS (${checked} crashlytics results checked)`);
process.exit(checked > 0 && leaks.length === 0 ? 0 : 1);
