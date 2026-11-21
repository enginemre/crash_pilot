# Git forensics

How the `crash-investigator` agent finds the commits that most likely introduced a crash. Run it after the frame is mapped to a local file (`scripts/locate-frame.js`, status `found` or `ambiguous`). Output shapes: `docs/reference/release-boundary-output.md`, `docs/reference/locate-frame-output.md`.

## Rules

- Read-only git only: `log`, `blame`, `show`, `tag`, `rev-parse`, `rev-list`, `describe`, `ls-files`, `cat-file`, `diff`, `grep`. Never `checkout`, `stash`, `reset`, `commit` or any other write command.
- Never put crash text (messages, symbols, logs, custom keys) into a command. Only two values reach a command: a path from a `locate-frame` candidate, and a version name from an issue or event. Quote both. Put `--` before paths where git accepts it.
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

`ambiguous`: run steps 2 to 4 for each candidate path and tag every commit with its path. Never pick a path from git evidence. Confidence is Medium at best. Say what would resolve it (which module ships the class).

## Steps

### 1. Boundary

```
node "${CLAUDE_PLUGIN_ROOT}/scripts/release-boundary.js" <repo> "<toVersion>"
```

- `<to>` = `boundary.commit`. Line numbers and blame use this revision, not the working tree, which may have drifted. If `<file>` does not exist at `<to>` (`git cat-file -e <to>:<file>` fails), say so, skip steps 3 and 4, and use `git log --follow` in step 2.
- `<from>` = `previous.commit`, taken from the same script run for `<fromVersion>`. Run it once more only when `<fromVersion>` and `<toVersion>` differ in their name part. The range is `<from>..<to>`.
- `previous` null or `previous.commit` null: the range has no lower bound. Cap each log at `-n 20`, say "range unbounded", Confidence is Medium at best, and the -2 rule does not apply.
- `boundary` null: go to "Boundary unknown" below.
- Non-zero exit: the script prints one stderr line. Report it as "git forensics unavailable: <line>" and stop. Do not retry with other arguments.
- Copy relevant `notes` into the report.

### 2. Candidate commits

The file, then its module:

```
git log --no-merges --format='%h %cI %an %s' -n 50 <from>..<to> -- <file>
git log --no-merges --format='%h %cI %an %s' -n 50 <from>..<to> -- <moduleDir>
```

`<moduleDir>` is the nearest ancestor directory of `<file>` that has a `build.gradle` or `build.gradle.kts` at `<to>` (`git cat-file -e <to>:<dir>/build.gradle.kts`, then `.../build.gradle`). None found: skip the module log; no commit earns the module point.

### 3. History of the blamed lines

`<s>` = max(1, `<L>` − 10). `<e>` = `<L>` + 10, cut to the file length at `<to>`. If git reports the file has fewer lines than `<L>`, the line is stale: do not clamp `<L>`; report it as "line beyond end of file at <to>" and skip steps 3 and 4.

```
git log -L <s>,<e>:<file> --no-merges -s --format='%h %cI %an %s' -n 10 <to>
```

No `<from>..` here, on purpose: commits older than `<from>` are kept so they can be marked as outside the range.

### 4. Blame

```
git blame -L <s>,<e> --date=short <to> -- <file>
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
| −2 | Outside the range: not in `git rev-list <from>..<to>` |

- Ties go to the more recent commit (`%cI`).
- Show the top 3, each with its hash, date, subject, score and the rules that fired. Name the path when there is more than one candidate path.
- Before calling the top commit the likely cause, read its change: `git show <hash> -- <file>`. Cite what the diff shows.
- No candidate in range: say "no commit in <from>..<to> touches <file>". That is evidence: the cause may be older code, data or a server change. Confidence is Medium at best.

## Boundary unknown

Applies when `boundary` is null, or the sampled event's version has no boundary.

- Run step 3 and step 4 only, with `<to>` = `HEAD` and `-n 10`. Skip step 2 and the -2 rule.
- Rank by the same rubric: every candidate scores +3, so symbol match and recency decide.
- Say "boundary unknown" and include the script's note. Say that the candidates are the history of those lines, not tied to this release, and that line numbers are those of `HEAD`, which may differ from the shipped build.
- Confidence is Medium at best. It is Low when the line is beyond the end of the file at `HEAD`.
- Do not guess a commit range, and do not use a nearby tag.
