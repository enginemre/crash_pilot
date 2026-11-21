# Git forensics

How the `crash-investigator` agent finds the commits that most likely introduced a crash. Run it after the frame is mapped to a local file (`scripts/locate-frame.js`, status `found` or `ambiguous`). Output shapes: `docs/reference/release-boundary-output.md`, `docs/reference/locate-frame-output.md`.

## Rules

- Read-only git only: `log`, `blame`, `show`, `tag`, `rev-parse`, `rev-list`, `describe`, `ls-files`, `cat-file`, `diff`, `grep`. Never `checkout`, `stash`, `reset`, `commit` or any other write command.
- Never put crash text (messages, symbols, logs, custom keys) into a command. No crash text reaches a command. Only a path from a `locate-frame` candidate and a version name from an issue or event are used. Quote both (`"<file>"`). Put `--` before paths where git accepts it.
- Symbols are for scoring, not for searching. Compare commit messages with the symbols by reading; do not pass them to `--grep` or `-S`.
- A ranked commit is a candidate, not proof. Say "candidate".
- Cite a commit by the first 7 hex characters of its hash (`[commit:3e9f0a1]`, see `rca-template.md`).
- A git command that fails or times out: record the step and the reason, continue with the other steps, do not retry more than once. Never fabricate its output.

## Inputs

| Input | Source |
| --- | --- |
| `<repo>` | The project root. Never read outside it. |
| `<fromVersion>` | Issue `firstSeenVersion`, for example `4.11.0 (4110)`. |
| `<toVersion>` | The sampled event's `version.displayVersion`. The blamed line number belongs to this build. |
| `<file>` | `candidates[].path` of a `found` locate result. For `ambiguous`, every candidate (at most 3). |
| `<L>` | The blamed frame's `line`. |

No forensics for `weak-match`, `not-found`, `not-in-app` or an obfuscation stop: there is no mapped file. Say "no git forensics: frame not mapped" and stop.

`ambiguous`: run steps 2 to 4 for each candidate path and rank each path on its own. Tag every commit with its path. Ranking never chooses a path, and no git evidence may be used to pick one. Confidence is Medium at best. Say what would resolve it (which module ships the class).

## Steps

### 1. Boundary

```
node "${CLAUDE_PLUGIN_ROOT}/scripts/release-boundary.js" <repo> "<toVersion>"
```

- `<to>` = `boundary.commit`. Line numbers and blame use this revision, not the working tree, which may have drifted.
- `<from>` = `previous.commit`, taken from the same script run for `<fromVersion>`. Run it once more only when `<fromVersion>` and `<toVersion>` differ in their name part.
- `<range>` and `<cap>` depend on `boundary.source` and on `<from>`:

| Case | `<range>` | `<cap>` |
| --- | --- | --- |
| `tag`, `<from>` known | `<from>..<to>` (exact) | 50 |
| `version-literal`, `<from>` known | `<from>..HEAD` (approximate) | 30 |
| `tag`, `<from>` unknown | `<to>` (unbounded) | 20 |
| `version-literal`, `<from>` unknown | `HEAD` (unbounded) | 20 |

- Why `HEAD` for `version-literal`: the literal may be bumped at the start of a release cycle, so `<from>..<to>` would miss the commits that shipped. Label every result "approximate range (version-literal boundary)" in the candidate list and in the limits. Confidence cannot be High on range evidence alone: only a read diff that shows the fault can support High.
- Unbounded: say "range unbounded", Confidence is Medium at best, and the -2 rule does not apply. A bare `..<to>` means `HEAD..<to>`, so never write one. The literal form is `git log --no-merges --format='%h %cI %an %s' -n 20 <to> -- "<file>"` (`HEAD` instead of `<to>` for `version-literal`).
- `<file>` absent at `<to>` (`git cat-file -e "<to>:<file>"` fails): say "no history at <to>: file absent at the shipped build", skip steps 3 and 4, make no line claim, and Confidence is Low.
- `boundary` null: go to "Boundary unknown" below.
- Non-zero exit: the script prints one stderr line. Report it as "git forensics unavailable: <line>" and stop. Do not retry with other arguments.
- Copy relevant `notes` into the report.

### 2. Candidate commits

The file, then its module:

```
git log --no-merges --format='%h %cI %an %s' -n <cap> <range> -- "<file>"
git log --no-merges --format='%h %cI %an %s' -n <cap> <range> -- "<moduleDir>"
```

`<moduleDir>` is the nearest ancestor directory of `<file>` that has a `build.gradle` or `build.gradle.kts` at `<to>` (`git cat-file -e "<to>:<dir>/build.gradle.kts"`, then `.../build.gradle`). None found: skip the module log; no commit earns the module point.

### 3. History of the blamed lines

First count the lines of `<file>` at `<to>`. `git log -L` and `git blame -L` clamp silently when the start is within the file but `<L>` is past the end, so check before running them:

```
git grep -c '' <to> -- "<file>"
```

The output is `<to>:<file>:<N>`. `<L>` greater than `<N>`: the line is stale. Skip steps 3 and 4, make no line claim, say "line beyond end of file at <to>", and Confidence is Low. Never clamp `<L>`.

`<s>` = max(1, `<L>` − 10). `<e>` = min(`<L>` + 10, `<N>`).

```
git log -L <s>,<e>:"<file>" --no-merges -s --format='%h %cI %an %s' -n 10 <to>
```

No `<from>..` here, on purpose: commits older than the range are kept so they can be marked as outside it.

### 4. Blame

```
git blame -L <s>,<e> --date=short <to> -- "<file>"
```

The commit that owns line `<L>` is a candidate even when step 3 missed it. A leading `^` marks a root commit; drop it before taking 7 characters.

### 5. Rank

Candidates are the union of steps 2 to 4. Points add up. A commit that touches the blamed lines also touches the file and the module.

| Points | Rule |
| --- | --- |
| +3 | Touches the blamed lines (in step 3 output, or owns a line of `<s>`–`<e>` in step 4) |
| +2 | Touches the blamed file (in the file log of step 2) |
| +1 | Same module (in the module log of step 2) |
| +1 | Message names a symbol from the trace: a class, method or caller class of an in-app frame, whole word, lambda suffixes (`$1`) ignored |
| −2 | Outside the range: not in `git rev-list <range>`. Never applies to an unbounded range or in "Boundary unknown" |

- Ties go to the more recent commit (`%cI`).
- Show the top 3, each with its hash, date, subject, score and the rules that fired. With several candidate paths, rank and show the top 3 for each path separately; the ranking says nothing about which path is the crash site.
- Before calling the top commit the likely cause, read its change: `git show <hash> -- "<file>"`. Cite what the diff shows. No diff read: Confidence is Medium at best.
- No candidate in range: say "no commit in <range> touches <file>". That is evidence: the cause may be older code, data or a server change. Confidence is Medium at best.

## Boundary unknown

Applies when `boundary` is null, or the sampled event's version has no boundary.

- Run step 3 and step 4 only, with `<to>` = `HEAD` and `-n 10`. Skip step 2 and the -2 rule.
- Rank by the same rubric: every candidate scores +3, so symbol match and recency decide. These scores are not comparable to in-range scores: they carry no release evidence.
- Say "boundary unknown" and include the script's note. Say that the candidates are the history of those lines, not tied to this release, and that line numbers are those of `HEAD`, which may differ from the shipped build.
- Confidence is Medium at best. It is Low when the line is beyond the end of the file at `HEAD` (same line count check as step 3, with `HEAD`).
- Do not guess a commit range, and do not use a nearby tag.
