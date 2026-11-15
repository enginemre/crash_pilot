# CrashPilot

CrashPilot is a Claude Code plugin that turns Firebase Crashlytics crashes into evidence-based root-cause analysis and regression tests for native Android and iOS apps.

## Status

Pre-release (slice 1).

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

Details and limits: [references/privacy.md](references/privacy.md).

## Documentation

- [Documentation index](docs/index.md)
- [Product requirements](docs/PRD.md)

## License

MIT
