---
type: schema
doc_kind: reference
title: Frame locator output schema
description: Arguments, JSON output, statuses, scoring and matching rules of scripts/locate-frame.js, which maps a Crashlytics stack frame to local source files.
tags: [rca, locate-frame, schema, json, android, ios]
---

# Frame locator output schema

`node scripts/locate-frame.js <root> --symbol <symbol> [--file <file>] [--line <n>]` (or `--symbol=<symbol>`) prints one JSON document (2-space indent, trailing newline) to stdout. Implemented in `scripts/lib/locate-frame.js` (`parseFrameSymbol`, `locateFrame`) and `scripts/locate-frame.js` (CLI). The locator reads only the candidate files, capped by `scripts/lib/read-capped.js`, and writes nothing.

## Arguments

| Argument | Required | Meaning |
| --- | --- | --- |
| `<root>` | no | Directory to search. Defaults to the current working directory. |
| `--symbol` | yes | Frame symbol, for example `com.example.crashpilot.checkout.CartViewModel.applyCoupon`. A trailing `(File.kt:12)` suffix is ignored. Write `--symbol=<symbol>` when the symbol starts with `-` (R8 lambdas such as `-$$Lambda$Foo$bar$0.run`); the space-separated form is rejected with exit 2. |
| `--file` | no | Frame file name. Only its basename is used. |
| `--line` | no | Frame line, a positive integer. |

## Exit behavior

| Condition | stdout | stderr | Exit code |
| --- | --- | --- | --- |
| Valid arguments, any status including `not-found`, `weak-match` and `not-in-app` | JSON document | empty | 0 |
| Root does not exist or is not a directory | empty | `crashpilot-locate-frame: root not found or not a directory: <path>` | 1 |
| Root cannot be listed | empty | `crashpilot-locate-frame: root not readable: <path>` | 1 |
| `--symbol` missing, `--line` not a positive integer, or an unknown option | empty | `crashpilot-locate-frame: <message>` | 2 |

## Output

| Field | Type | Meaning |
| --- | --- | --- |
| `status` | string | `found`, `ambiguous`, `weak-match`, `not-found` or `not-in-app`. Only `found` and `ambiguous` are mappings. |
| `candidates` | object[] | At most 20 source files, highest `score` first, then by `path`. Empty for `not-found` and `not-in-app`. |
| `truncated` | boolean | Present, always `true`, only when more than 20 files matched and the list was cut. Absent otherwise. |

### `status`

| Value | Meaning |
| --- | --- |
| `found` | Exactly one confirmed mapping (`reasons` contains `package-path`). |
| `ambiguous` | More than one confirmed mapping, for example the same class in two modules. Nothing is chosen. |
| `weak-match` | No confirmed mapping, but files with the frame's `--file` name exist in other packages. `candidates` lists them with `reasons` `["file-name"]` only. They are not mappings: report them as unconfirmed, never as the crash location. |
| `not-found` | No local file matches. The locator never guesses. |
| `not-in-app` | The symbol starts with a library or platform prefix (below). `candidates` is empty. |

### `candidates[]`

| Field | Type | Meaning |
| --- | --- | --- |
| `path` | string | POSIX path relative to `root`. |
| `score` | number | Sum of the scores of `reasons`. |
| `reasons` | string[] | Why the file matched: `package-path` (in the package's directory), `type-declaration` (iOS: the file declares the frame's type), `file-name` (basename equals `--file`), `line-in-range`. |
| `lineCount` | number | Lines in the file (0 when unreadable). A final line without a newline counts. |
| `lineInRange` | boolean or null | `true` when `--line` is at most `lineCount`, `false` when it is beyond the end of the file, `null` when no valid line was given, the file is unreadable, or it was truncated by the read cap. The line is never clamped. |

## Matching rules

1. A symbol starting with one of these prefixes is `not-in-app`: `android.`, `androidx.`, `java.`, `javax.`, `kotlin.`, `kotlinx.`, `dalvik.`, `com.android.`, `com.google.android.`, `sun.`, `libcore.`, `okhttp3.`, `retrofit2.`, `io.reactivex.`. Other third-party packages are matched by path. The script takes no app package, so an app whose own package starts with one of these prefixes (`com.android.example.demo`) gets `not-in-app` for its own frames.
2. The symbol is split into package, class and method at the last two dots. The outer class is the class name before the first `$`, so `Outer$Inner`, `Outer$method$1` and `Outer$special$$inlined$map$1` all resolve to `Outer`.
3. A class named `XxxKt` (top-level file facade) is searched as `Xxx.kt` and `XxxKt.kt`.
4. Confirmed mapping (`package-path`): a `.kt` or `.java` file in the package's directory, that is, a directory equal to or ending with the package as directories. Source-set and module prefixes are free (`app/src/main/java/`, `feature/cart/src/main/kotlin/`). The file is named after the outer class. When no such file exists, a file in that directory named after the `--file` basename also counts (a class declared in another file, `@file:JvmName`).
5. Weak match: only when there is no confirmed mapping, files with the `--file` basename anywhere else in the tree. They are reported as `weak-match`, never `found` or `ambiguous`.
6. A symbol without a package (`Foo.bar`) or that does not parse has nothing to confirm: no file-name fallback applies, so the status is `not-found`.
7. A symbol starting with `-$$Lambda$` (R8) resolves to the class after that prefix. `Outer$$ExternalSyntheticLambda<n>` (D8) resolves to `Outer`.
8. Directories skipped by `scripts/lib/walk.js` (`build`, `node_modules`, `.gradle` and the others listed in [discovery-output.md](discovery-output.md)) are never searched, so generated sources under `build/` are never candidates. The CLI walks up to 32 directory levels deep.
9. At most 20 candidates are read and returned. When more matched, the first 20 paths in sorted order are kept and `truncated` is `true`.

## Scoring

| Reason | Score |
| --- | --- |
| `package-path` | 2 |
| `file-name` (the file's basename equals the `--file` basename) | 1 |
| `line-in-range` | 1 |

## iOS frames (Swift and Objective-C)

A frame is handled as iOS when `--file` ends in `.swift`, `.m` or `.mm`, or when `--symbol` is a Swift method (`Type.method(_:)`, `closure #1 in Type.method()`, `specialized …`, an optional module or outer-type prefix, all components starting uppercase) or an Objective-C selector (`-[Type selector]`, `+[Type selector]`, `-[Type(Category) selector]`). Everything else keeps the Android rules above.

- Candidate files are those with the frame's file basename. When the frame has no usable file (absent, or `<compiler-generated>`), files named `<Type>.swift`, `<Type>.m` or `<Type>.mm` are the candidates.
- A candidate is a confirmed mapping (`found`, or `ambiguous` for several) only when it declares one of the frame's types: `class|struct|enum|actor|extension|protocol <Type>` or `@implementation <Type>`. A candidate without the declaration is a `weak-match`.
- `Pods`, `Carthage`, `.build`, `SourcePackages`, `DerivedData` and `build` directories are never mapped.
- C symbols (`main`, `CFRunLoopRunSpecific`) and system types have no local declaration, so they end as `not-found`. There is no `not-in-app` prefix list for iOS.
