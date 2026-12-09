---
type: policy
doc_kind: reference
title: Security policy
description: Supported versions, how to report a vulnerability in CrashPilot privately, and which problems count as security issues.
tags: [security, vulnerability, disclosure, privacy]
---

# Security policy

## Supported versions

| Version | Supported |
| --- | --- |
| 0.1.x | Yes |
| Earlier commits | No |

## Reporting a vulnerability

Report privately through a GitHub security advisory: <https://github.com/enginemre/crash_pilot/security/advisories/new>.

Do not open a public issue for a vulnerability.

Never attach real crash data: no Crashlytics payloads, user ids, installation ids, emails, app ids or stack traces from your app. Reproduce the problem with a bundled fixture (`fixtures/`) or with synthetic values instead.

## Scope

These count as security issues:

| Problem | Example |
| --- | --- |
| Redaction miss | A PII value from a Crashlytics tool result reaches the model or a saved report unmasked. Rules: [redaction rules](reference/redaction-rules.md). |
| Spill-guard bypass | A tool reads an oversize Crashlytics result saved to disk without going through `scripts/read-spill.js`. Rules: [spill guard](reference/spill-guard.md). |
| Write outside fix's snapshot | `fix` writes a file other than the new test, the approved patch edits and `.crashpilot/snapshots/<issue>/`, or `--dry-run` writes anything. |
| Any git write | A CrashPilot skill or agent runs a git command that changes the repository: commit, checkout, stash, reset, add or similar. |

Bugs that expose no data and change no file are regular issues: use the bug report form.
