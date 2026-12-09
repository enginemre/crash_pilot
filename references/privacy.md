# Privacy and intervention boundaries

Crashlytics data contains user PII. Follow these rules whenever you handle it.

## Two layers of redaction

Layer 1, in-context:

- The plugin's PostToolUse hook (`hooks/hooks.json`, matcher `mcp__.*crashlytics_.*`) runs `scripts/redact-hook-cli.js`. It masks PII in Crashlytics tool output before you see it.
- It is global while the plugin is enabled, including for calls made through Firebase's own plugin.
- A PreToolUse spill guard (`scripts/spill-guard.js`) covers the one case this hook cannot: see "What the hook cannot do".

Layer 2, persist-time:

- Before writing ANY report or file derived from Crashlytics data, pipe the content through `node "${CLAUDE_PLUGIN_ROOT}/scripts/redact.js"`. It reads stdin and writes redacted output to stdout.
- Write the redacted output, never the raw text.
- Exception: `.crashpilot/doctor-report.md` holds only aggregate counts and configuration evidence, no Crashlytics event or user data, so it is written without `redact.js`.

Full rule list: `${CLAUDE_PLUGIN_ROOT}/docs/reference/redaction-rules.md`. Do not duplicate it.

## What the hook cannot do

- The tool has already run. Claude Code telemetry (OpenTelemetry tool spans, analytics events) captures the original output before the hook runs. In Claude Code 2.1.325 the local transcript record (`toolUseResult`) was also redacted; other versions may keep the original.
- The replacement must match the tool's output shape. The hook always replies in the input's shape. The Claude Code hooks reference says MCP output is not shape-checked; in Claude Code 2.1.325 a mismatching replacement was rejected and the ORIGINAL output used.
- On a redaction error the hook withholds the output in the same shape. When the shape is unknown (unreadable or non-JSON input, no `tool_response`, an unexpected shape), it withholds as a plain string, blocks and stops the turn. A Claude Code version that rejects that string passes the original output; the stop only keeps you from acting on it in that turn.
- Redaction runs under a 20 s time budget, and the whole hook, stdin read included, under a 25 s deadline, both below the 30 s hook timeout. When either runs out, the output is withheld, so slow redaction or a stalled read fails closed. Input above 16 MiB (less when `node`'s old generation is small) is not read further and is withheld as a short unknown-shape message. A read that ends with less than 3 s of the deadline left is withheld the same way without parsing. The redaction worker's heap is capped, so a worker that runs out of memory is withheld too.
- These pass the ORIGINAL output: the hook process being killed or running out of memory itself (the read cap shrinks with `node`'s old generation; this was not seen at any tested heap size or semi-space flag, but the memory ratio behind the cap is measured on one Node version, so another Node version or input shape could still cause it), a start-up so slow that it still reaches the 30 s timeout, the hook being cancelled, and `node` missing from the hook's environment. Claude Code treats these as non-blocking hook errors.
- Event resource names keep the Crashlytics session ID: `events/<sessionId>_<eventId>` in an event's `name` and an issue's `sampleEvent`. `crashlytics_batch_get_events` needs those names unchanged, so the hook leaves them. Never copy a resource name into a report; cite `[event:<eventId>]`.
- PostToolUse hooks from several plugins run in parallel and the last rewrite wins. Another plugin's hook could override the redaction.
- Oversize results are not redacted on disk. When Claude Code refuses a tool result as too large, it saves the RAW result to a file under the session's `tool-results/` directory and tells you so. A hook changes only what Claude sees, never that file, so reading it exposes unredacted PII.
  - Mitigation: a PreToolUse guard (`scripts/spill-guard.js`) denies Read, Grep, Glob, NotebookRead, Edit, Write and Bash calls that name such a file, and `scripts/read-spill.js` is the one sanctioned way to read it: it redacts the whole file, then prints a line window. rca also keeps `pageSize` at 3, which keeps a spill small; real events may still spill, and rca then reads the file only through `read-spill.js`.
  - Residual risk: the raw file stays on disk like the transcript. A path form the guard does not match, or a tool it does not guard (an MCP file tool, for example), could bypass it. The remaining gaps are searches with neither the directory name nor a `crashlytic` wildcard (a `Glob` of `**/mcp-*` from a parent directory, `grep -r ip ~/.claude/projects` with no include), variable or indirection tricks (`d=tool-res; cat /s/${d}ults/…`), and tools outside the guarded list.

If a Crashlytics result says CrashPilot withheld it, do not try to recover the original. Tell the user and re-run once.

If you ever see a raw email, phone number, token or user id in Crashlytics output:

- Do not repeat it, in chat or in files.
- Tell the user that redaction may not be active.

## Intervention boundaries

- No Crashlytics write tools (`crashlytics_create_note`, `crashlytics_delete_note`, `crashlytics_update_issue`) and no write-capable core tools; see `crashlytics-mcp.md`.
- A request that needs a forbidden tool (a Crashlytics write tool or a write-capable core tool): decline and say it is out of scope for v0.1.0.
- Never run `git commit`.
- No file writes outside the project root.
- Never build test fixtures from real production data. Use synthetic values.
- Never interpolate crash text (messages, logs, breadcrumbs, custom keys) into shell commands. Pass data via files or stdin.
