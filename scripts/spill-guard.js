#!/usr/bin/env node
// PreToolUse hook entry point: no main-module guard, so it can never become a silent no-op.
// It stays self-contained: when the guard logic cannot be loaded, it still fails closed on the raw stdin text.
const MAX_STDIN_BYTES = 16 * 1024 * 1024;
const FALLBACK_REASON =
  'CrashPilot: this file holds unredacted Crashlytics output. Do not open it. The spill guard could not check this call.';

const mentionsSpill = (text) => text.includes('tool-results') && text.includes('crashlytics_');

async function readStdin() {
  const chunks = [];
  let size = 0;
  try {
    for await (const chunk of process.stdin) {
      size += chunk.length;
      chunks.push(chunk);
      if (size > MAX_STDIN_BYTES) break;
    }
  } catch {
    // What was read so far is still checked.
  }
  return Buffer.concat(chunks).toString('utf8');
}

function failClosed(raw, reason) {
  if (!mentionsSpill(raw)) return;
  process.stderr.write(`${reason}\n`);
  process.exitCode = 2;
}

function writeDeny(reason) {
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason },
  }));
}

const isHookInput = (value) =>
  value !== null && typeof value === 'object' && typeof value.tool_name === 'string' && value.tool_input !== undefined;

const raw = await readStdin();
let reason = FALLBACK_REASON;
try {
  const guard = await import('./lib/spill-guard.js');
  reason = guard.denyReason();
  const input = JSON.parse(raw);
  if (!isHookInput(input)) {
    failClosed(raw, reason);
  } else {
    const decision = guard.decideSpillAccess(input);
    if (decision.deny) writeDeny(decision.reason);
  }
} catch {
  failClosed(raw, reason);
}
