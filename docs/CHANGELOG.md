---
type: changelog
doc_kind: reference
title: Changelog
description: Notable changes to CrashPilot by version, in the Keep a Changelog format.
tags: [changelog, releases]
---

# Changelog

All notable changes to CrashPilot are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - Unreleased

### Added

- `/crashpilot:doctor`: checks the project, the Firebase MCP, sign-in and symbol upload, and saves the Firebase app per platform.
- `/crashpilot:triage`: ranks the top Crashlytics issues into P0–P3, with Blast Radius and Confidence in separate columns.
- `/crashpilot:rca` for Android and iOS: maps the crashing frame to local code, ranks candidate commits with read-only git and prints an evidence-cited RCA.
- `/crashpilot:fix` for Android crashes and iOS Swift traps: a regression test in the project's style, observed red before any patch and green after it, with `--dry-run`.
- PII redaction hook for Crashlytics tool output, and a spill guard for oversize results saved to disk.
- `--fixture` mode for rca, with bundled synthetic crashes.
- Evals for rca and for the fix dry run.
- An offline tutorial with generated Android and iOS demo apps.

### Known limits

- iOS: only Swift traps get a fix. Objective-C exceptions and other crash kinds get the RCA with manual repro notes.
- One `testing.testCommand` per project: a repository with both an Android and an iOS app cannot set one per platform yet.
- Triage samples at most one event per top issue, so its Confidence is usually Medium at best.
- Flutter, React Native and Kotlin Multiplatform are detected but not analysed.
