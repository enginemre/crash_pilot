---
type: schema
doc_kind: reference
title: Discovery output schema
description: Fields of the JSON document printed by scripts/discovery.js, with value domains and detection scope.
tags: [discovery, schema, json, doctor]
---

# Discovery output schema

`node scripts/discovery.js [root]` prints one JSON document (2-space indent, trailing newline) to stdout. `root` defaults to the current working directory. Implemented in `scripts/discovery.js`, which composes the detectors in `scripts/lib/`. Discovery performs no network access and writes nothing inside the root.

## Exit behavior

| Condition | stdout | stderr | Exit code |
| --- | --- | --- | --- |
| Root is a directory | JSON document | empty | 0 |
| Root does not exist or is not a directory | empty | `crashpilot-discovery: root not found or not a directory: <path>` | 1 |

## Top-level fields

| Field | Type | Meaning |
| --- | --- | --- |
| `root` | string | Absolute path of the scanned root. |
| `platforms` | string[] | Sorted, unique subset of `"android"`, `"ios"`. |
| `apps` | object[] | Firebase apps found, Android first, then iOS. |
| `xcodeProjects` | object[] | Xcode containers found. |
| `crossPlatform` | object | Cross-platform framework flags. |
| `testStack` | object | Detected test frameworks per platform. |
| `symbolUpload` | object | Detected crash symbol upload settings per platform. |
| `config` | object or null | Validated `.crashpilot.json`, or `null` when absent or invalid. |
| `warnings` | string[] | Warnings from the file walk (skipped directories), Android discovery, iOS discovery and config loading, in that order. |

## Scanned files

Discovery walks `root` to a depth of 10 directories and never follows symlinks.

- These directories are never entered: `node_modules`, `build`, `.gradle`, `Pods`, `DerivedData`, `.git`, `.idea`, `.dart_tool`, `Carthage`, `.build`, `.cxx`, `.claude`.
- A directory below `root` that contains a `.git` entry is classified by that entry:

| `.git` entry | Meaning | Scanned | Warning |
| --- | --- | --- | --- |
| File whose `gitdir:` path contains `.git/modules/` | Git submodule | yes | none |
| File whose `gitdir:` path contains `.git/worktrees/` | Linked worktree of a repository | no | `<path>: skipped nested git worktree` |
| Directory, symlink, or file without a recognised `gitdir:` | Independent nested repository | no | `<path>: skipped nested git repository` |

`<path>` is the skipped directory, relative to `root`. `root` itself is always scanned, even when it is a linked worktree.

## `platforms`

Contains `"android"` and `"ios"` according to these sources:

- the `platform` of every entry in `apps`;
- `"ios"` when `xcodeProjects` is non-empty;
- `"android"` when any `build.gradle` or `build.gradle.kts` contains `com.android.application`, `com.android.library`, `libs.plugins.android.application` or `libs.plugins.android.library` (comments stripped).

## `apps[]`

Android entry:

| Field | Type | Meaning |
| --- | --- | --- |
| `platform` | `"android"` | Discriminator. |
| `appId` | string | Firebase `mobilesdk_app_id`. |
| `packageName` | string | Android package name from `google-services.json`. |
| `module` | string | Gradle module directory, relative to `root` (`.` for the root). For `<module>/src/<variant>/google-services.json` it is `<module>`. For any other path it is the nearest directory, from the config's own directory up to `root`, that contains `build.gradle` or `build.gradle.kts`; without one, the config's directory. |
| `variant` | string or null | `<variant>` when the config sits in `<module>/src/<variant>/`; otherwise `null`. Folder names outside `src/` (for example `debug`) are not read as variants. |
| `configPath` | string | POSIX path of `google-services.json` relative to `root`. |

iOS entry:

| Field | Type | Meaning |
| --- | --- | --- |
| `platform` | `"ios"` | Discriminator. |
| `appId` | string | Firebase `GOOGLE_APP_ID`. |
| `bundleId` | string | `BUNDLE_ID` from `GoogleService-Info.plist`. |
| `variant` | string or null | Name of the directory holding the plist when more than one plist exists; `null` otherwise. |
| `configPath` | string | POSIX path of the plist relative to `root`. |

## `xcodeProjects[]`

| Field | Type | Meaning |
| --- | --- | --- |
| `kind` | `"project"` or `"workspace"` | `.xcodeproj` or `.xcworkspace`. |
| `path` | string | POSIX path relative to `root`. |

## `crossPlatform`

| Field | Type | Meaning |
| --- | --- | --- |
| `flutter` | boolean | Flutter project detected. |
| `reactNative` | boolean | React Native project detected. |
| `kmp` | boolean | Kotlin Multiplatform project detected. |

## `testStack`

| Field | Type | Meaning |
| --- | --- | --- |
| `android` | object or null | `null` when no Android test setup is detected. |
| `android.frameworks` | string[] | Test frameworks, for example `junit4`. |
| `android.mocking` | string[] | Mocking libraries, for example `mockk`. |
| `android.libraries` | string[] | Supporting test libraries, for example `turbine`, `coroutines-test`. |
| `android.testSourceSets` | string[] | Test source directories relative to `root`. |
| `ios` | object or null | `null` when no iOS test setup is detected. |
| `ios.frameworks` | string[] | For example `xctest`, `swift-testing`. |
| `ios.testTargets` | string[] | Xcode test target names. |

## `symbolUpload`

| Field | Type | Meaning |
| --- | --- | --- |
| `android` | object or null | `null` when no Android Gradle configuration is detected. |
| `android.crashlyticsPlugin` | boolean | Crashlytics Gradle plugin applied. |
| `android.minifyEnabled` | boolean | `isMinifyEnabled` or `minifyEnabled` set to `true` outside debug blocks. |
| `android.mappingFileUploadEnabled` | `"true"`, `"false"` or `"unset"` | Value of `mappingFileUploadEnabled`. |
| `ios` | object or null | `null` when no Xcode project settings are detected. |
| `ios.debugInformationFormats` | string[] | `DEBUG_INFORMATION_FORMAT` values, for example `dwarf-with-dsym`. |
| `ios.crashlyticsRunScript` | boolean | A Crashlytics upload-symbols run script phase is present. |

`mappingFileUploadEnabled: "unset"` means the project does not set it, so the Crashlytics Gradle plugin default applies: the mapping upload is enabled for minified build types.

## Detection scope

- `testStack` and `symbolUpload` come from static text scans of Gradle and `project.pbxproj` files. They are advisory.
- Comments are stripped, and assignments inside `debug {` or `getByName("debug")` blocks are ignored.
- Other build-type, flavor or module scoping is not resolved.
- Files are read up to 2 MiB each.

## `config`

The validated content of `.crashpilot.json`. Field definitions are in [crashpilot-config.md](crashpilot-config.md).

## Example

```json
{
  "root": "/work/shop",
  "platforms": ["android"],
  "apps": [
    {
      "platform": "android",
      "appId": "1:123456789012:android:aaaa0000000000000002",
      "packageName": "com.example.shop.prod",
      "module": "app",
      "variant": "prod",
      "configPath": "app/src/prod/google-services.json"
    }
  ],
  "xcodeProjects": [],
  "crossPlatform": { "flutter": false, "reactNative": false, "kmp": false },
  "testStack": {
    "android": {
      "frameworks": ["junit4"],
      "mocking": ["mockk"],
      "libraries": ["coroutines-test", "turbine"],
      "testSourceSets": ["app/src/test"]
    },
    "ios": null
  },
  "symbolUpload": {
    "android": { "crashlyticsPlugin": true, "minifyEnabled": true, "mappingFileUploadEnabled": "unset" },
    "ios": null
  },
  "config": null,
  "warnings": []
}
```
