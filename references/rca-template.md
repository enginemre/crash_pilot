# RCA template

The `rca` skill prints its result with this template. The screen version is compact; the full detail goes to the saved report. Git inputs come from `git-forensics.md`, frame choice and the obfuscation stop from `platform-rules.md`, field names from `crashlytics-mcp.md`.

## Rules

- Every claim carries a citation (formats below). A claim with no evidence is not written.
- Labels are in the user's conversation language. Citation tags, code, symbols and paths stay literal. This template is English.
- Report keys stay literal in the saved report and are never translated, even when the labels around them are, because `/crashpilot:fix` parses them:
  - the `Blamed exception (` prefix of the Frames line;
  - the `chosen` marker that opens the chosen frame's Chosen cell;
  - the Locate status codes: `found`, `ambiguous`, `weak-match`, `not-found`, `not-in-app`;
  - the Confidence level word: `High`, `Medium`, `Low`;
  - the boundary row prefixes `boundary <hash>` and `boundary unknown`, and their markers `(toVersion)`, `(fromVersion)` and `(toVersion, fromVersion)`.
- On iOS the `Blamed exception (` line has no exception object: it is ``Blamed exception (<eventId>): `SIGTRAP` `` when the issue `subtitle` is a signal, ``Blamed exception (<eventId>): `<ExceptionName>: <reason>` `` when the subtitle starts with an Objective-C exception name, and ``Blamed exception (<eventId>): `<subtitle>` `` with the subtitle verbatim when the crash kind is unknown (`platform-rules.md`, Crash kind). The Frames table lists the crashed thread's frames, the chosen one marked `chosen`.
- Header values are quoted issue fields, not claims, so they need no citation. `<issue title>` is the issue `title` verbatim, its leading `[<LIBRARY>]` part and letter case included, and `<subtitle>` is the issue `subtitle` verbatim; neither is translated. A screen's first line starts with `<issue title>`: no label, word or other text goes before it, in any language. The Issue section's `title` and `subtitle` are verbatim too, in the saved report as on the screen, because fix prints them.
- Name a redacted field without a trailing colon (the `ipAddress` field), never `key:` followed by prose: save-time redaction masks from the colon to the end of the line.
- The fence around a screen in this template is not part of the screen: print the screen as plain text, and fence only the code and diff blocks inside it. Never fence one screen line or the whole screen.
- Write redacted values as the model sees them (`[REDACTED]`). Never repeat a raw email, phone, token or user id; if one appears, say redaction may not be active (`privacy.md`).
- Never write a `file:line` for a frame that is unmapped, obfuscated or `weak-match`, or whose line count at the crashing build (`<to>`) was not read. For `ambiguous`, cite every candidate path that passes that check and claim nothing about the code in them.
- No narration before the result. The screen version is at most about 40 lines.

## Citation formats

| Format | Points to |
| --- | --- |
| `[event:<id>]` | Crashlytics `eventId`: stack, logs, device, version, event time |
| `[file:<path>:<line>]` | Project-relative path and the chosen frame's line at the crashing build (`<to>`). No line count read at `<to>`: no citation. A `found` path only when the agent's `blamed.inRange` is `true`. An `ambiguous` path only when its own line count at `<to>` covers the line. Never for a file absent at `<to>`, never with the gap `line may differ in the shipped build (version-literal boundary)`, and never from the working tree's `lineInRange` alone |
| `[commit:<hash7>]` | First 7 hex characters of a commit hash |
| `[crumb:<ISO time>]` | Breadcrumb with that exact timestamp, from the cited event |

Several citations may follow one sentence. A sentence about a sample of events cites each event it counts.

## Confidence

High, Medium or Low, always with reasons.

- High needs all of: mapped frame (`found`), a known boundary, and a read diff (`git show`) whose cited lines show the fault. `found` plus a known boundary with no diff read is Medium. With a `version-literal` boundary the range is approximate: only the diff can support High, never range membership.
- Medium at best: `ambiguous` mapping, a range gap (`approximate range (version-literal boundary)`, `range unbounded`, `boundary unknown`, `first-seen boundary unavailable`), no commit in range touches the file, or the gap `line may differ in the shipped build (version-literal boundary)`.
- Low: obfuscation stop, `weak-match`, `not-found`, `not-in-app`, a locate failure or a failed `toVersion` boundary run (`git forensics unavailable`); for `found`, a stale line (`line beyond end of file` at `<to>`) or a file absent at `<to>` (`no history at …`).
- The caps in `git-forensics.md` and `platform-rules.md` always win.

## Screen template

```
<issue title> - <subtitle>
<errorType> | <signals> | first <firstSeenVersion> | last <lastSeenVersion>

Root cause
<Sentence 1> [citation]. <Sentence 2> [citation]. <Sentence 3> [citation].

Evidence
| Claim | Evidence |
| --- | --- |
| <claim> | <citations> |

Candidate commits
1. [commit:<hash7>] <why: rules fired, date, subject>
2. [commit:<hash7>] <why>
3. [commit:<hash7>] <why>

Breadcrumbs
[crumb:<ISO time>] <title> { <params> }

Confidence: <High|Medium|Low> - <reasons>
Next: <one line>
```

- Root cause: 2 to 3 sentences, each ending in a citation.
- Evidence: one row per distinct claim, at most 6 rows. Include the frame choice (and why, when `blameFrame` was a library frame) and the source mapping status.
- Candidate commits: top 3 from the rubric, hash and why. Fewer when fewer exist. With several candidate paths, rank per path and group the lines by path. Label the range: "tag range `<previous>`..`<firstSeenVersion>`" ("tag range `<previous>`..`<toVersion>`" when the first-seen build is not an ancestor of the sampled build), or the range gap phrase that applies (`approximate range (version-literal boundary)`, `range unbounded`, `boundary unknown`, `first-seen boundary unavailable`; `first-seen boundary unavailable` comes with `range unbounded` or `boundary unknown`, which labels it). `git-forensics.md` step 1 defines the list and the cap.
- Breadcrumbs: the last 8 or fewer steps, oldest first, with timestamps, from the sampled event.
- Next: one line. A blocker comes first (for example, which module ships an ambiguous class, or the symbol-upload fix). Only when the locate status is `found`, no blocker is left, and Confidence is High or Medium, the line is: Save the report, then run `/crashpilot:fix <issueId>`. (Fix reads the saved report.) On iOS that line also needs the crash kind to be a Swift trap: the crash kind is a Swift trap (issue subtitle `SIGTRAP`, `EXC_BREAKPOINT`, `SIGILL` or `EXC_BAD_INSTRUCTION`; `platform-rules.md` "Crash kind"). With the same three conditions and another iOS crash kind, the line never mentions fix: it is: Save the report; iOS fix is not available for <kind> in this version. (`<kind>` is the subtitle as quoted in the report.) Otherwise the line never mentions fix: with no blocker left, it names the gap that would raise Confidence.

## Saved report template

Written only after consent, through `scripts/save-report.js`. It adds the detail the screen leaves out.

```
# RCA <issue id>: <issue title>

## Issue
<title, subtitle, errorType, signals, state, first/last seen versions and times, Console uri>

## Sampled events
| Event ID | Time | Version | Device | OS |
| --- | --- | --- | --- | --- |
(every event read; the sample event first)

## Root cause
<same as the screen, with citations>

## Evidence
| Claim | Evidence |
| --- | --- |

## Frames
Blamed exception (<event id>): `<type>: <message>`
| Frame | File:line | Owner | Chosen | Locate status | Mapped path |
| --- | --- | --- | --- | --- | --- |
(the blamed exception's frames; the chosen frame's Chosen cell is `chosen`, then the reason; its Locate status is the literal code)

The `Blamed exception` line is mandatory, one line right above the table, in exactly the form shown. `<type>` is fully qualified. `<message>` is as received, so redacted values stay `[REDACTED]`. A multi-line message collapses newlines to single spaces. When the message is empty (`throw MyException()`), write only `<type>`, with no `: `. For an ANR there is no blamed exception: omit the line. Otherwise both come from the sampled event's blamed exception. For a wrapped crash, that is the exception whose frames were chosen: the innermost `Caused by` with the in-app frame. The fix skill reads this line for its red check, because it reads only the saved report.

## Candidate commits
| Commit | Date | Author | Subject | Score | Rules fired | Path |
| --- | --- | --- | --- | --- | --- | --- |
(all ranked candidates, not only the top 3)

## Git commands run
| Command | Result summary |
| --- | --- |
(each command as run, one line per command: counts, hashes, failures; boundary `source`, `ref` and `notes`)
(a release-boundary.js row's result starts `boundary <hash>`, the full `boundary.commit`, or `boundary unknown` when `boundary` is null; then `(toVersion)`, `(fromVersion)`, or `(toVersion, fromVersion)` when one run serves both; then `source`, `ref` and `notes`. The prefix and the marker are literal, never translated: the fix skill parses them to read `<to>` from the row marked `(toVersion)` or `(toVersion, fromVersion)`)

## Breadcrumb timeline
(all breadcrumbs kept by Crashlytics, with timestamps, oldest first)

## Confidence
<High|Medium|Low> - <reasons>

## Limits
<what Crashlytics cut (omitted frames, 10 breadcrumbs), what is unknown, what was not checked, "approximate range (version-literal boundary)" when it applies>

## Next step
<one line>
```

## Example

Synthetic data (Task 4 fixtures, after redaction; hashes are synthetic). The frame maps to two files, so the mapping is reported as ambiguous and no path is chosen.

```
java.lang.IllegalStateException - Coupon expired before checkout completed
FATAL | SIGNAL_FRESH, SIGNAL_REGRESSED | first 4.11.0 (4110) | last 4.12.0 (4120)

Root cause
`CartViewModel.applyCoupon` throws `IllegalStateException: Coupon expired` and the exception is uncaught, so it ends the process via `Handler.handleCallback` [event:67a3b2c1000000011b2c3d4e5f607182].
The crash comes 47 ms after the user tapped apply on a coupon entered 2.6 s earlier [crumb:2025-10-30T06:56:40.500Z] [crumb:2025-10-30T06:56:43.100Z] [event:67a3b2c1000000011b2c3d4e5f607182].
The same frame and message occur with different coupon codes (SPRING25, WELCOME10) and on 4.11.0 and 4.12.0, so the fault is not tied to one code or build [event:9c10d2e3f4a5b6c7d8e9f0a1b2c3d4e5] [event:b7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2].

Evidence
| Claim | Evidence |
| --- | --- |
| Blamed frame is in-app, owner DEVELOPER, line 142 | [event:67a3b2c1000000011b2c3d4e5f607182] |
| Caller is a Compose lambda, `CartScreen.kt:88`, on the main-thread Handler | [event:67a3b2c1000000011b2c3d4e5f607182] |
| `CartViewModel` exists in two modules; line 142 is in range in both; none chosen | [file:app/src/main/java/com/example/crashpilot/checkout/CartViewModel.kt:142] [file:feature/cart/src/main/java/com/example/crashpilot/checkout/CartViewModel.kt:142] |
| 3 of 3 sampled events share frame and message | [event:9c10d2e3f4a5b6c7d8e9f0a1b2c3d4e5] [event:b7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2] |

Candidate commits (tag range 4.10.2..4.11.0, ranked per path; ranking does not choose a path)
app/: 1. [commit:3e9f0a1] touches lines 132-152, file, module, names applyCoupon (7), 2025-10-27, "Throw when coupon is expired in applyCoupon"
app/: 2. [commit:b84d2c6] touches file and module (3), 2025-10-24, "Move coupon validation to CouponService"
feature/cart/: 1. [commit:5c71e08] touches file and module (3), 2025-10-21, "Align cart screens with new theme"

Breadcrumbs
[crumb:2025-10-30T06:56:38.000Z] cart_opened { items: 3 }
[crumb:2025-10-30T06:56:40.500Z] coupon_entered { code: SPRING25, email: [REDACTED] }
[crumb:2025-10-30T06:56:43.100Z] coupon_apply_tapped { screen: checkout }

Confidence: Medium - trace is clear and repeats in 3 events, but the source mapping is ambiguous (two files) and commits are ranked by heuristic; no file content was read.
Next: tell me which module ships CartViewModel (app or feature/cart).
```

The saved report's Frames section for the same crash starts with the blamed exception line (the screen template is unchanged):

```
## Frames
Blamed exception (67a3b2c1000000011b2c3d4e5f607182): `java.lang.IllegalStateException: Coupon expired`
| Frame | File:line | Owner | Chosen | Locate status | Mapped path |
| --- | --- | --- | --- | --- | --- |
```
