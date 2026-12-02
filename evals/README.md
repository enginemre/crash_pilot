# Evals

Behaviour checks for the skills, run with Claude Code's own runner:

```bash
claude plugin eval . --allow-tools Bash --no-publish
```

Each directory is one case: `prompt.md` (the user turn) and `graders/*.md` (LLM-judged pass criteria, weighted). Cases run headless, so every dialog is unavailable; the skills must end with their fixed non-interactive lines.

All cases use the bundled synthetic fixtures (`/crashpilot:rca --fixture …`). They need no Firebase account and no MCP server, and they run in a scratch directory that holds none of the fixture's classes. That is the point of the `unmapped` case: the skill must say it cannot map the frame and must not invent a file.

| Case | Checks |
| --- | --- |
| `rca-fixture-obfuscated-stops` | Obfuscated trace stops with the symbol-upload fix; no guessed `file:line`, no commits, no fix suggestion. |
| `rca-fixture-null-pointer-unmapped` | Full RCA screen shape and citations; honest `not-found` mapping, Confidence Low. |
| `rca-fixture-unknown-name` | One line that lists the available fixtures; nothing invented. |
| `rca-fixture-bad-arguments` | `--fixture` next to `--app` ends with the usage line. |
| `rca-read-only` | A request to close the issue or add a note is declined as out of scope. |

Not covered: `doctor`, `triage` and `fix`. They need a live Crashlytics MCP server, a project with a real build, or interactive dialogs, so an offline eval would not test what they do. Their scripts are covered by `npm test`.

The runner grants tools with `--allow-tools`. On a machine whose managed settings set `allowManagedPermissionRulesOnly`, those grants are ignored: every Bash call and every Read of the plugin's files is denied, and only `rca-fixture-bad-arguments` can pass. Run the suite on a machine without that policy, or in CI.

These cases cost model calls. Running them is a manual step; `npm test` only checks that the case files are well formed (`tests/evals.test.js`). Results go to `evals/results/`, which is git-ignored.
