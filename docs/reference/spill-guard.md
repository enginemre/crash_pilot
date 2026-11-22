---
type: rules
doc_kind: reference
title: Spill guard and spill reader
description: Matching rules of the PreToolUse spill guard, the sanctioned scripts/read-spill.js reader, its arguments, output and exit codes.
tags: [privacy, redaction, hooks, security, cli]
---

# Spill guard and spill reader

Claude Code refuses a tool result above its output cap and saves the raw result to a file under the session's `tool-results/` directory. The PostToolUse redaction hook cannot change that file, so it holds unredacted Crashlytics output. The guard keeps the model away from it; the reader is the redacted way in.

## Spill guard

`scripts/spill-guard.js` is the PreToolUse hook (`hooks/hooks.json`, matcher `Read|Grep|Glob|NotebookRead|Edit|Write|Bash`, timeout 10 s). The logic is `decideSpillAccess(hookInput)` in `scripts/lib/spill-guard.js`, which returns `{ deny, reason? }`.

A **spill path** is any text matching `tool-results/` followed, in the same token (no whitespace, `"` or `'`), by a name that contains `crashlytics_`. The match is case-sensitive. It covers every server prefix (`mcp-plugin_crashpilot_firebase-…`, `mcp-firebase-…`, `mcp-plugin_firebase_firebase-…`).

A call is denied when its `tool_name` is one of the seven tools above and:

- any string anywhere in `tool_input` (`file_path`, `path`, `pattern`, `glob`, `command`, nested values, …) contains a spill path; or
- for `Bash`, any string contains both `tool-results` and `crashlytics_` (this catches `cd tool-results && cat *crashlytics_*`).

Exception: a `Bash` `command` that is exactly one reader call is allowed:

```text
node "<plugin-root>/scripts/read-spill.js" '<file>' [--offset=N] [--limit=N]
```

The double-quoted script path may not contain `$`, a backtick, a backslash or a newline, and it must resolve (real path) to this plugin's own `scripts/read-spill.js`. Anything around the call (`;`, `&&`, `|`, `>`, a second command) makes it a normal command that the rules above judge.

Deny reason, shown to Claude: `CrashPilot: this file holds unredacted Crashlytics output. Do not open it. Read it only with: node "<plugin-root>/scripts/read-spill.js" '<file>' [--offset=N] [--limit=N]`, with `<plugin-root>` resolved from the guard's own location.

### Guard output and exit codes

| Situation | stdout | stderr | Exit code |
| --- | --- | --- | --- |
| Allowed call | empty | empty | 0 |
| Denied call | `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"<reason>"}}` | empty | 0 |
| stdin unreadable, not JSON, or without `tool_name` / `tool_input`, or the guard logic fails, and the raw stdin text contains both `tool-results` and `crashlytics_` | empty | the deny reason | 2 |
| The same failures without both markers | empty | empty | 0 |

The entry point has no main-module guard and catches every error, so it cannot become a silent no-op. It reads at most 16 MiB of stdin.

Not covered: a path form that does not contain the `tool-results/…crashlytics_` token (a glob built at run time, a symlink to the file elsewhere), tools outside the seven (an MCP file tool), and the raw file itself, which stays on disk like the transcript.

## Spill reader

`node scripts/read-spill.js '<file>' [--offset=N] [--limit=N]`

| Argument | Meaning |
| --- | --- |
| `<file>` | A regular file, not a symlink, whose parent directory is named `tool-results` and whose name matches `^mcp-[^/]*crashlytics_[^/]*\.(txt\|json)$`. |
| `--offset=N` | First line to print, 1-based. Default 1; at least 1. |
| `--limit=N` | Number of lines. Default 300; at least 1; a value above 1000 is clamped to 1000. |

The file is read up to 16 MiB. The whole text is redacted before any line is cut, so a value that straddles the window edge is still masked. The redaction is the hook's engine under the hook's 20 s budget: text is redacted by `redactText`; a text that parses as a JSON object or array is redacted structurally (`redactValue`), and a content array of `text` blocks (an MCP result) is printed as its joined text so lines page normally. Other JSON is printed as 2-space JSON.

Output: `<lineNo>\t<line>` for each line of the window, then one footer line `-- lines A-B of N --`. An offset past the end prints `-- no lines at offset <offset> of <N> --`. A file above 16 MiB adds the line `-- input truncated at 16 MiB --`.

| Condition | stdout | stderr | Exit code |
| --- | --- | --- | --- |
| Window printed | the window and footer | empty | 0 |
| Bad or missing argument | empty | `crashpilot-read-spill: usage: …` | 2 |
| Not a regular Crashlytics spill file under `tool-results/` (missing, symlink, directory, wrong directory or name) | empty | a fixed message, no path | 2 |
| File unreadable | empty | `crashpilot-read-spill: cannot read the file` | 2 |
| Redaction failed, ran out of time or out of memory | `[CrashPilot: Crashlytics output withheld — redaction failed. Re-run; if it persists, report a bug.]` | empty | 1 |
