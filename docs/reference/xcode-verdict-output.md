---
type: schema
doc_kind: reference
title: Xcode verdict output schema
description: Commands, arguments, JSON fields, statuses, the reproduces rule and exit codes of scripts/xcode-verdict.js, which hands out result-bundle paths and decides built or not and red or green from xcodebuild result bundles.
tags: [fix, ios, xcode, xcresult, schema, json]
---

# Xcode verdict output schema

`scripts/xcode-verdict.js` has three commands. `/crashpilot:fix` on iOS takes "built" and "red or green" from this output only. An xcodebuild exit code or log line is never a verdict. Implemented in `scripts/xcode-verdict.js` and `scripts/lib/xcode-verdict.js`.

The script never runs xcodebuild and never writes under the root. It reads result bundles through `xcrun xcresulttool`, with a 120 s timeout per call. Exports go to a temporary `crashpilot-xcode-*` directory, which is removed after each read. It uses no network.

## Commands

```
xcode-verdict.js next-bundle <root> --issue=<id>
xcode-verdict.js build-result <root> --bundle=<relpath>
xcode-verdict.js verdict <root> --bundle=<relpath> --test-id=<Type/name()> [--expect=swift-trap|objc-exception:<Name>] [--crash-file=<basename> [--crash-line=<n>]] [--crash-symbol=<symbol>] [--allow-test-stack-exception]
```

### `next-bundle`

Prints one line: the next unused bundle path, relative to `<root>`.

- Form: `.crashpilot/xcresult/<safe-id>/run-<n>.xcresult`.
- `<safe-id>` is `<id>` with every character outside `A-Z a-z 0-9 . _ -` replaced by `_`, leading dots removed, and length capped. An id that is empty after this is a usage error.
- `<n>` is one more than the highest existing `run-<n>.xcresult` in that directory, and `1` when there is none.
- The command reads the directory only. xcodebuild creates the bundle when it runs with `-resultBundlePath`.

### `--bundle` rule (`build-result`, `verdict`)

The bundle path must be exactly `.crashpilot/xcresult/<id>/run-<n>.xcresult`:

- relative;
- already normalized;
- no `..` and no backslash;
- four parts.

A path that breaks the form is a usage error, and so is an existing bundle whose real path is outside `<root>`. A well-formed path with no bundle behind it gives `unreadable` (`build-result`) or `not-run` (`verdict`).

### `build-result`

Runs `xcresulttool get build-results --format json` on the bundle and prints:

| Field | Type | Meaning |
| --- | --- | --- |
| `status` | `"built"`, `"build-failed"` or `"unreadable"` | See below. |
| `errorCount` | integer | The bundle's `errorCount`, else the number of its errors. `0` when `unreadable`. |
| `firstError` | string or null | `<basename>:<line>: <message>` for the first error with a source location (the line is one-based; xcresulttool's `StartingLineNumber` is zero-based), or `<basename>: <message>` when that location has no line. The message is capped at 300 characters plus `...`. Without a located error: the first message other than `Testing cancelled because the build failed.`. `null` when built, unreadable or no message. Never a directory part. |

| Status | When |
| --- | --- |
| `built` | The build status is not `failed` and `errorCount` is `0`. |
| `build-failed` | The build status is `failed` or `errorCount` is above `0`. |
| `unreadable` | No bundle at the path, or the tool output is not a JSON object. |

### `verdict`

Judges the one test case whose identifier equals `--test-id` exactly.

| Argument | Rule |
| --- | --- |
| `--test-id` | `<Type>/<name>()`: identifier parts joined by `/`, ending in `()`. Required. |
| `--expect` | `swift-trap` or `objc-exception:<Name>`. Without it, the `expect…`, `location…`, `symbol…` and `reproduces` fields stay `null`. |
| `--crash-file` | A file basename (letters, digits, `_ + . -` and space; 1–200 characters). |
| `--crash-line` | A positive integer. Needs `--crash-file`. |
| `--crash-symbol` | 1–300 characters, with no `'` and no newline. |
| `--allow-test-stack-exception` | Lets an `objc-exception` match a failure raised on the test's own stack (see the reproduces rule below). |

## Verdict fields

`expectMatched`, `locationMatched`, `symbolMatched`, `testStackReason` and `reproduces` are set only when the status is `red` and `--expect` was given. On every other status, and on a `red` without `--expect`, they are `null`, and `lineChecked` is `true` (a default, not a check).

| Field | Type | Meaning |
| --- | --- | --- |
| `status` | string | See Statuses. |
| `testId` | string | The `--test-id` value. |
| `result` | string or null | The case's xcresult result (`Passed`, `Failed`, `Skipped`, …). `null` when the case was not found. |
| `crashed` | boolean | A failure message starts with `Crash:`. |
| `failureMessages` | string[] | The case's failure messages, each capped at 300 characters plus `...`. |
| `crash` | object or null | Read from the crash report (`.ips`) attached to the case. `null` when the case did not crash or no report was readable. |
| `crash.exceptionType` | string or null | For example `EXC_BREAKPOINT`. |
| `crash.signal` | string or null | For example `SIGTRAP`. |
| `crash.frame` | object or null | `{ file, line, symbol }`: the first frame with a source file and line that is not in the test bundle, with `file` as a basename. See the frame rule below. |
| `fatalMessage` | string or null | The text after `Fatal error: ` in the run's standard output and error, capped at 300 characters. That output is read only when the case crashed; otherwise `null`. |
| `expectMatched` | boolean or null | The crash kind matches `--expect`. |
| `locationMatched` | boolean or null | `null` without `--crash-file`. Otherwise, `crash.frame.file` equals it, and also `crash.frame.line` equals `--crash-line` when that is given. |
| `symbolMatched` | boolean or null | `null` without `--crash-symbol`. Otherwise, both symbols parse and share the innermost type and the method. An Objective-C symbol has no method, so for it only the type counts. |
| `lineChecked` | boolean | On a `red` with `--expect`: `true` only when `--crash-line` was given and the match is not on the test's own stack. Otherwise `true`. |
| `testStackReason` | string or null | For an `objc-exception` matched on the test's own stack: the failure message without its `(<Name>)` suffix, capped. |
| `reproduces` | boolean or null | The red rule. Fix reaches Gate 2 only when it is `true`. |

**Frame rule.** The frames are taken from `lastExceptionBacktrace` when the report has one, and from the faulting thread otherwise. A frame is skipped in three cases:

- it has no integer line;
- its source file starts with `@` or contains `<compiler-generated>`;
- its image is the test target, ends in `.xctest`, or ends in `Tests`.

## Statuses

| Status | When |
| --- | --- |
| `not-run` | The case is not in the bundle and the build results do not say failed, or the bundle is missing or unreadable. xcodebuild exits 0 on 0 tests, so a missing case never counts. |
| `build-failed` | The case is not in the bundle, and the bundle's build results have status `failed` or an `errorCount` above 0. |
| `green` | The case result is `Passed`. |
| `no-tests` | The case result is neither `Passed` nor `Failed`, for example `Skipped`. |
| `red` | The case result is `Failed`. |
| `crash-unreadable` | The case crashed, but no crash report was readable, or `--expect` is `objc-exception` and the run's output was not readable. Neither red nor green. |

## Reproduces rule

`reproduces` is `true` when the kind matches, and then one of these also holds:

- the match is on the test's own stack;
- `locationMatched` is `true` and `symbolMatched` is not `false`.

Otherwise it is `false`. The kind matches as follows:

- **`swift-trap`:** the case crashed and `crash.exceptionType` is `EXC_BREAKPOINT` or `EXC_BAD_INSTRUCTION`.
- **`objc-exception:<Name>`, crashed:** `crash.exceptionType` is `EXC_CRASH`, and the run's output names `uncaught exception '<Name>'`.
- **`objc-exception:<Name>`, not crashed:** only with `--allow-test-stack-exception`, and only when a failure message ends in `(<Name>)`, where the name ends in `Exception`. The line is then not checked: `locationMatched` and `symbolMatched` are `null` and `lineChecked` is `false`.

## Exit codes

| Condition | stdout | stderr | Exit code |
| --- | --- | --- | --- |
| `next-bundle` path printed, or any JSON result, including `red`, `not-run` and `unreadable` | the path or the JSON document | empty | 0 |
| A value that breaks a rule above, a `--bundle` that resolves outside the root, or an issue id that is empty after sanitizing | empty | one line `crashpilot-xcode-verdict: <reason>` | 2 |
| Unknown command, unknown or malformed option, missing root, extra argument, or a missing `--issue`, `--bundle` or `--test-id` | empty | `crashpilot-xcode-verdict: <reason>` followed by the three usage lines | 2 |
| Any other failure | empty | `crashpilot-xcode-verdict: unexpected error` | 1 |

For a value-rule error, `<reason>` is a fixed phrase, for example `--bundle must be .crashpilot/xcresult/<id>/run-<n>.xcresult` or `--crash-line needs --crash-file`. For an unknown or malformed option, `<reason>` is Node's `parseArgs` message, which quotes the option as given. No message carries tool output.
