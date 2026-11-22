# CrashPilot

CrashPilot is a Claude Code plugin that turns Firebase Crashlytics crashes into evidence-based root-cause analysis and regression tests for native Android and iOS apps.

## Status

Pre-release (slice 2: Android RCA).

## Commands

| Command | What it does |
| --- | --- |
| `/crashpilot:doctor [project-root]` | Checks the project, the Firebase MCP, sign-in and symbol upload, and lets you choose and save the Firebase app per platform. |
| `/crashpilot:rca <issue-id or Console URL> [--app <appId>]` | Android root-cause analysis of one Crashlytics issue: reads up to 3 events, maps the crashing frame to local code, ranks candidate commits with read-only git, and prints a compact, evidence-cited RCA. Stops with the mapping-upload fix on obfuscated traces. Saves the full report to `.crashpilot/reports/<issue>.md` only when you choose Save. |

`rca` uses the app from `--app`, else `apps.android` in `.crashpilot.json`, else asks you. Its investigator agent runs read-only git commands; Claude Code asks you to approve each call.

## Install

```sh
claude plugin marketplace add enginemre/crash_pilot
claude plugin install crashpilot@crashpilot
```

These commands work once the repository is public on GitHub.

## Try it locally

```sh
claude --plugin-dir <path-to-this-repo>
```

## Privacy

- CrashPilot installs a PostToolUse hook that masks PII in Crashlytics MCP tool output. It is global while the plugin is enabled, so it also masks the output of Firebase's own plugin and any other Firebase MCP server's Crashlytics tools.
- The hook runs after the tool has already run. It changes only what Claude sees; Claude Code telemetry captures the original output first.
- When Claude Code saves an oversize Crashlytics result to a file instead of showing it, that file is raw: a PreToolUse guard denies Read, Grep, Bash and the other file tools on it, and `scripts/read-spill.js` is the redacted way to read it.

Details and limits: [references/privacy.md](references/privacy.md).

## Documentation

- [Documentation index](docs/index.md)
- [Product requirements](docs/PRD.md)

## License

MIT
