---
type: index
doc_kind: reference
title: Reference
description: Index of CrashPilot reference documentation.
tags: [index, reference]
---

# Reference

- [redaction-rules.md](redaction-rules.md) — Exact PII masking rules, exemptions, replacement token and hook input/output shape used by the redaction core.
- [discovery-output.md](discovery-output.md) — JSON schema of the output printed by `scripts/discovery.js`, with detection scope.
- [spill-guard.md](spill-guard.md) — Matching rules of the PreToolUse spill guard, and the arguments, output and exit codes of `scripts/read-spill.js`, the redacted reader for oversize Crashlytics results saved to disk.
- [locate-frame-output.md](locate-frame-output.md) — Arguments, JSON output, statuses and scoring of `scripts/locate-frame.js`, which maps a Crashlytics frame to local source files.
- [release-boundary-output.md](release-boundary-output.md) — Command, exit codes, JSON fields and tag/version-literal lookup rules of `scripts/release-boundary.js`.
- [fix-snapshot-output.md](fix-snapshot-output.md) — Commands, JSON output, refusals, exit codes and storage layout of `scripts/fix-snapshot.js`, which saves the exact bytes of the files a fix touches, marks what the fix wrote, and restores them without overwriting edits made outside CrashPilot.
- [test-verdict-output.md](test-verdict-output.md) — Arguments, JSON fields, statuses, exit codes and the result-file location rule of `scripts/test-verdict.js`, which decides red or green from Gradle's JUnit XML.
- [xcode-verdict-output.md](xcode-verdict-output.md) — Commands, JSON fields, statuses, the reproduces rule and exit codes of `scripts/xcode-verdict.js`, which hands out result-bundle paths and decides built or not and red or green from xcodebuild result bundles.
- [ios-destination-output.md](ios-destination-output.md) — Output, simulator pick order and exit codes of `scripts/ios-destination.js`, which picks the iPhone simulator for xcodebuild's `-destination`.
- [triage-score-output.md](triage-score-output.md) — Input fields, output rows, priority rules, exit codes and stderr lines of `scripts/triage-score.js`, the deterministic scorer behind `/crashpilot:triage`.
- [crashpilot-config.md](crashpilot-config.md) — Keys, types and validation behavior of the optional `.crashpilot.json` file.
