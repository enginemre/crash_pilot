# CrashPilot

CrashPilot is a Claude Code plugin that turns Firebase Crashlytics crashes into evidence-based root-cause analysis and regression tests for native Android and iOS apps.

## Status

Pre-release (slice 4 done: Android and iOS RCA; fix for Android crashes and iOS Swift traps).

## Commands

| Command | What it does |
| --- | --- |
| `/crashpilot:doctor [project-root]` | Checks the project, the Firebase MCP, sign-in and symbol upload, and lets you choose and save the Firebase app per platform. |
| `/crashpilot:triage [--app <appId>] [--top <n>]` | Ranks the app's top Crashlytics issues (default 10, at most 25) into P0–P3. Blast Radius (users, regression, 24-hour acceleration, critical flow) and Confidence are separate columns; a share of users is shown only when Crashlytics returns a denominator. Reads only. Rules: [prioritization](references/prioritization.md). |
| `/crashpilot:rca <issue-id or Console URL> [--app <appId>]` | Android and iOS root-cause analysis of one Crashlytics issue: reads up to 3 events, maps the crashing frame to local code, ranks candidate commits with read-only git, and prints a compact, evidence-cited RCA. Stops with the mapping-upload fix on obfuscated Android traces and the dSYM-upload fix on unsymbolicated iOS traces. Saves the full report to `.crashpilot/reports/<issue>.md` only when you choose Save. |
| `/crashpilot:fix <issue-id or Console URL> [--dry-run]` | Proposes a regression test in the project's style from the saved RCA (run `rca` and choose Save first; the mapping must be `found` with Confidence High or Medium). Gate 1 writes and runs the test; a patch is shown only after the test is observed red with the crash's exception (on iOS, the crash's Swift trap); Gate 2 applies it and requires green. Never commits. |

`rca` uses the app from `--app`, else `apps.android` or `apps.ios` in `.crashpilot.json`, else asks you. Its investigator agent runs read-only git commands; Claude Code may ask you to approve each call, unless your permission rules already allow it. On iOS, `fix` reproduces a Swift trap with an XCTest or Swift Testing test in the test target's synchronized folder, built and run with `xcodebuild` on an iPhone simulator; other iOS crash kinds get the RCA with manual repro notes. When the default `xcodebuild` command does not build your project, set the full base command in `testing.testCommand`, shaped as [the config reference](docs/reference/crashpilot-config.md#ios-testingtestcommand) shows.

`fix` calls no Crashlytics tool; it reads the saved report only. It writes only the new test file, the approved patch edits in the mapped module's `src/main` (on iOS, in up to 3 existing app source files, never a project, scheme or package file), and byte-exact snapshots under `.crashpilot/snapshots/<issue>/` that Revert uses (never git). Revert puts back only what fix wrote: a file you change during the run is kept as it is. `--dry-run` writes nothing and runs no test. `fix` pre-approves only its own scripts, so on top of its two gates Claude Code asks you to approve each test write, patch edit and Gradle run or xcodebuild step; a denied prompt stops that step, and fix never retries it another way.

## Known limits

- iOS: only Swift traps get a fix. Objective-C exceptions and other crash kinds get the RCA with manual repro notes.
- One `testing.testCommand` per project: a repository with both an Android and an iOS app cannot set one per platform yet.
- Triage samples at most one event per top issue, so its Confidence is usually Medium at best.
- Flutter, React Native and Kotlin Multiplatform are detected but not analysed.

## Install

```sh
claude plugin marketplace add enginemre/crash_pilot
claude plugin install crashpilot@crashpilot
```

## Try it locally

```sh
claude --plugin-dir <path-to-this-repo>
```

No Firebase account yet? [Try CrashPilot offline](docs/tutorials/try-crashpilot-offline.md) on a generated demo app with a bundled synthetic crash.

## Privacy

- CrashPilot installs a PostToolUse hook that masks PII in Crashlytics MCP tool output. It is global while the plugin is enabled, so it also masks the output of Firebase's own plugin and any other Firebase MCP server's Crashlytics tools.
- The hook runs after the tool has already run. It changes only what Claude sees; Claude Code telemetry captures the original output first.
- When Claude Code saves an oversize Crashlytics result to a file instead of showing it, that file is raw: a PreToolUse guard denies Read, Grep, Bash and the other file tools on it, and `scripts/read-spill.js` is the redacted way to read it.

Details and limits: [references/privacy.md](references/privacy.md).

## Documentation

- [Documentation index](docs/index.md)
- [Product requirements](docs/PRD.md)
- [Contributing](docs/CONTRIBUTING.md)
- [Security policy](docs/SECURITY.md)
- [Changelog](docs/CHANGELOG.md)

## License

MIT
