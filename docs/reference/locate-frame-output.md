---
type: schema
doc_kind: reference
title: Frame locator output schema
description: Arguments, JSON output, statuses, scoring and matching rules of scripts/locate-frame.js, which maps a Crashlytics stack frame to local source files.
tags: [rca, locate-frame, schema, json, android]
---

# Frame locator output schema

`node scripts/locate-frame.js <root> --symbol <symbol> [--file <file>] [--line <n>]` prints one JSON document (2-space indent, trailing newline) to stdout. Implemented in `scripts/lib/locate-frame.js` (`parseFrameSymbol`, `locateFrame`) and `scripts/locate-frame.js` (CLI). The locator reads only the candidate files, capped by `scripts/lib/read-capped.js`, and writes nothing.

## Arguments

| Argument | Required | Meaning |
| --- | --- | --- |
| `<root>` | no | Directory to search. Defaults to the current working directory. |
| `--symbol` | yes | Frame symbol, for example `com.example.crashpilot.checkout.CartViewModel.applyCoupon`. A trailing `(File.kt:12)` suffix is ignored. |
| `--file` | no | Frame file name. Only its basename is used. |
| `--line` | no | Frame line, a positive integer. |

## Exit behavior

| Condition | stdout | stderr | Exit code |
| --- | --- | --- | --- |
| Valid arguments, any status including `not-found` and `not-in-app` | JSON document | empty | 0 |
| Root does not exist or is not a directory | empty | `crashpilot-locate-frame: root not found or not a directory: <path>` | 1 |
| Root cannot be listed | empty | `crashpilot-locate-frame: root not readable: <path>` | 1 |
| `--symbol` missing, `--line` not a positive integer, or an unknown option | empty | `crashpilot-locate-frame: <message>` | 2 |

## Output

| Field | Type | Meaning |
| --- | --- | --- |
| `status` | string | `found`, `ambiguous`, `not-found` or `not-in-app`. |
| `candidates` | object[] | Matching source files, highest `score` first, then by `path`. Empty for `not-found` and `not-in-app`. |

### `status`

| Value | Meaning |
| --- | --- |
| `found` | Exactly one candidate. Check its `reasons`: `file-name` alone means the package did not match. |
| `ambiguous` | More than one candidate, for example the same class in two modules. Nothing is chosen. |
| `not-found` | No local file matches. The locator never guesses. |
| `not-in-app` | The symbol starts with a library or platform prefix (below). `candidates` is empty. |

### `candidates[]`

| Field | Type | Meaning |
| --- | --- | --- |
| `path` | string | POSIX path relative to `root`. |
| `score` | number | Sum of the scores of `reasons`. |
| `reasons` | string[] | Why the file matched: `package-path`, `file-name`, `line-in-range`. |
| `lineCount` | number | Lines in the file (0 when unreadable). A final line without a newline counts. |
| `lineInRange` | boolean or null | `true` when `--line` is at most `lineCount`, `false` when it is beyond the end of the file, `null` when no valid line was given, the file is unreadable, or it was truncated by the read cap. The line is never clamped. |

## Matching rules

1. A symbol starting with one of these prefixes is `not-in-app`: `android.`, `androidx.`, `java.`, `javax.`, `kotlin.`, `kotlinx.`, `dalvik.`, `com.android.`, `com.google.android.`, `sun.`, `libcore.`, `okhttp3.`, `retrofit2.`, `io.reactivex.`. Other third-party packages are matched by path.
2. The symbol is split into package, class and method at the last two dots. The outer class is the class name before the first `$`, so `Outer$Inner`, `Outer$method$1` and `Outer$special$$inlined$map$1` all resolve to `Outer`.
3. A class named `XxxKt` (top-level file facade) is searched as `Xxx.kt` and `XxxKt.kt`.
4. Package-path match: a `.kt` or `.java` file named after the outer class whose directory is, or ends with, the package as directories. Source-set and module prefixes are free (`app/src/main/java/`, `feature/cart/src/main/kotlin/`).
5. Only when no package-path match exists, the `--file` basename is matched anywhere in the tree, with reason `file-name` only.
6. Directories skipped by `scripts/lib/walk.js` (`build`, `node_modules`, `.gradle` and the others listed in [discovery-output.md](discovery-output.md)) are never searched, so generated sources under `build/` are never candidates.

## Scoring

| Reason | Score |
| --- | --- |
| `package-path` | 2 |
| `file-name` (the file's basename equals the `--file` basename) | 1 |
| `line-in-range` | 1 |
