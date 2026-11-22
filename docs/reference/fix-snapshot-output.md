---
type: schema
doc_kind: reference
title: Fix snapshot commands and output
description: Commands, JSON output, refusals, exit codes and storage layout of scripts/fix-snapshot.js, which saves and restores the exact bytes of the files a fix touches.
tags: [fix, snapshot, revert, schema, json]
---

# Fix snapshot commands and output

`scripts/fix-snapshot.js` saves the state of every file the fix is about to touch and puts it back on revert. It never uses git to restore, so uncommitted work is not lost. Implemented in `scripts/fix-snapshot.js` and `scripts/lib/fix-snapshot.js`. It uses no network and no shell.

## Commands

```
node scripts/fix-snapshot.js save '<root>' '<issueId>' [--fresh] '<relpath>'...
node scripts/fix-snapshot.js restore '<root>' '<issueId>'
node scripts/fix-snapshot.js status '<root>' '<issueId>'
```

Each prints one JSON line to stdout. `--fresh` is only read directly after `<issueId>`.

| Command | Does |
| --- | --- |
| `save` | Records existence, bytes, sha256 and file mode of each path. The first snapshot of a path wins: a later `save` of a saved path keeps the original and reports `new: false`. `--fresh` replaces the session with a new one. |
| `restore` | Writes the saved bytes and mode back, deletes files that did not exist at save, and removes the directories created since, when empty. Keeps the snapshot, so `restore` can be run again. |
| `status` | Reports which saved paths differ from the snapshot. Writes nothing. |

## Exit behavior

| Condition | stdout | stderr | Exit code |
| --- | --- | --- | --- |
| Done | JSON | empty | 0 |
| Refusal (see below) | empty | `crashpilot-fix-snapshot: <reason>` | 1 |
| `restore` could not restore or verify some files | JSON, with `failed` filled | `crashpilot-fix-snapshot: could not restore <N> file(s)` | 1 |
| Unknown command or wrong argument count | empty | `crashpilot-fix-snapshot: usage: ...` | 2 |

Reasons are fixed phrases. They never carry the root, the issue id or a path.

## `save` output

```json
{"session":"<uuid>","files":[{"path":"app/src/main/kotlin/Foo.kt","existed":true,"dirty":false,"sha256":"<hex>","new":true}]}
```

| Field | Type | Meaning |
| --- | --- | --- |
| `session` | string | Id of the snapshot session. A new one is made on the first `save` and after `--fresh`. |
| `files[].path` | string | The path, normalized, relative to the root, with `/` separators. |
| `files[].existed` | boolean | Whether the file existed at save. |
| `files[].dirty` | boolean or null | Whether `git status --porcelain=v1 -z -- <path>` printed anything (modified, staged or untracked). `null` outside a git repository or when git cannot run. Not recomputed for a path that was already saved. |
| `files[].sha256` | string or null | SHA-256 of the saved bytes. `null` when the file did not exist. |
| `files[].new` | boolean | `false` when the path was already in the session. |

git is called as `git -C <root> status --porcelain=v1 -z -- <path>`, with no shell, a 10 s timeout, `GIT_OPTIONAL_LOCKS=0` and `GIT_LITERAL_PATHSPECS=1`. It never writes.

## `restore` output

```json
{"restored":["a.kt"],"removed":["src/new/T.kt"],"removedDirs":["src/new"],"failed":[{"path":"b.kt","reason":"stored copy does not match its checksum"}]}
```

| Field | Meaning |
| --- | --- |
| `restored` | Paths whose saved bytes and mode are back in place and verified by sha256. A file that already equals the snapshot is not rewritten. |
| `removed` | Paths that did not exist at save and were deleted. |
| `removedDirs` | Directories removed because they were created after the snapshot and are empty. Deepest first. |
| `failed` | `{path, reason}` for each path not restored. |

`restore` overwrites unconditionally with the snapshot bytes, so each new fix run must start with `save --fresh`; otherwise a stale session from an earlier run would be restored. `save --fresh` captures the new snapshot first and swaps the manifest last, so a failed `--fresh` leaves the previous snapshot restorable.

A directory is removed only if it did not exist at save: the walk goes up from the file and stops at the first directory that was already there, or at the first one that is not empty. The stored copy is checked against its sha256 before it is written, and the file is checked again after. When the stored copy does not match, the file is left untouched.

A path is listed in `failed` when it is now a symlink, a directory or any other non-regular file (FIFO, socket, device), when its parent directory is gone, when the stored copy is missing or does not match, or when the write fails.

## `status` output

```json
{"files":[{"path":"a.kt","changed":true}]}
```

`changed` is `true` when the sha256 or mode differs from the snapshot, when a file saved as present is gone or is no longer a regular file, or when a file saved as absent exists now.

## Refusals

Nothing is written when `save` refuses, and `restore` and `status` create nothing.

| Reason | Cause |
| --- | --- |
| `path is empty`, `path is invalid` | Empty path, a NUL byte or a backslash. |
| `path is absolute` | Starts with `/`, or with a drive letter. |
| `path has a parent segment` | Contains a `..` segment. |
| `path is under .git or .crashpilot` | A `.git` segment at any depth, or `.crashpilot` as the first segment. Checked case-insensitively and again after resolving symlinked parents. |
| `path is a symlink` | The file itself is a symlink. |
| `path resolves outside the root` | A parent directory is a symlink that leaves the root. |
| `a parent of the path is not a directory` | A parent exists and is a file. |
| `path is a directory`, `path is not a regular file` | The path is a directory (or ends with `/`), a socket, a device or similar. |
| `file is larger than 8 MiB` | The file is over 8 MiB. This is a refusal, not a truncation. |
| `no paths given` | `save` called with an empty list. |
| `no snapshot for this issue` | `restore` or `status` without a manifest. |
| `snapshot manifest is corrupt` | The manifest is not valid JSON, has the wrong shape, lists an unsafe path, or names a blob outside `files/`. `save --fresh` replaces it. |
| `.crashpilot is not a plain directory inside the root` | `.crashpilot`, `snapshots`, the id directory or `files` is a symlink or not a directory. |

The issue id is reduced with `sanitizeIssueId`: characters other than `A-Za-z0-9._-` become `_`, leading dots are dropped, and the result is cut to 100 characters.

## Storage

```
<root>/.crashpilot/.gitignore              contains "*", created when missing
<root>/.crashpilot/snapshots/<safe-id>/manifest.json
<root>/.crashpilot/snapshots/<safe-id>/files/<n>     one blob per saved file
```

`manifest.json` holds `version` (`1`), `session`, and `files[]` with `path`, `existed`, `dirty`, `mode`, `sha256`, `blob` and `missingDir`. `missingDir` is the topmost directory of the path that did not exist at save, or `null`. Every directory on this path is created or checked like `.crashpilot` itself.
