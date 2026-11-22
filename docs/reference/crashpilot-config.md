---
type: config
doc_kind: reference
title: .crashpilot.json
description: Keys, types and validation behavior of the optional per-project CrashPilot configuration file.
tags: [config, crashpilot-json, validation]
---

# `.crashpilot.json`

Optional JSON file at the project root. Loaded by `loadConfig(root)` in `scripts/lib/load-config.js` and exposed as `config` in the [discovery output](discovery-output.md). File reads are capped at 2 MiB.

## Keys

| Key | Type | Meaning |
| --- | --- | --- |
| `defaultFlavor` | string | Flavor or variant used when none is specified. |
| `criticalFlows` | string[] | Names of user flows treated as high priority. |
| `testing.framework` | string | Test framework name. |
| `testing.mockingLibrary` | string | Mocking library name. |
| `testing.testCommand` | string | Command that runs the tests. |
| `testing.testDirectory` | string | Directory containing the tests. |
| `apps.android` | string | Android Firebase app ID. |
| `apps.ios` | string | iOS Firebase app ID. |

`testing` and `apps` are objects; every key is optional.

Only chosen apps are saved. A platform the user skipped has no `apps.<platform>` key, so the next doctor run asks for it again until an app is chosen or saved; to stop the question, set the appId by hand.

## Validation

| Condition | Warning | Effect |
| --- | --- | --- |
| File missing | none | `config` is `null`. |
| Invalid JSON | `.crashpilot.json: invalid JSON (<message>)` | `config` is `null`. |
| Top level is not an object | `.crashpilot.json: "(root)" must be an object` | `config` is `null`. |
| Unknown key at any level | `.crashpilot.json: unknown key "<path>"` | Key is ignored. |
| Wrong type | `.crashpilot.json: "<path>" must be <type>` | Key is dropped. |

`<path>` is dot-separated, for example `testing.framework`. `<type>` is `a string`, `an array of strings` or `an object`. Valid keys are kept when others are dropped. Warnings are appended to `warnings` in the discovery output.

## The `.crashpilot/` directory

`.crashpilot/` is not configuration. It is the self-ignoring directory (its `.gitignore` holds `*`) where CrashPilot keeps what it writes. It is created on first write by `scripts/lib/crashpilot-dir.js`, which refuses a symlinked `.crashpilot` or a symlinked child.

| Path | Written by | Holds |
| --- | --- | --- |
| `.crashpilot/reports/<safe-id>.md` | `scripts/save-report.js` | The redacted RCA report. |
| `.crashpilot/snapshots/<safe-id>/` | `scripts/fix-snapshot.js` | The saved bytes of the files a fix touches. See [fix-snapshot-output.md](fix-snapshot-output.md). |

## Example

```json
{
  "defaultFlavor": "prod",
  "criticalFlows": ["checkout", "login"],
  "testing": {
    "framework": "junit4",
    "mockingLibrary": "mockk",
    "testCommand": "./gradlew testProdDebugUnitTest",
    "testDirectory": "app/src/test"
  },
  "apps": {
    "android": "1:123456789012:android:aaaa0000000000000002",
    "ios": "1:123456789012:ios:bbbb0000000000000001"
  }
}
```
