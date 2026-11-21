# RCA template

The `rca` skill prints its result with this template. The screen version is compact; the full detail goes to the saved report. Git inputs come from `git-forensics.md`, frame choice and the obfuscation stop from `platform-rules.md`, field names from `crashlytics-mcp.md`.

## Rules

- Every claim carries a citation (formats below). A claim with no evidence is not written.
- Labels are in the user's conversation language. Citation tags, code, symbols and paths stay literal. This template is English.
- Header values are quoted issue fields, not claims, so they need no citation.
- Write redacted values as the model sees them (`[REDACTED]`). Never repeat a raw email, phone, token or user id; if one appears, say redaction may not be active (`privacy.md`).
- Never write a `file:line` for a frame that is unmapped, obfuscated or `weak-match`. For `ambiguous`, cite every candidate path and claim nothing about the code in them.
- No narration before the result. The screen version is at most about 40 lines.

## Citation formats

| Format | Points to |
| --- | --- |
| `[event:<id>]` | Crashlytics `eventId`: stack, logs, device, version, event time |
| `[file:<path>:<line>]` | Project-relative path and the chosen frame's line at the crashing build (`<to>`). A `found` path only when the agent's `blamed.inRange` is `true` (or, when the line count at `<to>` was not read, not `false`). An `ambiguous` path only when its own line count at `<to>` covers the line. Never for a file absent at `<to>`, and never from the working tree's `lineInRange` alone |
| `[commit:<hash7>]` | First 7 hex characters of a commit hash |
| `[crumb:<ISO time>]` | Breadcrumb with that exact timestamp, from the cited event |

Several citations may follow one sentence. A sentence about a sample of events cites each event it counts.

## Confidence

High, Medium or Low, always with reasons.

- High needs all of: mapped frame (`found`), a known boundary, and a read diff (`git show`) whose cited lines show the fault. `found` plus a known boundary with no diff read is Medium. With a `version-literal` boundary the range is approximate: only the diff can support High, never range membership.
- Medium: `ambiguous` mapping, boundary unknown or range unbounded, or no commit in range touches the file.
- Low: obfuscation stop, `not-found`, `weak-match`, or a stale line.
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
- Candidate commits: top 3 from the rubric, hash and why. Fewer when fewer exist. With several candidate paths, rank per path and group the lines by path. Say "boundary unknown", "range unbounded" or "approximate range (version-literal boundary)" here when it applies.
- Breadcrumbs: the last 8 or fewer steps, oldest first, with timestamps, from the sampled event.
- Next: one line. A blocker comes first (for example, which module ships an ambiguous class, or the symbol-upload fix). `/crashpilot:fix <issue>` only when that command exists in this plugin version.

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
| Frame | File:line | Owner | Chosen | Locate status | Mapped path |
| --- | --- | --- | --- | --- | --- |
(the blamed exception's frames; the chosen frame marked, with the reason)

## Candidate commits
| Commit | Date | Author | Subject | Score | Rules fired | Path |
| --- | --- | --- | --- | --- | --- | --- |
(all ranked candidates, not only the top 3)

## Git commands run
| Command | Result summary |
| --- | --- |
(each command as run, one line per command: counts, hashes, failures; boundary `source`, `ref` and `notes`)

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

Candidate commits (tag range 4.10.2..4.12.0, ranked per path; ranking does not choose a path)
app/: 1. [commit:3e9f0a1] touches lines 132-152, file, module, names applyCoupon (7), 2025-10-27, "Throw when coupon is expired in applyCoupon"
app/: 2. [commit:b84d2c6] touches file and module (3), 2025-10-24, "Move coupon validation to CouponService"
feature/cart/: 1. [commit:5c71e08] touches file and module (3), 2025-10-21, "Align cart screens with new theme"

Breadcrumbs
[crumb:2025-10-30T06:56:38.000Z] cart_opened { items: 3 }
[crumb:2025-10-30T06:56:40.500Z] coupon_entered { code: SPRING25, email: [REDACTED] }
[crumb:2025-10-30T06:56:43.100Z] coupon_apply_tapped { screen: checkout }

Confidence: Medium - trace is clear and repeats in 3 events, but the source mapping is ambiguous (two files) and commits are ranked by heuristic; no file content was read.
Next: tell me which module ships `CartViewModel` (app or feature/cart), then run `/crashpilot:fix 5f2c9a7d3e1b4c6a8f0e2d4b6a8c0e1f`.
```
