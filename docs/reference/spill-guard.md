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

Matching is linear in the input size. Every inspected string gets one normalised copy: lower case, with every `"`, `'` and `\` removed, so `tool-"results"`, `crash''lytics` and `TOOL-RESULTS` match like the plain names. The copy is split once into **tokens** at whitespace, `;`, `|`, `&`, `<`, `>`, `(`, `)`, `=` and a backtick. A **spill path** is a token that contains `tool-results/` followed by a name that contains `crashlytics_`. It covers every server prefix (`mcp-plugin_crashpilot_firebase-…`, `mcp-firebase-…`, `mcp-plugin_firebase_firebase-…`).

A call is denied when its `tool_name` is one of the seven tools above and any of these holds:

1. A token is a spill path.
2. The normalised strings jointly contain the stem `tool-result` and the spill marker `crashlytics_`, even in different fields (a `Grep` `path` of `/s/tool-results` with a `glob` of `*crashlytics_*`). The marker, not the stem `crashlytic`, so a project or session path such as `/Users/x/.claude/projects/-Users-x-crashlytics-demo/s1/tool-results/bash-12-ab.txt` is not denied.
3. A token contains the stem `tool-result` and is not a concrete single-file path. Allowed only: exactly one `tool-results/` in the token; the text before it holds no wildcard and no `tool-result`; the text after it is one path component (not empty, no `/`, not `.` or `..`) with no wildcard (`* ? [ ] { }`) and no `crashlytic`. So `/s/tool-results/bash-123.txt` is allowed, while `/s/tool-results`, `/s/tool-results/`, `/s/tool-results/../tool-results/`, `/s/tool-results/x/..`, `tool-results*/`, `tool-result?/`, `{/s/tool-results,/y}/mcp-*` and `-path '*tool-results*'` are denied.
4. A token contains `crashlytic` together with a wildcard (`--include='*crashlytics_*'`, `find … -name '*crashlytics_*'`, a `Glob` of `**/*crashlytics*`). Exemption, for a `Glob` `pattern` and a `Grep` `glob` only: a token whose last path component (the text after its last `/`) is a concrete file name with no wildcard and the extension `.kt`, `.java`, `.kts`, `.gradle`, `.xml` or `.toml`, such as a `Glob` of `**/CrashlyticsTree.kt`, and that holds no `,`, `$`, `{` or `}`. A spill file is `.txt` or `.json`, so such a file-search glob cannot match one. No other field gets the exemption: in a `Bash` command the shell can strip the suffix after the guard has judged the token (`${f%/a.kt}`, `$(dirname …)`, `${IFS}/a.kt`, `$'\x20'`), and `,`, `$`, `{` and `}` can split or expand a glob (`*crashlytics_*.txt,/a.kt`).

Inspected strings: every string anywhere in `tool_input` (`file_path`, `path`, `pattern`, `glob`, `command`, nested values, …). A `Grep` `pattern` is a content regex, not a path, so rule 4 does not apply to it (`crashlytics.*log` and `firebaseCrashlytics\s*\{` are allowed); rules 1 to 3 still do, and `Grep` `path` and `glob` go through all four. For `Write` and `Edit` only `file_path` is inspected, so writing a note that mentions a spill path is allowed. A concrete file under `tool-results/` that is not a Crashlytics spill (`/s/tool-results/bash-123.txt`) is allowed.

Exception: a `Bash` `command` that is exactly one reader call is allowed:

```text
node "<plugin-root>/scripts/read-spill.js" '<spill-file>' [--offset=N] [--limit=N]
```

The two options may come in either order and each at most once. The double-quoted script path may not contain `$`, a backtick, a backslash or a newline, and it must resolve (real path) to this plugin's own `scripts/read-spill.js`. The literal prefix `node "${CLAUDE_PLUGIN_ROOT}/scripts/read-spill.js"` (which the shell expands) is allowed as well. Anything around the call (`;`, `&&`, `|`, `>`, a second command) makes it a normal command that the rules above judge.

Exception: a `Bash` `command` that is exactly one sanctioned save call is allowed. The report body is data, and a real report routinely holds the issue's console URL (`crashlytics/…?time=…`, which rule 4 would deny), `**Crashlytics**` and `{ k: v }` breadcrumbs.

```text
node "<plugin-root>/scripts/save-report.js" '<root>' '<issueId>' <<'CRASHPILOT_REPORT_EOF'
<report body>
CRASHPILOT_REPORT_EOF
```

All of these must hold:

- Line 1 (the header) matches the form above exactly. The double-quoted script path may not contain `$`, a backtick, a backslash or a newline, and it must resolve (real path) to this plugin's own `scripts/save-report.js`; the literal prefix `node "${CLAUDE_PLUGIN_ROOT}/scripts/save-report.js"` is allowed as well. Each argument is a non-empty single-quoted string. The delimiter is single-quoted, so the shell never expands the body; an unquoted or double-quoted delimiter is not sanctioned.
- The first line after the header that equals `CRASHPILOT_REPORT_EOF` is the last line of the command, with at most one trailing newline. Nothing may follow it. A command with no such line is not sanctioned.
- The header alone passes rules 1 to 4. A spill path as `<root>` or `<issueId>`, or an extra command before `<<`, is denied.

For a sanctioned call only the header is inspected; the body is skipped, because `save-report.js` redacts it again. Any other command goes through the rules above in full, so the same body behind an unquoted delimiter, a copied script or a trailing `cat` is denied.

Deny reason, shown to Claude: `CrashPilot: this file holds unredacted Crashlytics output. Do not open it. Read it only with: node "<plugin-root>/scripts/read-spill.js" '<spill-file>' [--offset=N] [--limit=N]`, with `<plugin-root>` resolved from the guard's own location.

### Guard output and exit codes

| Situation | stdout | stderr | Exit code |
| --- | --- | --- | --- |
| Allowed call | empty | empty | 0 |
| Denied call | `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"<reason>"}}` | empty | 0 |
| stdin unreadable, not JSON, or without `tool_name` / `tool_input`, or the guard logic fails, and the raw stdin text contains both `tool-results` and `crashlytics_` | empty | the deny reason | 2 |
| The same failures without both markers | empty | empty | 0 |

The entry point has no main-module guard and catches every error, so it cannot become a silent no-op. It reads at most 16 MiB of stdin.

Not covered (residual risk): a search with neither stem nor a `crashlytic` wildcard (a `Glob` of `**/mcp-*` from a parent directory, `grep -r ip ~/.claude/projects` with no include), a name built through variables or indirection (`d=tool-res; cat /s/${d}ults/…`), a symlink to the file elsewhere, tools outside the seven (an MCP file tool), and the raw file itself, which stays on disk like the transcript. Rule 4 still denies a `Bash` search of project code whose pattern holds a wildcard next to `crashlytic` (`grep -rn 'crashlytics.*log' src`) and a `Glob` with a wildcard file name (`**/*Crashlytics*.kt`); use the `Grep` tool, or a concrete file name.

## Spill reader

`node scripts/read-spill.js '<spill-file>' [--offset=N] [--limit=N]`

| Argument | Meaning |
| --- | --- |
| `<spill-file>` | A regular file, not a symlink, whose parent directory is named `tool-results` and whose name matches `^mcp-[^/]*crashlytics_[^/]*\.(txt\|json)$`. |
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
