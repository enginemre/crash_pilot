# Triage prioritization

How `/crashpilot:triage` turns Crashlytics report data into P0–P3. The numbers are computed by `scripts/triage-score.js`; this file says what the inputs mean and why. Thresholds are v0.1.0 starting points: they are refined against real data, so report them as rules of thumb, never as measurements.

**Blast Radius and Confidence are always shown as two separate columns. Never multiply or add them into one score.**

## Blast Radius

| Input | Meaning | Source |
| --- | --- | --- |
| **U** users | Unique impacted users, not raw event counts. | `impactedUsersCount` |
| **R** regression | The issue is new or jumped in the latest release. True when any of: `SIGNAL_FRESH` or `SIGNAL_REGRESSED` in `signals`; `firstSeenVersion` equals the latest release; the latest version's users are at least 2× the previous version's. | issue `signals`, `firstSeenVersion`, per-version report |
| **T** acceleration | The last 6 hours carry at least 2× the average earlier 6-hour block, and at least 5 events or users. `null` when no hourly trend is available. | `TIME_GRANULARITY_HOUR` report |
| **F** critical flow | The issue title, blamed file or symbol, or a breadcrumb contains a flow name (case-insensitive). Defaults: `startup`, `auth`, `checkout`; `criticalFlows` in `.crashpilot.json` adds more. | issue, saved RCA if any |

### Denominator

- Show a percentage only when `totalUsersCount` is present in the same report interval. Otherwise show the absolute count and the words "denominator unavailable".
- Prefer `crashFreeUsersPercentage` when the report has it, and say so.
- Never use the deprecated `sessionsCount` for mobile apps.

## Priority

First match wins:

| Priority | When |
| --- | --- |
| **P0** | F matches (whatever the Confidence), or the issue is in the top decile by users and has R or T. |
| **P1** | Share of users at least 1% (only when the denominator exists), or in the top quarter by users, or R. |
| **P2** | In the top half by users. |
| **P3** | Long tail. |

A critical flow with Low Confidence is still P0: the Confidence column tells the reader how far to trust the frame, not whether to look.

## Confidence

One point each for:

1. a symbolicated in-app blamed frame (file and line present, no obfuscation markers; see `platform-rules.md`);
2. the blamed frame maps to a local file (`scripts/locate-frame.js` returned `found` or `ambiguous`);
3. the sampled events agree on the same blamed frame.

3 points = High, 2 = Medium, 0–1 = Low. List the reasons that earned the points. Triage samples at most 1 event per top issue and runs `locate-frame.js` only for P0–P1 rows, so Confidence there is usually Medium at best. Say "not sampled" instead of guessing the third point.

## Never

- Never present the table as exact. The ranking is a starting point for `/crashpilot:rca`.
- Never invent users, versions or trends a report did not return. A missing input is `null` or absent, and the row says so.
