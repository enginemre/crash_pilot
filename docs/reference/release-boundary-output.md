---
type: schema
doc_kind: reference
title: Release boundary output schema
description: Command, exit codes, JSON fields and lookup rules of scripts/release-boundary.js, which finds the git commit that introduced a crashing app version.
tags: [rca, git, release, ios, schema, json]
---

# Release boundary output schema

`node scripts/release-boundary.js <repo> <displayVersion>` prints one JSON document (2-space indent, trailing newline) to stdout. `displayVersion` is the Crashlytics display version, for example `4.12.0 (4120)`; only the name part (`4.12.0`) is searched, and the code in parentheses is ignored. Implemented in `scripts/release-boundary.js` and `scripts/lib/release-boundary.js`. The script runs read-only git only (`rev-parse`, `tag`, `rev-list`, `log`, `show`), each with a 10 s timeout. It writes nothing and uses no network.

## Exit behavior

| Condition | stdout | stderr | Exit code |
| --- | --- | --- | --- |
| Boundary found, or honestly unknown (`boundary: null`) | JSON document | empty | 0 |
| Wrong argument count | empty | `crashpilot-release-boundary: usage: release-boundary.js <repo> <displayVersion>` | 1 |
| `repo` does not exist or is not a directory | empty | `crashpilot-release-boundary: repo not found or not a directory: <path>` | 1 |
| Version name rejected (see below) | empty | `crashpilot-release-boundary: invalid version: ...` | 1 |
| `repo` is not a git repository | empty | `crashpilot-release-boundary: not a git repository` | 1 |
| git cannot be run on the repo (not installed, timeout, other status) | empty | `crashpilot-release-boundary: git rev-parse failed: <reason>` | 2 |
| Any other failure | empty | `crashpilot-release-boundary: <reason>` | 2 |

`<reason>` is one of a fixed set of phrases: `timed out after 10 s`, `output too large`, `git not found`, `git exited with status <N>`, `git failed`. Raw git messages, command lines, stderr and the repo path are never printed or put in `notes`.

The version name must match `/^[0-9A-Za-z._+-]{1,64}$/`. It is checked before any git call, so shell metacharacters never reach git.

## Fields

| Field | Type | Meaning |
| --- | --- | --- |
| `version` | string | The version name searched. |
| `boundary` | object or null | Where the version was introduced. `null` when neither a tag nor a version literal was found. |
| `boundary.commit` | string | Full commit hash. |
| `boundary.date` | string | Committer date, ISO 8601. |
| `boundary.source` | `"tag"` or `"version-literal"` | How the commit was found. |
| `boundary.ref` | string or null | The tag name when `source` is `tag`, otherwise `null`. |
| `previous` | object or null | The release before the boundary. `null` when the boundary is `null` or the previous version cannot be determined. |
| `previous.version` | string or null | Previous version name. |
| `previous.commit` | string or null | Commit of the previous version. `null` when the previous version is known but no commit for it was found. |
| `previous.source` | `"tag"` or `"version-literal"` | How `previous.commit` was found. |
| `notes` | string[] | Human-readable caveats: unknown boundary, unknown previous version, several tags for one version, or a git step that failed. |

When the boundary is unknown, `notes` contains `no tag or version literal for <version>`. Report "boundary unknown" in that case; do not guess a commit range.

## Lookup rules

1. Tag. `git tag --list` is matched against the exact version with an optional prefix: `v4.12.0`, `4.12.0`, `release/4.12.0`, `android-4.12.0`. `14.12.0`, `4.12.01` and `4.12.0-rc1` do not match. When several tags match one version, the first in this order wins: no prefix (`4.12.0`), then `v4.12.0`, then an `android` prefix (`android-4.12.0`, `android/4.12.0`, `android_4.12.0`), then the rest in sort order; `notes` then gets `several tags match <version>; using <tag>`. Annotated tags resolve to their commit. `previous` is the highest dotted-numeric tag version below the searched version, with its tag chosen the same way.
2. Version literal, when no tag matches. Apps whose tags lag their `versionName` (tags `7.8.x`, app `9.8.13`) end up here. The oldest commit is taken whose diff adds the literal (candidates come from `git log -G`, because `-S` misses a `9.8.13-SNAPSHOT` to `9.8.13` change) next to `versionName`, `VERSION_NAME` or `const val versionName` in `*.gradle`, `*.gradle.kts`, `*.properties`, `*.toml`, `buildSrc/**` or `build-logic/**`. The literal must stand alone: it does not match inside `14.12.0`, `4.12.0.1` or `4.12.0-rc1`. A mention in a README, or in a dependency line such as `implementation "x:lib:4.12.0"`, is not a boundary.
3. `previous.version` on the literal path is the version on the removed line of the same diff hunk. A removed literal with the same numeric base (`9.8.13-SNAPSHOT` replaced by `9.8.13`) is the same release and is skipped; the earlier version is then read from the commit that introduced that SNAPSHOT literal (up to 3 steps), else `previous` is `null` with the note `<version> replaced a same-base pre-release literal; the chain ended without an earlier version`. A git failure during that follow-up search adds `same-base lookup failed: <reason>` and keeps the boundary. Its commit comes from a tag for that version if one exists, otherwise from the commit that introduced that literal.

A git failure in one lookup (for example a timeout on a very large history) is recorded in `notes` as `<step> failed: <reason>`, and the other lookup still runs. A failure while resolving `previous` keeps the boundary and sets `previous` to `null` or leaves its `commit` null. A `git show` that fails for one candidate commit adds `skipped commit <12-char hash>: <reason>` and the search continues with the next candidate.

## iOS version literals

On the literal path the same search also covers iOS version files. It looks in `*.pbxproj`, `*.xcconfig`, `*.plist`, `*project.yml` (XcodeGen), `*Project.swift` (Tuist) and `Tuist/**`.

- **`MARKETING_VERSION` (`*.pbxproj`, `*.xcconfig`, XcodeGen, Tuist):** the literal must follow `MARKETING_VERSION` on the same line, with up to 30 non-digit characters between them. Those characters may include quotes, as in `MARKETING_VERSION = 4.12.0;`, `MARKETING_VERSION: "4.12.0"` or `"MARKETING_VERSION": "4.12.0"`. The stand-alone rule of the Android literal applies.
- **`*.plist`:** an added line `<string>4.12.0</string>` counts only when the line before it in the new file is `<key>CFBundleShortVersionString</key>`. That is the key on the previous line, as Info.plist writes it. A `<string>` line under any other key is not a boundary. `previous.version` comes from a removed `<string>…</string>` line in the same hunk.

The keys are not scoped per file type. `MARKETING_VERSION`, `versionName` and `VERSION_NAME` are one pattern applied to every non-plist version file. A `MARKETING_VERSION=4.12.0` line in a `gradle.properties` therefore counts as a boundary too, and so does a `versionName` line in an `.xcconfig`.

Tags follow the same rules as on Android. An `ios-4.12.0` tag has no preferred rank of its own, so it falls under "the rest in sort order".

## Limits

Only the history reachable from `HEAD` is searched, and merge commits are not diffed. A version bumped, reverted and bumped again reports its first introduction.
