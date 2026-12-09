---
type: schema
doc_kind: reference
title: Triage score output schema
description: Input fields, output rows, priority rules, exit codes and stderr lines of scripts/triage-score.js, the deterministic scorer behind /crashpilot:triage.
tags: [triage, schema, json, prioritization]
---

# Triage score output schema

`scripts/triage-score.js` turns the issue data that `/crashpilot:triage` gathers from Crashlytics reports into P0–P3 rows. Blast Radius and Confidence are scored separately and never merged into one number. The rules behind the thresholds are in [`references/prioritization.md`](../../references/prioritization.md). Implemented in `scripts/triage-score.js` and `scripts/lib/triage-score.js`.

## Command

```
node scripts/triage-score.js <input.json>
node scripts/triage-score.js -          # JSON on stdin
```

Exactly one argument. Input larger than 8 MiB is refused.

## Input

| Field | Type | Meaning |
| --- | --- | --- |
| `latestVersion` | string, optional | The latest release version. Used for the first-seen and version-jump regression rules. |
| `criticalFlows` | string array, optional | Flow names added to the defaults `startup`, `auth`, `checkout`. Matched case-insensitively. |
| `issues` | array, required | One object per issue, fields below. |

Issue fields:

| Field | Type | Meaning |
| --- | --- | --- |
| `id` | string, required | Crashlytics issue id. |
| `impactedUsers` | number ≥ 0, required | Unique impacted users (`impactedUsersCount`). |
| `title` | string, optional | Issue title as the redacted tool result returned it. |
| `totalUsers` | number ≥ 0, optional | Denominator for the share. Omit it when the report did not return it. |
| `firstSeenVersion` | string, optional | Issue `firstSeenVersion`. |
| `signals` | string array, optional | Issue `signals`; `SIGNAL_FRESH` and `SIGNAL_REGRESSED` count as regression. |
| `hourly` | number array, optional | Hourly counts, oldest first. Fewer than 12 buckets means no trend. |
| `perVersionUsers` | object, optional | Version → users, for the version-jump rule. |
| `blamed` | object, optional | `file` and `symbol` of the blamed frame, matched against critical flows. |
| `breadcrumbs` | string array, optional | Breadcrumb names, matched against critical flows. |
| `confidence` | object, optional | Booleans `symbolicatedFrame`, `localFileFound`, `consistentEvents`. |

## Output

On success, stdout holds one JSON object `{ "rows": [...] }`. Rows are sorted by priority (`P0` first), then by `impactedUsers` (highest first), then by `id`.

| Field | Type | Meaning |
| --- | --- | --- |
| `id` | string | The issue id. |
| `title` | string or `null` | The input title. |
| `priority` | `P0`, `P1`, `P2` or `P3` | First match wins: `P0` for a critical flow, or top decile by users with a regression or acceleration; `P1` for a share of at least 1%, the top quarter by users, or a regression; `P2` for the top half by users; `P3` otherwise. |
| `blastRadius.impactedUsers` | number | The input count. |
| `blastRadius.usersShare` | number or `null` | `impactedUsers / totalUsers`; `null` without a denominator. |
| `blastRadius.denominator` | `available` or `unavailable` | Whether a share could be computed. |
| `blastRadius.regression` | boolean | A regression signal, `firstSeenVersion` equal to `latestVersion`, or at least 2× the previous version's users. |
| `blastRadius.acceleration` | boolean or `null` | The last 6 hours carry at least 2× the average earlier 6-hour block and at least 5 in total; `null` without a usable hourly trend. |
| `blastRadius.criticalFlow` | string or `null` | The first flow name found in the title, blamed file or symbol, or breadcrumbs. |
| `confidence.level` | `High`, `Medium` or `Low` | 3 points = `High`, 2 = `Medium`, 0–1 = `Low`. |
| `confidence.reasons` | string array | The points earned: `symbolicated in-app blamed frame`, `local file found`, `consistent across sampled events`. |

An empty `issues` array gives `{ "rows": [] }`.

## Exit codes

Every stderr line starts with `crashpilot-triage-score:`. No line echoes a path or input value.

| Code | When | stderr |
| --- | --- | --- |
| 0 | Rows printed. | — |
| 1 | The input is too large, unreadable or not JSON. | `input too large`, or `input is unreadable or not JSON` |
| 2 | Wrong number of arguments, or input that cannot be scored. | `usage: triage-score.js <input.json>   (or JSON on stdin with "-")`; `issues must be an array`; `issue <n>: id must be a string`; `issue <n>: impactedUsers must be a non-negative number`; or `could not score the input` |
