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

Matching is linear in the input size. Every inspected string is split once into **tokens** at whitespace, `"`, `'`, a backtick, `;`, `|`, `&`, `<`, `>`, `(`, `)` and `=`. The matching is case-sensitive. A **spill path** is a token that contains `tool-results/` followed by a name that contains `crashlytics_`. It covers every server prefix (`mcp-plugin_crashpilot_firebase-…`, `mcp-firebase-…`, `mcp-plugin_firebase_firebase-…`).

A call is denied when its `tool_name` is one of the seven tools above and any of these holds:

1. A token is a spill path.
2. The inspected strings jointly contain both `tool-results` and `crashlytics_`, even in different fields (a `Grep` `path` of `/s/tool-results` with a `glob` of `*crashlytics_*`, or `grep -r x ~/.claude/projects --include='*crashlytics_*'` next to the word `tool-results`).
3. A token names the `tool-results` directory itself or a wildcard under it: it ends with `tool-results`, or the part after `tool-results/` is empty, only dots and slashes, or contains `*`, `?`, `[` or `{` (`grep -rE x /s/tool-results`, `cat /s/tool-results/mcp-*`, `cd /x/tool-results && cat *`).

Inspected strings: every string anywhere in `tool_input` (`file_path`, `path`, `pattern`, `glob`, `command`, nested values, …). For `Write` and `Edit` only `file_path` is inspected, so writing a note that mentions a spill path is allowed. A concrete file under `tool-results/` that is not a Crashlytics spill (`/s/tool-results/bash-123.txt`) is allowed.

Exception: a `Bash` `command` that is exactly one reader call is allowed:

```text
node "<plugin-root>/scripts/read-spill.js" '<spill-file>' [--offset=N] [--limit=N]
```

The two options may come in either order and each at most once. The double-quoted script path may not contain `$`, a backtick, a backslash or a newline, and it must resolve (real path) to this plugin's own `scripts/read-spill.js`. The literal prefix `node "${CLAUDE_PLUGIN_ROOT}/scripts/read-spill.js"` (which the shell expands) is allowed as well. Anything around the call (`;`, `&&`, `|`, `>`, a second command) makes it a normal command that the rules above judge.

Deny reason, shown to Claude: `CrashPilot: this file holds unredacted Crashlytics output. Do not open it. Read it only with: node "<plugin-root>/scripts/read-spill.js" '<file>' [--offset=N] [--limit=N]`, with `<plugin-root>` resolved from the guard's own location.

### Guard output and exit codes

| Situation | stdout | stderr | Exit code |
| --- | --- | --- | --- |
| Allowed call | empty | empty | 0 |
| Denied call | `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"<reason>"}}` | empty | 0 |
| stdin unreadable, not JSON, or without `tool_name` / `tool_input`, or the guard logic fails, and the raw stdin text contains both `tool-results` and `crashlytics_` | empty | the deny reason | 2 |
| The same failures without both markers | empty | empty | 0 |

The entry point has no main-module guard and catches every error, so it cannot become a silent no-op. It reads at most 16 MiB of stdin.

Not covered (residual risk): a recursive search from a parent directory whose command has no `tool-results` or `crashlytics_` token (`grep -r ip ~/.claude/projects`), a path built at run time, a symlink to the file elsewhere, tools outside the seven (an MCP file tool), and the raw file itself, which stays on disk like the transcript.

## Spill reader

`node scripts/read-spill.js '<file>' [--offset=N] [--limit=N]`

| Argument | Meaning |
| --- | --- |
| `<file>` | A regular file, not a symlink, whose parent directory is named `tool-results` and whose name matches `^mcp-[^/]*crashlytics_[^/]*\.(txt\|json)$`. |
| `--offset=N` | First line to print, 1-based. Default 1; at least 1. |
| `--limit=N` | Number of lines. Default 300; at least 1; a value above 1000 is clamped to 1000. |

The file is read up to 16 MiB. The whole text is redacted before any line is cut, so a value that straddles the window edge is still masked. The redaction is the hook's engine under the hook's 20 s budget: text is redacted by `redactText`; a text that parses as a JSON object or array is redacted structurally (`redactValue`), and a content array of `text` blocks (an MCP result) is printed as its joined text, whether or not anything was masked, so lines page normally. Other JSON is printed as 2-space JSON.

Output: `<lineNo>\t<line>` for each line of the window, then one footer line `-- lines A-B of N --`. A window never holds more than 60,000 characters: it stops before the row that would pass the cap (a first row above the cap is cut to it), and the footer then reads `-- lines A-B of N (window truncated at 60000 chars) --`, where `B` is the last line shown. Continue at `B + 1`. An offset past the end prints `-- no lines at offset <offset> of <N> --`. A file above 16 MiB adds the line `-- input truncated at 16 MiB --`.

| Condition | stdout | stderr | Exit code |
| --- | --- | --- | --- |
| Window printed | the window and footer | empty | 0 |
| Bad or missing argument | empty | `crashpilot-read-spill: usage: …` | 2 |
| Not a regular Crashlytics spill file under `tool-results/` (missing, symlink, directory, wrong directory or name) | empty | a fixed message, no path | 2 |
| File unreadable | empty | `crashpilot-read-spill: cannot read the file` | 2 |
| Redaction failed, ran out of time or out of memory | `[CrashPilot: Crashlytics output withheld — redaction failed. Re-run; if it persists, report a bug.]` | empty | 1 |
