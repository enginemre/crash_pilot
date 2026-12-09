---
type: tutorial
doc_kind: tutorial
title: Try CrashPilot offline
description: Generate a small demo app, explain a bundled synthetic crash with /crashpilot:rca, and preview its fix with /crashpilot:fix --dry-run, with no Firebase account.
tags: [tutorial, demo, fixture, rca, fix, dry-run]
---

# Try CrashPilot offline

In this tutorial you run CrashPilot end to end on a demo app without a Firebase account. You generate a small Android project whose git history contains a crash, explain that crash with `/crashpilot:rca`, save the report, and preview the regression test and the patch with `/crashpilot:fix --dry-run`.

Nothing here calls Crashlytics. The crash comes from a synthetic fixture bundled with the plugin, and it contains no real user data.

## What you need

- Node.js 20 or later, git and Claude Code.
- A local clone of this repository. The commands below run from its root.
- For the iOS part only: a Mac with Xcode.

You do not need Gradle, an Android SDK or a Firebase project.

## 1. Generate the Android demo

From the root of this repository, run:

```sh
npm run demo:android -- ~/crashpilot-demo-android
```

The command creates a git repository at `~/crashpilot-demo-android` with three tagged releases: `v4.10.0`, `v4.11.0` and `v4.12.0`. The `v4.11.0` commit adds a check in `CartViewModel.applyCoupon` that throws `IllegalStateException` for an expired coupon, at line 142 of `CartViewModel.kt`.

The demo has no real Gradle wrapper. Its `gradlew` is a stub that prints a message and exits 1, so rca and `fix --dry-run` work, but tests do not run.

## 2. Open the demo with CrashPilot

```sh
cd ~/crashpilot-demo-android
claude --plugin-dir <path-to-this-repo>
```

## 3. Explain the crash

In Claude Code, run:

```
/crashpilot:rca --fixture android-illegal-state
```

While the investigator agent reads the code and the git history, you see `Investigating code and git history… the result appears here by itself; no need to type anything.` Wait for the result; you do not need to type anything.

The RCA screen then shows:

- the line `Fixture: android-illegal-state (synthetic data, not from Crashlytics)`;
- the issue title, `java.lang.IllegalStateException`, with its subtitle;
- the crashing frame mapped to `app/src/main/java/com/example/crashpilot/checkout/CartViewModel.kt` line 142;
- the commit `Validate coupon state in CartViewModel.applyCoupon` as the likely cause, between the `v4.10.0` and `v4.11.0` releases;
- the breadcrumbs before the crash: cart opened, coupon entered, apply tapped;
- a Confidence level with its reasons;
- a Next line that tells you to save the report and then run `/crashpilot:fix`.

Every claim on the screen cites its evidence: an event id, a `file:line`, a commit hash or a breadcrumb timestamp.

## 4. Save the report

CrashPilot asks whether to save the full report. Choose `Save`.

The report goes to `.crashpilot/reports/5f2c9a7d3e1b4c6a8f0e2d4b6a8c0e1f.md`, and CrashPilot creates `.crashpilot/.gitignore` so git ignores the folder.

## 5. Preview the fix

Run:

```
/crashpilot:fix 5f2c9a7d3e1b4c6a8f0e2d4b6a8c0e1f --dry-run
```

Fix reads the saved report; it calls no Crashlytics tool. While the validator agent designs the test, you see `Designing the regression test… the result appears here by itself; no need to type anything.`

The dry-run screen shows:

- a plan table: the module, the new test file, the test framework, the test command and the expected failure;
- the content of the new regression test, in the style of the demo's existing `CartViewModelTest`;
- a patch for `CartViewModel.kt` under the label `PROVISIONAL — red not yet observed`;
- the last line `Dry run: nothing written, no tests run.`

## 6. Check that nothing changed

Exit Claude Code and run:

```sh
git status --porcelain
```

The command prints nothing: the dry run wrote no file, and the saved report is in the git-ignored `.crashpilot/` folder.

## 7. Try the iOS demo

On a Mac with Xcode, go back to the root of this repository and run:

```sh
npm run demo:ios -- ~/crashpilot-demo-ios
cd ~/crashpilot-demo-ios
claude --plugin-dir <path-to-this-repo>
```

Then, in Claude Code:

```
/crashpilot:rca --fixture ios-swift-trap
```

The RCA maps the Swift trap to `DemoShop/CartViewModel.swift` line 11. Choose `Save`, then run:

```
/crashpilot:fix 9a8b7c6d5e4f30211203f4e5d6c7b8a9 --dry-run
```

The dry-run screen shows a Swift regression test and a provisional patch, and writes nothing. When no iPhone simulator is available, its `Destination` row says `not available`; the dry run still completes.

## What you did

You explained a crash from evidence in code and git history, saved the report, and previewed a regression test and a patch without touching the project. On a real app, the same commands take an issue id from Crashlytics instead of `--fixture`.

To see the test fail red and then pass green, generate the Android demo again into an empty folder with a Gradle 9.6.0 binary: `npm run demo:android -- <outDir> --gradle <path-to-gradle>`, and run `/crashpilot:fix` without `--dry-run`.
