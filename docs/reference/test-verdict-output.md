---
type: schema
doc_kind: reference
title: Test verdict output schema
description: Arguments, JSON fields, statuses, exit codes and the result-file location rule of scripts/test-verdict.js, which decides red or green for one test class from Gradle's JUnit XML.
tags: [fix, android, gradle, junit, schema, json]
---

# Test verdict output schema

`node scripts/test-verdict.js <root> <moduleDir> <testTask> <testClass> --after=<relpath> [--expect=<exception>]` prints one JSON document (2-space indent, trailing newline) to stdout. `/crashpilot:fix` takes red and green from this output only. A Gradle exit code, a log line or a compile error is never a verdict. Implemented in `scripts/test-verdict.js`, `scripts/lib/test-verdict.js` and the XML reader `scripts/lib/junit-xml.js`. The script only reads: it never runs Gradle, never writes and uses no network.

## Arguments

| Argument | Rule |
| --- | --- |
| `root` | Project root. Resolved to an absolute path. |
| `moduleDir` | Gradle module directory relative to `root`, such as `app` or `feature/cart`. Matches `^[A-Za-z0-9_.-]+(/[A-Za-z0-9_.-]+)*$`, at most 300 characters, and no `..` segment. `.` is the root module. |
| `testTask` | Gradle test task name matching `^test[A-Za-z0-9]*$`, such as `testDebugUnitTest`. The `:app:` project prefix is not part of it. |
| `testClass` | Fully qualified Java class name: dot-separated identifiers (`[A-Za-z_$][A-Za-z0-9_$]*`), at most 300 characters. |
| `--after=<relpath>` | Required. A marker file relative to `root`: not absolute, no `..` segment, no backslash, not a symlink that leaves `root`. Its mtime is the freshness bar. `/crashpilot:fix` passes the file it just wrote: the new test file for the red run, the last patched file for the green run. |
| `--expect=<exception>` | Optional, 1 to 200 characters. The exception the crash produced: a fully qualified type, a simple name, or text that appears in the failure message or body. |

## Result-file location

For `<root>/<moduleDir>/build/test-results/<testTask>/`, the script reads:

- `TEST-<testClass>.xml`;
- every `TEST-<testClass>$<Nested>.xml`, which Gradle writes for nested classes.

Other files in the directory, including `TEST-<testClass>Helper.xml`, are ignored. Files are listed with the class file first, then the nested files sorted by name; each path is relative to `root` with `/` separators.

A file counts only when its mtime is strictly newer than the `--after` marker's mtime. One older file makes the whole verdict `stale`. Each file is read through a 16 MiB cap; a larger file is an error (exit 1).

## Fields

| Field | Type | Meaning |
| --- | --- | --- |
| `status` | string | One of the statuses below. |
| `files` | string[] | Result files found, relative to `root`. Empty for `not-run`. |
| `tests` | number | Number of `<testcase>` elements in all files. |
| `failures` | number | Cases with `<failure>`. |
| `errors` | number | Cases with `<error>`. |
| `skipped` | number | Cases with `<skipped>`. |
| `cases` | object[] | One entry per case, in file order. |
| `cases[].name` | string | The `name` attribute, entities decoded. |
| `cases[].outcome` | string | `passed`, `failed`, `error` or `skipped`. |
| `cases[].type` | string or null | The `type` attribute of the `<failure>` or `<error>`, such as `java.lang.IllegalStateException`. `null` when passed, skipped or absent. |
| `cases[].message` | string or null | The `message` attribute, entities decoded and capped at 300 characters. `null` when absent. |
| `expectMatched` | boolean or null | `null` without `--expect`. Otherwise `true` when a failed or errored case matches (below), `false` when none does, including when no case failed. |

For `not-run` and `stale`, the counts are `0` and `cases` is `[]`: a stale file is not parsed, so an old broken XML is `stale` and not an error.

A case with several failing children counts once, by the first `<failure>` or `<error>` child. A `<skipped>` child never hides a failing one: a case with both is `failed` or `error`, whatever the order. Only `<testcase>` elements are read. `<system-out>` and `<system-err>` content, comments and CDATA sections are text, never elements.

## Statuses

Checked in this order:

| Status | When |
| --- | --- |
| `not-run` | No own or nested result file exists (neither `TEST-<testClass>.xml` nor `TEST-<testClass>$<Nested>.xml`). Gradle did not run the class: a compile error, "No tests found for given includes", a wrong `moduleDir` or `testTask`, or a timeout. |
| `stale` | At least one result file is not newer than the `--after` marker. An up-to-date task left an old XML. |
| `red` | At least one case is `failed` or `error`. |
| `green` | No failing case and at least one case is `passed`. |
| `no-tests` | No `<testcase>`, `tests="0"`, or every case is `skipped`. |

Only `red` with `expectMatched: true` reproduces the crash. A red with `expectMatched: false`, such as a MockK `io.mockk.MockKException` or a setup `NullPointerException`, failed for another reason.

## expectMatched rule

A failed or errored case matches `--expect` when any of these holds. All comparisons are case-sensitive.

- `type` equals `--expect`.
- The simple name of `type` equals `--expect`. The simple name is the text after the last `.` or `$`, so `IllegalStateException` matches `java.lang.IllegalStateException`.
- `message` contains `--expect`.
- The failure body contains `--expect`: for example, an `org.opentest4j.AssertionFailedError` whose body says "Unexpected exception thrown: java.lang.IllegalStateException". Only the first 64 KiB of the body is searched.

## XML entities

In attribute values and failure bodies the reader decodes `&lt;`, `&gt;`, `&amp;`, `&quot;`, `&apos;`, `&#NN;` and `&#xNN;` in one pass, so `&amp;lt;` becomes `&lt;`. A numeric reference that is not a valid Unicode scalar value, or has more than 8 digits, stays as written.

## Exit codes

| Condition | stdout | stderr | Exit code |
| --- | --- | --- | --- |
| Any status, including `red`, `stale` and `not-run` | JSON document | empty | 0 |
| A result file or the `--after` marker is unreadable, a result file is larger than 16 MiB, or the XML is not valid JUnit XML | empty | one line `crashpilot-test-verdict: <reason>` | 1 |
| Wrong argument count, unknown option, missing `--after`, or an argument that breaks a rule above | empty | one line `crashpilot-test-verdict: <reason>` | 2 |

`<reason>` is a fixed phrase and never contains the project path or file content. Examples: `--after file not found or unreadable`, `result file too large`, `result file is not valid JUnit XML: unclosed element`, `moduleDir must be a relative module path such as app or feature/cart`.

A result file is valid JUnit XML when its tags nest correctly, no tag, comment or CDATA section is left unterminated, and it contains a `<testsuite>` element.
