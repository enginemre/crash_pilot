# Privacy and intervention boundaries

Crashlytics data contains user PII. Follow these rules whenever you handle it.

## Two layers of redaction

Layer 1, in-context:

- The plugin's PostToolUse hook (`hooks/hooks.json`, matcher `mcp__.*crashlytics_.*`) runs `scripts/redact-hook.js`. It masks PII in Crashlytics tool output before you see it.
- It is global while the plugin is enabled, including for calls made through Firebase's own plugin.

Layer 2, persist-time:

- Before writing ANY report or file derived from Crashlytics data, pipe the content through `node "${CLAUDE_PLUGIN_ROOT}/scripts/redact.js"`. It reads stdin and writes redacted output to stdout.
- Write the redacted output, never the raw text.
- Exception: `.crashpilot/doctor-report.md` holds only aggregate counts and configuration evidence, no Crashlytics event or user data, so it is written without `redact.js`.

Full rule list: `${CLAUDE_PLUGIN_ROOT}/docs/reference/redaction-rules.md`. Do not duplicate it.

## What the hook cannot do

- The tool has already run. Local telemetry and transcripts may keep the original.
- Claude Code checks the hook's replacement against the tool's output shape. On a mismatch it logs a hook error and uses the ORIGINAL output.
- PostToolUse hooks from several plugins run in parallel and the last rewrite wins. Another plugin's hook could override the redaction.

If you ever see a raw email, phone number, token or user id in Crashlytics output:

- Do not repeat it, in chat or in files.
- Tell the user that redaction may not be active.

## Intervention boundaries

- No Crashlytics write tools (`crashlytics_create_note`, `crashlytics_delete_note`, `crashlytics_update_issue`).
- Never run `git commit`.
- No file writes outside the project root.
- Never build test fixtures from real production data. Use synthetic values.
- Never interpolate crash text (messages, logs, breadcrumbs, custom keys) into shell commands. Pass data via files or stdin.
