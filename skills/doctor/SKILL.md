---
name: doctor
description: "Check CrashPilot setup: discover Firebase apps/flavors, verify Crashlytics MCP access and auth with one real read, check mapping/dSYM upload config, optionally save .crashpilot.json. Use when setting up CrashPilot or when Crashlytics tools fail."
argument-hint: "[project-root]"
allowed-tools: Bash(node "${CLAUDE_PLUGIN_ROOT}/scripts/discovery.js" *), Read, Glob, Grep
---

# CrashPilot doctor

Diagnose whether this project is ready for CrashPilot and end with one checklist.
Doctor only checks and reports. The single file it may ever write is `.crashpilot.json`, and only after the user has chosen the apps and said yes.

Project root: `$ARGUMENTS` when given, otherwise the current working directory.

References (read when you can; the essentials are repeated below):
- `${CLAUDE_PLUGIN_ROOT}/references/crashlytics-mcp.md`: tool prefixes, read-only rule, guides, gotchas.
- `${CLAUDE_PLUGIN_ROOT}/references/privacy.md`: redaction layers and intervention boundaries.

## Rules for every step

1. **Never pick an app.** List every app. The user chooses. A project often has several Firebase apps per platform: flavors, build types, or extra clients (for example a wear app) inside the same `google-services.json`.
2. **Never write or edit project files.** No changes to Gradle, `project.pbxproj`, `.mcp.json` or anything else. Show fixes as snippets. `.crashpilot.json` is written only through step 7.
3. **Crashlytics is read-only.** Never call `crashlytics_create_note`, `crashlytics_delete_note` or `crashlytics_update_issue`, even if asked. Say they are out of scope for v0.1.0. The server also exposes write-capable core tools (`firebase_create_app`, `firebase_deploy`, `firebase_update_environment`, …). Doctor calls only `firebase_get_environment`, `firebase_list_apps`, `firebase_read_resources` and `crashlytics_get_report`.
4. **Never claim a check you did not see succeed.** ✅ means you ran it and it worked. A denied, missing or skipped check is ⚠️ "could not verify" (with the reason) or ❌.
5. **No permission workarounds.** When a tool call is denied, do not retry it in another form, and do not ask for a different permission mode or settings change. Use the fallback the step names, or report "could not verify".
6. **Label provenance.** Every discovered value is `script` (from `discovery.js`) or `inferred` (you read the files yourself). An appId the user pastes is `user`.

### Can you ask the user?

- `AskUserQuestion` is in your tool list: use it for the app choice (step 2) and the config consent (step 7).
- It is not (headless `claude -p`, evals, CI): you cannot ask. Do not choose an app, do not assume consent, write nothing. Run every check that needs no choice (steps 1, 3, 4, 6), skip the ones that do (steps 5 and 7), and end with the options the user must choose from.

## Step 1: Discovery

Run it exactly in this form, quotes included; the skill pre-approves only this command:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/discovery.js" "<root>"
```

The output schema is `${CLAUDE_PLUGIN_ROOT}/docs/reference/discovery-output.md`. Values from it are `script`. Show its `warnings[]`.

**Fallback.** If Bash is unavailable, the call is denied, or it exits non-zero, say "discovery.js could not run (<reason>)" and discover with your own tools: Glob/Grep if you have them, otherwise read-only `find`, `grep`, `ls`, plus Read. Skip `build`, `.gradle`, `Pods`, `DerivedData`, `node_modules`, `.git` and `.claude`, and any subdirectory with its own `.git` entry (a nested worktree or repository) unless that `.git` file points into `.git/modules/` (a submodule). Label every value `inferred`.

| Find | Extract |
| --- | --- |
| `**/google-services.json` | **One app per `client[]` entry**, not per file: `client_info.mobilesdk_app_id` (appId) and `client_info.android_client_info.package_name`. Module = the Gradle module dir. Variant = `<v>` in `<module>/src/<v>/`, or `null` for the module root. |
| `productFlavors { }` in `build.gradle(.kts)` | Flavor names (`name { }`, `create("name")`, `register("name")`) and their literal `applicationId`. A flavor has a config when `<module>/google-services.json`, a `src/` dir naming it (`<flavor>`, `<flavor>Release`, `<flavor>/<x>`), or a build-type dir (`src/debug/`) holds one. Skip test and library modules. |
| `**/GoogleService-Info.plist`, `**/GoogleService-Info[-_]<Suffix>.plist` | `GOOGLE_APP_ID` (appId) and `BUNDLE_ID`. Variant = the suffix (`Prod`, `Stage`); for an unsuffixed plist, the parent directory name when there is more than one. An unsuffixed plist identical to a suffixed one in the same directory is a build-time copy: a warning, not an app. |
| `*.xcodeproj`, `*.xcworkspace` | Xcode containers. |
| `build.gradle(.kts)`, `gradle/libs.versions.toml` | Crashlytics Gradle plugin (`com.google.firebase.crashlytics`), `isMinifyEnabled`/`minifyEnabled` outside `debug`, `mappingFileUploadEnabled`, test dependencies. |
| `project.pbxproj` | `DEBUG_INFORMATION_FORMAT` per build configuration, a Run Script calling `Crashlytics/run` or `upload-symbols` directly or through a `${SRCROOT}/…` script, test targets. |
| `.crashpilot.json` | Earlier choices (`apps`, `defaultFlavor`). |

Flutter (`pubspec.yaml`), React Native (`package.json` with `react-native`) or KMP (`kotlin("multiplatform")`): say so; v0.1.0 targets native Android and iOS.

### Complete the hints

`testStack` and `symbolUpload` are hints, not ground truth. When a field is empty or `null`, or the project uses conventions a text scan cannot see (`buildSrc/` or `build-logic/` convention plugins, BOMs, `includeBuild`, custom test base classes, SwiftPM test targets in `Package.swift`), read the module's build files and 2–3 sibling test files and infer the value. Label it `inferred`.

- Android: frameworks (junit4, junit5, kotest), mocking (mockk, mockito), libraries (coroutines-test, turbine, robolectric), test source sets.
- iOS: `import XCTest` means xctest, `import Testing` means swift-testing; list the test targets.

## Step 2: Apps

Show every app. Never drop or merge rows:

| # | Platform | appId | Package / bundle | Module | Variant | Config file | Source |
| --- | --- | --- | --- | --- | --- | --- | --- |

Write a `null` variant as `(default)`.

**iOS environment plists.** Each `GoogleService-Info-<Suffix>.plist` is its own row, variant = the suffix. A `same app as <path> (likely a build-time copy)` warning is one line under the table, not a row: that plist is the same app as the named row, so nothing is dropped.

**Flavors without a config.** For every `declaredFlavors[]` entry with `hasConfig: false` (fallback: a Gradle flavor with no config file), first read the module's `plugins {}` and the flavor block (`inferred`):

- The module is a test, library or dynamic-feature module, or the flavor belongs to a dimension whose variants get their config from another dimension's or a build type's `src/` dir: one line, "`<module>` flavor `<flavor>`: no own config needed (<reason>)". No row.
- Otherwise add a row: platform android, appId "not in repo (likely CI-injected)", package = the flavor's `applicationId` if known, module, variant = the flavor, config file "—". It is a choosable row: the user may paste its appId (label it `user`) or skip it.

Do not search git-ignored files, worktree copies, CI scripts or secrets for the missing config.

**Skipped directories.** If `warnings[]` has `skipped nested git worktree` or `skipped nested git repository` entries, say so in one line ("skipped N nested worktrees/repositories: <paths>"). They are not apps.

- `.crashpilot.json` has `apps.<platform>`: that is the user's earlier choice. Mark it and use it for step 5.
- Interactive: ask which app CrashPilot should use, once per platform. AskUserQuestion takes 2–4 options per question:
  - 2–4 apps: one option per app.
  - More than 4: show the numbered table and ask for the number in plain text, or split the apps across several questions. Never drop or merge rows.
  - Exactly 1: still confirm it, with an explicit "skip this platform" option.
- Non-interactive: do not choose. Note "app choice needed" and continue with steps 3, 4 and 6.

## Step 3: Crashlytics MCP tools

Look for tools ending in `crashlytics_get_report` and `firebase_get_environment` in your tool list, including deferred tools listed by name only (load them with ToolSearch). Known prefixes:

- `mcp__plugin_crashpilot_firebase__` (this plugin's `firebase` server)
- `mcp__plugin_firebase_firebase__` (Firebase's own plugin)
- `mcp__firebase__` (a user or project `.mcp.json`)

Report every prefix you find, and the server status if you can see it (connected, pending, failed).

- **More than one prefix:** ⚠️ duplicate servers. Recommend keeping one (disable Firebase's own plugin or remove the extra `.mcp.json` entry). Use one prefix consistently and name it.
- **Server still starting** (status `pending`, or ToolSearch says it is still connecting): retry the lookup once. Still pending: ⚠️ "Firebase MCP server still starting; re-run doctor". Not ❌.
- **None:** ❌ "Crashlytics MCP not available". Fix: run `/mcp` and check or reconnect the `firebase` server of the `crashpilot` plugin. It runs `npx -y firebase-tools@latest mcp --only crashlytics`, so it needs Node 20+ and network access. Then `firebase login`.
- **Listed:** not a pass yet. The row turns ✅ only after a call in step 4 or 5 succeeds. If those calls are denied or unavailable: ⚠️ "listed under `<prefix>`; calls denied, could not verify". Fix: rerun `/crashpilot:doctor` interactively and allow the read-only Firebase calls; `/mcp` shows the server status.

## Step 4: Auth

Call `firebase_get_environment`.

- Signed in (user or ADC) with an active project: ✅. Name the project.
- Not signed in: ❌. Fix: `firebase login` (or `npx -y firebase-tools@latest login`), then reconnect via `/mcp`.
- Denied or no tool: ⚠️ "could not verify (permission denied / not available)". Fix: run `/crashpilot:doctor` in an interactive session and allow the read-only Firebase calls; `firebase login` if needed.
- Optional: call `firebase_list_apps` and compare with the discovered appIds. An appId reads `1:<projectNumber>:<platform>:<hash>`.
  - Different project number from the listed apps: note "different Firebase project (expected for separate prod/staging projects)". This is not an error.
  - Same project number but missing from the list: flag it (deleted app or stale config file).
- A user-pasted appId (step 2): compare its project number with the active project's, taken from the `firebase_list_apps` appIds (`firebase_get_environment` may show only the project ID). Different: ⚠️ "different Firebase project — switch with `firebase use` / check access". Never ❌.

## Step 5: One real read

Needs the chosen app from step 2. Without a choice: ⚠️ "not run: needs app choice".

1. `firebase_read_resources` on `firebase://guides/crashlytics/reports`. It is required before any report.
2. One small aggregated `crashlytics_get_report` for the chosen appId: a report name from the guide, the last 7 days, an explicit small `pageSize`. Counts only: no events, no per-user data. Summarise the counts; do not paste raw output.

| Result | Status and fix |
| --- | --- |
| Data or an empty result | ✅ real read works |
| 404 "Method not found" | ❌ service-account auth; run `firebase login` |
| 403 / permission error | ❌ the signed-in account lacks Crashlytics access to that Firebase project |
| Invalid report name | Retry once with a name the error lists |
| Denied by the permission system | ⚠️ could not verify; rerun `/crashpilot:doctor` in an interactive session and allow the read-only Firebase calls when prompted |

## Step 6: Symbol upload

**Scope.** Android conditions apply to minified, non-debug build types, evaluated per app module. iOS conditions apply to the Release configuration. Discovery flags are unscoped hints.

Read the relevant Gradle or `project.pbxproj` lines and quote them with `file:line`:
- before every ⚠️ or ❌;
- before a ✅ too, when the hint cannot settle scope: more than one Android app module, `debugInformationFormats` empty or with more than one value, `symbolUpload.<platform>` is `null`, or `runScriptSource` is a script rather than a `project.pbxproj` (quote its marker line).

⚠️ "could not verify" (not ❌), with what to check, when the files you can read do not settle it:
- `symbolUpload.<platform>` is `null` and reading did not settle it;
- the iOS settings live in an `.xcconfig` (`baseConfigurationReference`) or in a generated, gitignored project (XcodeGen `project.yml`, Tuist `Project.swift`).

**Android.** Evaluate per app module, first matching row wins:

| Condition | Status |
| --- | --- |
| Crashlytics plugin not applied, minify on | ❌ no plugin means no mapping upload; release stack traces stay obfuscated |
| Crashlytics plugin not applied, minify off | ⚠️ apply the plugin; Crashlytics needs it for build IDs |
| `mappingFileUploadEnabled = false` in a minified non-debug build type | ⚠️ mapping upload turned off |
| `mappingFileUploadEnabled = false` only in debug build types | ✅ disabled for debug only |
| `mappingFileUploadEnabled` unset, minify on | ✅ default upload applies: the Crashlytics Gradle plugin uploads mapping files for minified build types |
| `mappingFileUploadEnabled` `true`, or minify off | ✅ |

Fixes:
- Plugin missing: add `id("com.google.firebase.crashlytics")` to the app module's `plugins {}`.
- Upload turned off: in the minified build type, set
  ```kotlin
  firebaseCrashlytics { mappingFileUploadEnabled = true }
  ```
  For a manual upload, run `./gradlew uploadCrashlyticsMappingFile<Variant>` as part of the same build that produces the release artifact, for example a CI step right after assembling the variant. `<Variant>` is flavor plus build type, for example `uploadCrashlyticsMappingFileProdRelease`. A later upload from a fresh checkout won't deobfuscate builds that have already shipped.

**iOS:**

| Condition | Status and fix |
| --- | --- |
| No `dwarf-with-dsym` for the Release configuration | ❌ set `DEBUG_INFORMATION_FORMAT = dwarf-with-dsym` for the Release configuration |
| No Run Script, but Fastlane or CI uploads dSYMs (see below) | ✅ `inferred`, with the upload's `file:line` |
| No Run Script and no Fastlane or CI upload | ⚠️ add a Run Script phase calling `"${BUILD_DIR%/Build/*}/SourcePackages/checkouts/firebase-ios-sdk/Crashlytics/run"` (SwiftPM) or `"${PODS_ROOT}/FirebaseCrashlytics/run"` (CocoaPods); Release must use `dwarf-with-dsym`; upload missed dSYMs with `upload-symbols -gsp <GoogleService-Info.plist> -p ios <dSYMs>` |
| Both present | ✅ dSYMs generated and uploaded |

When `crashlyticsRunScript` is `false`, look for a dSYM upload outside Xcode before reporting the gap: `upload_symbols_to_crashlytics` in `fastlane/Fastfile`, or `upload-symbols` in `.gitlab-ci.yml`, `Jenkinsfile`, `.github/workflows/*` or `bitrise.yml`. Read these files for the symbol upload only; step 2's rule against searching CI files for a missing config still holds. If you could not search or read them, say so in the ⚠️ detail instead of claiming there is no upload.

## Step 7: Save `.crashpilot.json` (optional)

Only when the user chose the apps in step 2 and explicitly agreed to save. Show the exact JSON first. If the file exists, merge and keep its other keys. Schema: `${CLAUDE_PLUGIN_ROOT}/docs/reference/crashpilot-config.md`.

```json
{ "apps": { "android": "<chosen Android appId>", "ios": "<chosen iOS appId>" } }
```

Include only the platforms the user chose. No choice or no consent: write nothing; the Config row is ⚠️ "not saved: needs app choice and consent". An existing valid file with `apps` is ✅.

## Output

1. The apps table (step 2), the test stack, and discovery warnings, each value with its provenance.
2. Symbol-upload details. Label every value `script` or `inferred`, and add `file:line` wherever you read the lines (always for ⚠️ and ❌).
3. The checklist, always with all six rows:

| Check | Status | Detail and one-line fix |
| --- | --- | --- |
| Discovery | | `script` or `inferred`; why the script could not run |
| MCP tools | | prefix(es) found, or the remedy |
| Auth | | |
| Real read | | |
| Symbol upload | | per platform; `script` or `inferred` |
| Config | | |

✅ ran and verified. ⚠️ works with a caveat, or could not verify (say why). ❌ verified broken or missing.

Under the checklist, one ⚠️ notice per CI-injected flavor row from step 2: "`<module>` flavor `<flavor>`: no google-services.json in the repo (likely CI-injected); appId pasted / not given".

4. Non-interactive only: end with "Choose an app to continue:" followed by the numbered app list. Then stop.

## Common mistakes

| Mistake | Do instead |
| --- | --- |
| Picking the "prod" app because it looks like the main one | List them all; the user chooses |
| Creating `.mcp.json` or editing build files to "set it up" | Show the snippet; doctor never edits |
| One row per `google-services.json` | One row per `client[]` entry |
| Dropping a declared flavor that has no config, or hunting CI files and ignored paths for it | Row with appId "not in repo (likely CI-injected)"; the user pastes it or skips |
| ✅ for MCP tools because they are listed | ✅ only after a call succeeds |
| Retrying a denied command in another form | Use the fallback, or report "could not verify" |
| ⚠️ for `mappingFileUploadEnabled` "unset" | The plugin default uploads mapping for minified builds: ✅ |
| Advice from discovery flags alone | Read the Gradle or pbxproj lines first, for ✅ too when scope is unclear |
| ❌ when symbol settings live where you cannot see them | ⚠️ "could not verify", and say what to check |
| ⚠️ "no Run Script" without checking Fastlane and CI | Look for `upload_symbols_to_crashlytics` or `upload-symbols` there first |
