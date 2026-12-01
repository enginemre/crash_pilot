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
| Root is a directory that cannot be listed (no read permission) | empty | `crashpilot-discovery: root not readable: <path>` | 1 |
| A detector throws | empty | `crashpilot-discovery: <detector>: <message>` (`<detector>` is one of `walk`, `gradle`, `android`, `flavors`, `ios`, `xcode`, `symbolUpload`, `config`, `crossPlatform`, `testStack`; `discovery` when unknown) | 2 |

## Top-level fields

| Field | Type | Meaning |
| --- | --- | --- |
| `root` | string | Absolute path of the scanned root. |
| `platforms` | string[] | Sorted, unique subset of `"android"`, `"ios"`. |
| `apps` | object[] | Firebase apps found, Android first, then iOS. |
| `declaredFlavors` | object[] | Android product flavors declared in Gradle, with whether each has a `google-services.json` in the repo. |
| `xcodeProjects` | object[] | Xcode containers found. |
| `xcode` | object[] | One entry per `xcodeProjects` entry, with its targets and shared schemes (below). |
| `crossPlatform` | object | Cross-platform framework flags. |
| `testStack` | object | Detected test frameworks per platform. |
| `symbolUpload` | object | Detected crash symbol upload settings per platform. |
| `config` | object or null | Validated `.crashpilot.json`, or `null` when absent or invalid. |
| `warnings` | string[] | Warnings from the file walk (skipped directories), Android discovery, declared flavors, iOS discovery, symbol upload and config loading, in that order. |

## Scanned files

Discovery walks `root` to a depth of 10 directories and never follows symlinks.

- These directories are never entered: `node_modules`, `build`, `.gradle`, `Pods`, `DerivedData`, `.git`, `.idea`, `.dart_tool`, `Carthage`, `.build`, `.cxx`, `.claude`, `.crashpilot`.
- A directory below `root` that contains a `.git` entry is classified by that entry:

| `.git` entry | Meaning | Scanned | Warning |
| --- | --- | --- | --- |
| File whose `gitdir:` path contains `.git/modules/` and does not end in `/worktrees/<name>` | Git submodule | yes | none |
| File whose `gitdir:` path ends in `/worktrees/<name>`: `.git/worktrees/<name>`, `.git/modules/<sub>/worktrees/<name>` (worktree of a submodule) or `<bare>.git/worktrees/<name>` | Linked worktree | no | `<path>: skipped nested git worktree` |
| Directory, symlink, or file without a recognised `gitdir:` | Independent nested repository | no | `<path>: skipped nested git repository` |

The worktree test runs first. A submodule whose own path ends in `worktrees/<name>` therefore reads as a worktree: discovery never reads outside `root`, so it cannot check the `commondir` file that tells them apart. `<path>` is the skipped directory, relative to `root`. `root` itself is always scanned, even when it is a linked worktree.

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
| `module` | string | Gradle module directory, relative to `root` (`.` for the root). For `<module>/src/<variant>/google-services.json` it is `<module>`, and `.` for `src/<variant>/google-services.json` at the root. For any other path it is the nearest directory, from the config's own directory up to `root`, that contains `build.gradle` or `build.gradle.kts`; without one, the config's directory. |
| `variant` | string or null | `<variant>` when the config sits in `<module>/src/<variant>/` or, for a single-module project, in `src/<variant>/` at the root; otherwise `null`. Folder names outside `src/` (for example `debug`) are not read as variants. |
| `configPath` | string | POSIX path of `google-services.json` relative to `root`. |

`apps` are ordered by `configPath`, then `packageName`, in code-unit order (so `B/…` sorts before `a/…`), independent of the machine's locale. A `google-services.json` with at least one usable client and some unusable ones yields the usable apps plus one warning `<path>: client[<i>] has no app id or package name` per dropped client; when no client is usable the single warning is `<path>: no client with app id and package name`.

iOS entry:

| Field | Type | Meaning |
| --- | --- | --- |
| `platform` | `"ios"` | Discriminator. |
| `appId` | string | Firebase `GOOGLE_APP_ID`. |
| `bundleId` | string | `BUNDLE_ID` from the plist. |
| `variant` | string or null | See [iOS plists](#ios-plists). |
| `configPath` | string | POSIX path of the plist relative to `root`. |

### iOS plists

Discovery reads every file named `GoogleService-Info.plist` or `GoogleService-Info<sep><Suffix>.plist`, where `<sep>` is `-` or `_` and `<Suffix>` matches `[A-Za-z0-9._-]+`. Examples: `GoogleService-Info-Prod.plist`, `GoogleService-Info_Stage.plist`.

`variant` is chosen per plist:

| Plist | `variant` |
| --- | --- |
| Suffixed | The suffix, verbatim (`Prod`, `Stage`). |
| Unsuffixed, with a suffixed plist in the same directory | `null` |
| Unsuffixed at the root of `root` | `null` |
| Unsuffixed, when more than one readable unsuffixed plist exists | Name of the directory holding the plist, for example `Prod` for `Config/Prod/GoogleService-Info.plist`. |
| Unsuffixed, otherwise | `null` |

Only readable plists count towards "more than one unsuffixed plist": an unreadable plist next to a valid one does not change the valid one's `variant`.

**Build-time copies.** Many iOS projects keep one plist per environment and copy the chosen one over `GoogleService-Info.plist` in a run script. An unsuffixed plist whose `GOOGLE_APP_ID` and `BUNDLE_ID` both equal those of a suffixed plist in the same directory is that copy. It gets no `apps` entry. Instead `warnings` gets `<path>: same app as <suffixed path> (likely a build-time copy)`. When several suffixed plists match, the first in path order is named. An unsuffixed plist that differs from every readable suffixed sibling is reported as an app.

A plist that cannot be read (binary format, missing `GOOGLE_APP_ID` or `BUNDLE_ID`) gets no entry and a `<path>: <reason>` warning.

String values are trimmed first, then decoded: the five XML entities and numeric references are decoded, and every `<![CDATA[…]]>` section is taken as written. A numeric reference to NUL (`&#0;`) or to a lone surrogate (`&#xD800;`–`&#xDFFF;`) makes the value unreadable, so the plist is reported as missing `GOOGLE_APP_ID` or `BUNDLE_ID`.

## `declaredFlavors[]`

One entry per flavor declared in a `productFlavors { }` block of a `build.gradle` or `build.gradle.kts`, comments stripped. Entries follow the build file's path order, then declaration order.

Build files that apply a test, library or dynamic-feature plugin are skipped, because those modules mirror the app's flavors but never own a `google-services.json`. Detected references: `id(...)`, `alias(...)`, `apply plugin:` and `apply(plugin = "...")` whose plugin id or catalog alias ends in `android.test`, `android.library` or `android.dynamic-feature` (also `android.dynamicFeature`), or contains one of them followed by a dot. Examples: `com.android.test`, `com.android.library`, `com.android.dynamic-feature`, `libs.plugins.android.library`, `libs.plugins.<org>.android.library`. Modules are not required to apply `com.android.application`, so app modules set up by a convention plugin still count.

| Field | Type | Meaning |
| --- | --- | --- |
| `platform` | `"android"` | Discriminator. |
| `module` | string | Gradle module directory: the build file's directory relative to `root` (`.` for the root). |
| `flavor` | string | Flavor name. |
| `applicationId` | string or null | Literal `applicationId` set in the flavor block; `null` when absent or built from a variable or template. |
| `applicationIdSuffix` | string or null | Literal `applicationIdSuffix` set in the flavor block, as written. The full id is not computed. |
| `dimension` | string or null | Literal `dimension` set in the flavor block; `null` when absent or not a literal. |
| `buildFile` | string | POSIX path of the build file relative to `root`. |
| `hasConfig` | boolean | `true` when a `google-services.json` in the scanned files serves the flavor; see [Config coverage](#config-coverage). |

Recognised declarations inside `productFlavors { }`: `name { }` (Groovy), `create("name") { }`, `register("name") { }` and `maybeCreate("name") { }`, each optionally followed by `.apply`. A declaration without a block (`create("name")`) also declares the flavor, with `applicationId`, `applicationIdSuffix` and `dimension` all `null`. Braces inside string literals do not close a block. Blocks named `all`, `configureEach`, `getByName(...)` or `named(...)` declare no flavor and are passed over.

A build file contributes no entries when its `productFlavors` block is unbalanced or contains anything else at the top level, for example an `if` block. Discovery emits nothing rather than guess.

### Config coverage

A flavor's `hasConfig` is `true` when one of these holds, checked against `google-services.json` files under the same module:

1. `<module>/google-services.json` exists. It serves every flavor.
2. A directory between `<module>/src/` and the file names the flavor: `src/<flavor>/`, a combined variant that starts with it or contains it as a camel-case word (`src/<flavor>Release/`, `src/free<Flavor>Debug/`), or a nested directory (`src/<flavor>/<x>/`, `src/<x>/<flavor>/`).
3. A config sits directly in `src/<dir>/` where `<dir>` is `main`, `debug`, `release` or a build type declared in a `buildTypes { }` block of the module (and names no declared flavor). It serves every flavor. Any other single directory (for example a misspelt `src/prdo/`) serves nothing.
4. The module has several flavor dimensions, no flavor of this flavor's dimension has a config by rules 2–3, and a flavor of another dimension does. The configs of that other dimension serve every variant built with this flavor.

For rule 4, a flavor without a literal `dimension` belongs to the only named dimension when the module names exactly one. Dimensions are named by the literals in `flavorDimensions` / `flavorDimension` statements and by the flavors' literal `dimension` values. When the module names several, flavors without a literal `dimension` form a group of their own.

When any flavor of a module assigns `dimension` from something that is not a string literal (`dimension = Dims.TIER`), coverage cannot be judged for that module: `warnings` gets the single entry `<module>: flavor dimensions not resolved (a flavor sets dimension from a non-literal value); config coverage not checked` instead of the per-flavor warnings below, and `hasConfig` is computed from the literal dimensions only, so it can be `false` for a flavor that a config actually serves.

For each entry with `hasConfig: false`, `warnings` gets `<module>: flavor '<flavor>' has no google-services.json in the repo (likely injected by CI)`. Discovery never looks in git-ignored files or skipped directories for it.

Limits:
- A module with several dimensions and no config at all gets `hasConfig: false` and a warning for every flavor of every dimension.
- A module that applies another non-app plugin than the ones listed above is not skipped.

## `xcodeProjects[]`

| Field | Type | Meaning |
| --- | --- | --- |
| `kind` | `"project"` or `"workspace"` | `.xcodeproj` or `.xcworkspace`. |
| `path` | string | POSIX path relative to `root`. |

## `xcode[]`

Same `kind` and `path` as the matching `xcodeProjects` entry, plus:

| Field | Type | Meaning |
| --- | --- | --- |
| `targets` | object[] | Projects only. Native targets sorted by name; empty when `project.pbxproj` cannot be parsed (the build-configuration warning already reports that). |
| `targets[].name` | string | Target name. |
| `targets[].productType` | string | `app`, `unit-test`, `ui-test`, `framework` or `other`. |
| `targets[].sources` | string | `synchronized` when the target has `fileSystemSynchronizedGroups` (a new file in those folders is compiled without editing the project), else `classic`. |
| `targets[].synchronizedFolders` | object[] | `{ path, excludedFiles }`: folder path relative to the scan root, and the files that the folder's membership exception sets exclude for this target. |
| `projects` | string[] | Workspaces only. `.xcodeproj` paths from `contents.xcworkspacedata`, without `Pods`. |
| `schemes` | object[] | Shared schemes only (`xcshareddata/xcschemes`): `{ name, testables: [{ target, project }] }`. Testables marked `skipped = "YES"` are left out. |

## `crossPlatform`

| Field | Type | Meaning |
| --- | --- | --- |
| `flutter` | boolean | Flutter project detected. |
| `reactNative` | boolean | React Native project detected: a `package.json` lists `react-native` in `dependencies`, `devDependencies` or `peerDependencies`. |
| `kmp` | boolean | Kotlin Multiplatform project detected: a `build.gradle` or `build.gradle.kts` (comments stripped) contains `kotlin("multiplatform")`, `org.jetbrains.kotlin.multiplatform`, `libs.plugins.kotlinMultiplatform` or `kotlin-multiplatform` (the Groovy `id 'kotlin-multiplatform'` and `apply plugin: 'kotlin-multiplatform'` forms). |

## `testStack`

| Field | Type | Meaning |
| --- | --- | --- |
| `android` | object or null | `null` when no Android test setup is detected. |
| `android.frameworks` | string[] | Test frameworks, for example `junit4`. |
| `android.mocking` | string[] | Mocking libraries, for example `mockk`. |
| `android.libraries` | string[] | Supporting test libraries, for example `turbine`, `coroutines-test`. |
| `android.testSourceSets` | string[] | Test source directories relative to `root`: `src/test` and `src/androidTest`, each with an optional capitalised variant suffix (`src/testDebug`). `src/testFixtures` and its variants are not test source sets. |
| `ios` | object or null | `null` when no iOS test setup is detected. |
| `ios.frameworks` | string[] | For example `xctest`, `swift-testing`. |
| `ios.testTargets` | string[] | Test target names: the top-level directory of a test file when its name ends in `Tests` (`AppTests/X.swift`), or the directory below `Tests/` for a SwiftPM layout (`Tests/CoreTests/X.swift` gives `CoreTests`). |

## `symbolUpload`

| Field | Type | Meaning |
| --- | --- | --- |
| `android` | object or null | `null` when no Android Gradle configuration is detected. |
| `android.crashlyticsPlugin` | boolean | Crashlytics Gradle plugin applied. |
| `android.minifyEnabled` | boolean | `isMinifyEnabled` or `minifyEnabled` set to `true` outside debug blocks. |
| `android.mappingFileUploadEnabled` | `"true"`, `"false"` or `"unset"` | Value of `mappingFileUploadEnabled`. |
| `ios` | object or null | `null` when no Xcode project settings are detected. |
| `ios.debugInformationFormats` | string[] | `DEBUG_INFORMATION_FORMAT` values, for example `dwarf-with-dsym`. |
| `ios.debugInformationFormatsByConfig` | object[] | `DEBUG_INFORMATION_FORMAT` per build configuration and owner; see [iOS build configurations](#ios-build-configurations). |
| `ios.unparsedPbxproj` | string[] | Sorted POSIX paths, relative to `root`, of `project.pbxproj` files whose build configurations could not be parsed. They have no `debugInformationFormatsByConfig` entries. |
| `ios.unparsedPbxprojDetails` | object[] | One `{ "path", "reason" }` per entry of `ios.unparsedPbxproj`, same order. `reason` is `"cut-at-read-cap"` when the file reached the 32 MiB read limit, otherwise `"unsupported-syntax"`. |
| `ios.archiveConfigurations` | object[] | One `{ "scheme", "path", "configuration" }` per `*.xcscheme` file whose `ArchiveAction` sets `buildConfiguration`: the scheme name, the POSIX path relative to `root`, and the configuration that scheme archives (and so ships) with, for example `Release` or `App Store`. Sorted by `path`. Schemes without an `ArchiveAction` configuration are omitted. |
| `ios.crashlyticsRunScript` | boolean | A Crashlytics upload marker was found; see [iOS run script](#ios-run-script). |
| `ios.runScriptSource` | string or null | POSIX path, relative to `root`, of the first file holding the marker: a `project.pbxproj` or a script it runs. `null` when `crashlyticsRunScript` is `false`. |

### iOS run script

The markers are `Crashlytics/run` and `upload-symbols`. `Crashlytics/run` covers the CocoaPods path (`${PODS_ROOT}/FirebaseCrashlytics/run`) and the Swift Package Manager paths (`${BUILD_DIR%/Build/*}/SourcePackages/checkouts/firebase-ios-sdk/Crashlytics/run`, and the Xcode 15+ form with `${BUILD_DIR%Build/*}`).

Each `project.pbxproj` is checked in path order:

1. The whole file is searched for a marker.
2. Otherwise each `shellScript` value is parsed, in both the string form (`shellScript = "...";`) and the array form (`shellScript = ( "...", "..." );`). Paths that start with `${SRCROOT}/`, `${PROJECT_DIR}/`, `$SRCROOT/` or `$PROJECT_DIR/` (also with a closing quote before the slash, as in `"${SRCROOT}"/x.sh`), and paths that start with `./` at the start of a word (run-script phases run with the working directory set to SRCROOT), are resolved against the directory that contains the `.xcodeproj`, and the referenced files are searched for a marker.

Limits on referenced scripts:
- Only files in the scanned file list are read. A path that leaves `root`, or points into a skipped directory or a symlink, is not read.
- A path that matches no file exactly is matched case-insensitively (`scripts/` vs `Scripts/`). It is skipped when several files match.
- A path that contains another variable or a glob (`$`, `{`, `}`, `*`, `?`, `[`, `]`) is skipped, as is a `shellScript` value that cannot be parsed.
- Scripts are followed one level deep. A script that a referenced script calls is not read.
- In a referenced script, lines whose first non-blank character is `#` are ignored, so `# TODO: add upload-symbols later` is not a marker. A trailing comment after a command is still searched.

### iOS build configurations

Each `project.pbxproj` is parsed as a whole, and every `XCBuildConfiguration` object gives one entry:

| Field | Type | Meaning |
| --- | --- | --- |
| `pbxproj` | string | POSIX path of the `project.pbxproj`, relative to `root`. |
| `ownerKind` | `"project"`, `"target"` or null | Owner of the `XCConfigurationList` that lists the configuration, found through the owner's `buildConfigurationList`. `PBXProject` is `"project"`; `PBXNativeTarget`, `PBXAggregateTarget` and `PBXLegacyTarget` are `"target"`. |
| `ownerName` | string or null | Name of the owner, unescaped (`My "App"`): the target's own `name`; for a project, the name from the list's comment `/* Build configuration list for PBXProject "<name>" */`, else the name of the `.xcodeproj` directory. The list's comment is also the fallback when the owner object is missing from the file. |
| `productType` | string or null | `productType` of the owning target, for example `com.apple.product-type.application`, `com.apple.product-type.bundle.unit-test`, `com.apple.product-type.bundle.ui-testing`, `com.apple.product-type.library.static`. `null` for a project, an unknown owner or a target without one. |
| `orphan` | boolean | `true` when no `XCConfigurationList` lists the configuration at all, so nothing builds with it. `false` otherwise, including a listed configuration whose owner is unknown. |
| `baseConfiguration` | string or null | Name or path of the `.xcconfig` named by the configuration's `baseConfigurationReference` (the raw reference id when the file reference is not in the file). `null` when it has none. Discovery does not read the file, which can set `DEBUG_INFORMATION_FORMAT`. |
| `configuration` | string | The object's own `name`, which Xcode writes after its `buildSettings` block. Quoted names keep their spaces (`App Store`). |
| `value` | string or null | `DEBUG_INFORMATION_FORMAT` from the object's own `buildSettings`. `null` when it is absent, `$(inherited)` or `${inherited}`, or a build-setting reference. |
| `unresolved` | string or null | The raw value when it is a build-setting reference other than `$(inherited)`, for example `$(DSYM_FORMAT)` (any value containing `$`). Discovery does not resolve it, and `value` is then `null`. |
| `line` | number or null | 1-based line of that setting in the `project.pbxproj`; `null` when the object does not set it. |

`value: null` with `unresolved: null` means the configuration does not set it (or sets `$(inherited)`), so it inherits from the project-level configuration of the same name (or Xcode default). A `.xcconfig` named by `baseConfigurationReference` can also supply the value; discovery does not read it.

`ownerKind` and `ownerName` are `null` when no `XCConfigurationList` lists the object (`orphan: true`), or when the list is listed but no project or target object names it and its comment is missing or names another owner type.

Entries are sorted by `pbxproj`, then `ownerKind` (`project`, `target`, then `null`), `ownerName`, and `configuration`.

Limits:
- Conditional variants such as `"DEBUG_INFORMATION_FORMAT[sdk=iphoneos*]"` are not reported. Only the plain key sets `value`.
- A configuration whose `name` or value is not a plain string gets no entry.
- A `project.pbxproj` that cannot be parsed, for example one cut off at the 32 MiB read limit or with unbalanced braces, contributes no entries. It is listed in `ios.unparsedPbxproj` (reason in `ios.unparsedPbxprojDetails`), and `warnings` gets `<path>: build configurations not parsed (file cut at 32 MiB)` when it reached the read limit, else `<path>: build configurations not parsed (unsupported syntax)`. `debugInformationFormats` still lists its values.

`mappingFileUploadEnabled: "unset"` means the project does not set it, so the Crashlytics Gradle plugin default applies: the mapping upload is enabled for minified build types.

## Detection scope

- `testStack` and `symbolUpload` come from static text scans of Gradle and `project.pbxproj` files, plus the scripts a `project.pbxproj` run script references. They are advisory.
- Comments are stripped, and assignments inside `debug {`, `getByName("debug") {`, `named("debug") {` blocks (each optionally followed by `.apply`) are ignored. An unbalanced `debug {` block is not removed, so the text after it is still read. Braces inside string literals do not close a block.
- A Crashlytics plugin reference whose statement (up to the next `id(`, `alias(` or closing brace, so continuation lines count) contains `apply false` is declared but not applied.
- `ios.debugInformationFormatsByConfig` is scoped to each build configuration and owner. Other build-type, flavor or module scoping is not resolved.
- Each `project.pbxproj` is read, parsed and scanned on its own before the next one is read, so only one is in memory at a time.
- Files are read up to 2 MiB each, `project.pbxproj` files up to 32 MiB. This includes `google-services.json` and `GoogleService-Info.plist`; a longer config file is cut off and reported in `warnings` like any other unparseable one.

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
  "declaredFlavors": [
    {
      "platform": "android",
      "module": "app",
      "flavor": "prod",
      "applicationId": "com.example.shop.prod",
      "applicationIdSuffix": null,
      "dimension": "env",
      "buildFile": "app/build.gradle.kts",
      "hasConfig": true
    },
    {
      "platform": "android",
      "module": "app",
      "flavor": "staging",
      "applicationId": null,
      "applicationIdSuffix": ".staging",
      "dimension": "env",
      "buildFile": "app/build.gradle.kts",
      "hasConfig": false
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
  "warnings": [
    "app: flavor 'staging' has no google-services.json in the repo (likely injected by CI)"
  ]
}
```
