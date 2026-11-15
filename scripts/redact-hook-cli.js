#!/usr/bin/env node
// Hook entry point: no main-module guard, so it can never become a silent no-op.
// It must stay self-contained: when the hook module cannot be loaded, it still fails closed.
const FALLBACK = '[CrashPilot: Crashlytics output withheld — redaction hook could not start. Report a bug.]';

function writeFallback(error) {
  process.stderr.write(`crashpilot-redact-hook: cannot load the hook (${error?.name ?? typeof error}); output withheld\n`);
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: { hookEventName: 'PostToolUse', updatedToolOutput: FALLBACK },
    decision: 'block',
    reason: FALLBACK,
    continue: false,
    stopReason: 'CrashPilot withheld a Crashlytics tool result it could not redact. Do not use or repeat that result.',
  }));
}

try {
  const { main } = await import('./redact-hook.js');
  await main();
} catch (error) {
  writeFallback(error);
}
process.exitCode = 0;
