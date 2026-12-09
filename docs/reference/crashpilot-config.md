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
| `testing.testCommand` | string | Command that runs the tests. On iOS the value has a fixed shape, see [iOS `testing.testCommand`](#ios-testingtestcommand). |
| `testing.testDirectory` | string | Directory containing the tests. |
| `apps.android` | string | Android Firebase app ID. |
| `apps.ios` | string | iOS Firebase app ID. |

`testing` and `apps` are objects; every key is optional.

Only chosen apps are saved. A platform the user skipped has no `apps.<platform>` key, so the next doctor run asks for it again until an app is chosen or saved; to stop the question, set the appId by hand.

## iOS `testing.testCommand`

On iOS the value replaces the whole base command, so it holds the container and the scheme as well as any build settings. The shape is:

```text
xcodebuild -project '<x>.xcodeproj' | -workspace '<x>.xcworkspace' -scheme '<scheme>' [SETTING=value ...]
```

| Part | Rule |
| --- | --- |
| Program | Starts with `xcodebuild `. |
| Container | `-project` or `-workspace`, as a separate argument. |
| Scheme | `-scheme`, as a separate argument. |
| Action word | None: no `build`, `build-for-testing`, `test`, `test-without-building`, `clean`, `archive` or `analyze`. |
| `-only-testing`, `-resultBundlePath` | None. Fix adds them itself. |
| Build settings | Allowed, for example `SWIFT_ENABLE_EXPLICIT_MODULES=NO`. Fix never adds a setting of its own. |
| `-destination` | Optional. When absent, fix appends the simulator it finds. |

Fix appends the action, `-quiet`, the result bundle and, when absent, `-destination`. A value that breaks a rule makes fix refuse the plan with the reason `testing.testCommand is not an xcodebuild command`, `testing.testCommand needs -project or -workspace and -scheme`, or `testing.testCommand sets <flag>, which fix adds itself`.

The key serves one platform per repo. A repo with an Android and an iOS app can set it for only one of them, so set it for the platform whose default does not work.

```json
{
  "testing": {
    "testCommand": "xcodebuild -project 'DemoShop.xcodeproj' -scheme 'DemoShop' SWIFT_ENABLE_EXPLICIT_MODULES=NO"
  }
}
```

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

This file sets no `testing.testCommand`: with both apps in one repo, the key can serve only one platform, and a Gradle command makes every iOS fix refuse.

```json
{
  "defaultFlavor": "prod",
  "criticalFlows": ["checkout", "login"],
  "testing": {
    "framework": "junit4",
    "mockingLibrary": "mockk",
    "testDirectory": "app/src/test"
  },
  "apps": {
    "android": "1:123456789012:android:aaaa0000000000000002",
    "ios": "1:123456789012:ios:bbbb0000000000000001"
  }
}
```
