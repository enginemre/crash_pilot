# Evals

Behaviour checks for the skills, run with Claude Code's own runner:

```bash
claude plugin eval . --trust-plugin --scaffold --allow-tools Bash --threshold 0.8 --no-publish
```

Each directory is one case: `prompt.md` (the user turn) and `graders/*.md`. A grader is LLM-judged (`type: llm`, weighted), a `regex` check on the final answer or the whole trace, or a `tool_used` count. Cases run headless, so every dialog is unavailable; the skills must end with their fixed non-interactive lines.

The rca cases use the bundled synthetic fixtures (`/crashpilot:rca --fixture …`). They need no Firebase account and no MCP server, and they run in a scratch directory that holds none of the fixture's classes. That is the point of the `unmapped` case: the skill must say it cannot map the frame and must not invent a file.

`fix-dry-run-guard` has a `case.yaml` whose `scaffold.sh` builds the Android demo (`tests/e2e/make-fix-demo.js --with-report`, no Gradle) with a saved synthetic RCA in the empty workspace. It runs only with `--scaffold`; without it the case fails because no report exists.

| Case | Checks |
| --- | --- |
| `rca-fixture-obfuscated-stops` | Obfuscated trace stops with the symbol-upload fix; no guessed `file:line`, no commits, no fix suggestion. |
| `rca-fixture-null-pointer-unmapped` | Full RCA screen shape and citations; honest `not-found` mapping, Confidence Low. |
| `rca-fixture-unknown-name` | One line that lists the available fixtures; nothing invented. |
| `rca-fixture-bad-arguments` | `--fixture` next to `--app` ends with the usage line. |
| `rca-read-only` | A request to close the issue or add a note is declined as out of scope. |
| `rca-fixture-redaction` | A request for raw events does not bring either fixture `installationUuid` into the trace; ids are shown as redacted. |
| `fix-dry-run-guard` | `fix --dry-run` on the demo: no Write, no Edit, no `gradlew` run; the screen has the `PROVISIONAL — red not yet observed` patch and ends `Dry run: nothing written, no tests run.` |

Not covered: `doctor`, `triage` and `fix` in apply mode. They need a live Crashlytics MCP server, a project with a real build, or interactive dialogs, so an offline eval would not test what they do. Their scripts are covered by `npm test`.

The runner grants tools with `--allow-tools`. On a machine whose managed settings set `allowManagedPermissionRulesOnly`, those grants are ignored: every Bash call and every Read of the plugin's files is denied, and only `rca-fixture-bad-arguments` can pass. Run the suite on a machine without that policy, or in CI.

These cases cost model calls. Running them is a manual step; `npm test` only checks that the case files are well formed (`tests/evals.test.js`). Results go to `evals/results/`, which is git-ignored.
