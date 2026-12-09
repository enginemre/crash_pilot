# Fix template

The `fix` skill prints its screens and asks its questions with this template. The test plan comes from the `regression-validator` agent (`testing-guide.md`); verdicts come from `scripts/test-verdict.js`; file states come from `scripts/fix-snapshot.js`. Citation formats are those of `rca-template.md`.

## Rules

- No narration. Print a screen, ask its question, or end. A screen is at most about 40 lines plus code blocks.
- When the agent runs in the background, print one line only: `Designing the regression test… the result appears here by itself; no need to type anything.`
- Literal, never translated or reworded: every option label, the background line, the dry-run patch label, and the `<issue title>` and `<subtitle>` of a screen's first line. The transcript checks match the option labels. `<issue title>` is the issue `title` verbatim, its leading `[<LIBRARY>]` part and letter case included: `[DemoShop] CartViewModel.swift - CartViewModel.applyCoupon(expired:)`, never `DemoShop CartViewModel.swift - …`. A screen's first line starts with `<issue title>`: no label, word or other text goes before it, in any language.
- The fence around a screen in this template is not part of the screen: print the screen as plain text, and fence only the code and diff blocks inside it. Never fence one screen line or the whole screen.
- Translated into the user's conversation language: every question sentence, the dirty-target sentence, the failure reasons, the evidence lines, the end lines and the screen labels. This template gives them in English. Keep their meaning and their placeholders.
- Values in backticks are literal in every language: paths, classes, commands, exception types. Show the test command exactly as it will run.
- Patch text (a `diff` block) appears only on the dry-run screen, the Gate 2 screen and the result screen. The Gate 1 screen, the RCA-only screen and the failure screen carry none.
- Write redacted values as the model sees them (`[REDACTED]`).

## Fixed texts

| Use | Question or line | Text is | Options (literal) |
| --- | --- | --- | --- |
| Background line | Designing the regression test… the result appears here by itself; no need to type anything. | literal | — |
| Drift not checked (plan screens, `drift.changed: null`) | Drift not checked (<gap>). | translated | — |
| Gate 1 | Write `<testFile>` and run `<command>`? | translated | `Write and run` / `Cancel` |
| Gate 1 (iOS) | Write `<testFile>`, then build and run `<testId>`? | translated | `Write and run` / `Cancel` |
| Gate 1 screen, `.crashpilot/.gitignore` without a `*` line | `.crashpilot/.gitignore` has no `*` line, so the snapshots may show as untracked files. | translated | — |
| Red evidence | Red: `<case>` failed with `<type>: <message>`. | translated | — |
| Red evidence, iOS trap | Red: `<testId>` crashed with `<exceptionType>` (`<signal>`) at `<file>:<line>`. | translated | — |
| Red evidence, iOS trap, no `--crash-line` | Red: `<testId>` crashed with `<exceptionType>` (`<signal>`) at `<file>` (line not checked). | translated | — |
| Line not checked (Gate 2), code changed: `drift.changed: true` or the working-tree gap | Line not checked: the code changed since the shipped build. | translated | — |
| Line not checked (Gate 2), drift unknown: `drift.changed: null` | Line not checked: the drift check did not run. | translated | — |
| Gate 2 | Apply this patch to `<files>`? | translated | `Apply patch` / `Cancel` |
| Gate 2, dirty target | `<file>` has uncommitted changes; the patch goes on top of them. Apply this patch to `<files>`? | translated | `Apply patch` / `Cancel` |
| Failure | <reason>. What next? | translated | `Retry` / `Revert` / `Keep changes` |
| Gate 2, unknown target state | `<file>`: could not check for uncommitted changes. Apply this patch to `<files>`? | translated | `Apply patch` / `Cancel` |
| Failure, after one `Retry`, a refused patch-file snapshot, a refused `mark` or a partial patch | <reason>. What next? | translated | `Revert` / `Keep changes` |
| Failure, suite after green | <reason>. What next? | translated | `Keep changes` / `Revert` / `Retry` (`Retry` only when not used yet) |
| Gate 2 cancelled | Patch not applied. What next? | translated | `Revert` / `Keep changes` |
| Suite, after green | Run the whole `<module>` unit test task? | translated | `Run suite` / `Skip` |
| Suite, after green (iOS) | Run the whole `<testTarget>` test target? | translated | `Run suite` / `Skip` |
| Dry-run patch label | PROVISIONAL — red not yet observed | literal | — |
| Dry-run end | Dry run: nothing written, no tests run. | translated | — |
| Non-interactive end | Pending: Gate 1 (no dialog in this run). Nothing written. | translated | — |
| Gate 1 cancelled | Cancelled at Gate 1. No files changed. | translated | — |
| Result end | Not committed. Review with `git diff`. | translated | — |
| RCA-only end | No files changed. | translated | — |
| RCA-only end, after a not-red | Test file removed; no other files changed. | translated | — |
| Revert end line (after `Revert`) | Reverted: restored <paths>; removed <paths>. | translated | — |
| Revert end line, a part with no paths | `none` in place of that part's `<paths>` | translated | — |
| Drift gap absent (plan screens) | `no reason given` in place of `<gap>` | translated | — |
| Revert failed | Revert failed for <paths>; the snapshot is kept in `.crashpilot/snapshots/<safe-id>/`. | translated | — |
| Kept after a restore (`failed` reason `changed outside CrashPilot`) | Kept <paths>: changed outside CrashPilot during the run, so Revert left them as they are. | translated | — |
| Kept after a restore, a path whose `mark` was refused (`failed` reason `changed outside CrashPilot`) | Kept <paths>: written by CrashPilot but not recorded, so Revert left them as they are. | translated | — |
| Revert refused (exit 1, no JSON) | Revert failed for <paths> (<stderr line>); the snapshot is kept in `.crashpilot/snapshots/<safe-id>/`. `<paths>`: the paths saved in this run | translated | — |
| No saved report | No saved RCA for `<id>`. Run `/crashpilot:rca <id>`, choose Save, then rerun `/crashpilot:fix <id>`. | translated | — |
| No mapped frame | Fix needs an in-app frame mapped to a local file; the saved RCA has none (<status>). | translated | — |
| Not in a module's main source set (root module, flavor or KMP source set) | The mapped file `<file>` is not under a module's `src/main`; fix supports module main source sets only. | translated | — |
| Low confidence | Fix needs a Medium or High confidence RCA; this one is Low (<main reason>). | translated | — |
| Unreadable Locate status or Confidence word | `unreadable` in place of `<status>`, or of `Low` | literal | — |
| Not an app Swift file (iOS) | The mapped file `<file>` is not an app Swift source file; iOS fix supports `.swift` files outside dependency folders only. | translated | — |
| No simulator (iOS) | No iPhone simulator is available (<stderr line>). Nothing written. | translated | — |
| Ambiguous path | Which file ships the crashing class? | translated | one option per path and `Cancel`; 4 or more paths: `Cancel` / `None of these` |
| Ambiguous path, no dialog | The saved RCA maps the frame to several files; rerun interactively to choose one: (then one line per path) | translated | — |
| Discovery failed | Discovery failed (<stderr line>). Run `/crashpilot:doctor`. | translated | — |
| Status failed | Status unavailable (<stderr line>); the snapshot is kept in `.crashpilot/snapshots/<safe-id>/`. | translated | — |
| Plan refused | Fix plan refused: <reason>. Nothing written. | translated | — |
| Path not chosen | No path chosen. Nothing written. | translated | — |
| Test snapshot failed | Snapshot failed (<stderr line>). Nothing written. | translated | — |

- `<files>`: the patched paths, comma-separated, each in backticks.
- Dirty target: one sentence per dirty file (`dirty: true` in the `fix-snapshot.js save` output), in path order, inside the Gate 2 question text, before "Apply this patch to `<files>`?", as the rows above show. `dirty: null` (no git, or git could not run) gives the unknown-target-state sentence instead. These sentences appear only there, never on the screen above the question.
- `<reason>`: one sentence with no final period, from the table below.
- `Retry` is offered once per run. After one `Retry`, the failure question has no `Retry`.
- After a suite failure the regression test is green and the patch works, so `Keep changes` comes first. `Retry` there reruns the suite command, not the test command. On iOS a suite failure also covers the suite's build step (`build-failed`, `unreadable` or timed out), and `Retry` reruns the build step and the suite command.
- Gate 1 on iOS runs two commands, so its question names the test id; the two commands are the screen's `Command` rows.
- Red evidence: `<case>`, `<type>` and `<message>` come from the matched case (`testing-guide.md`, "Judging the verdict"), not from any failing case. For a `Caused by` match, `<type>: <message>` is the `Caused by:` line. When `<message>` already starts with `<type>`, print it once: `<message>` alone after "failed with".
- Red evidence, iOS: `<testId>` is the plan's test id; `<exceptionType>`, `<signal>`, `<file>` and `<line>` are the verdict's `crash.exceptionType`, `crash.signal`, `crash.frame.file` and `crash.frame.line` (`testing-guide.md`, "iOS judging the verdict"). When the verdict has a `fatalMessage`, the line goes on with ` Fatal error: `<fatalMessage>`.`. Without `--crash-line` (the line test skipped), use the "(line not checked)" row.
- Line not checked (Gate 2), iOS: the two Android lines apply unchanged, by the same `drift` rules.
- The two tokens `none` and `no reason given` are translated like any other text of this template.

Failure reasons:

| Cause | `<reason>` |
| --- | --- |
| `not-run` | The test did not run (no result for `<testClass>`) |
| `stale` | The test result is older than `<after>`, so the test did not run |
| `no-tests` | No test case ran in `<testClass>` |
| Bash timeout, test run | The test command timed out after 10 minutes |
| `test-verdict.js` or `xcode-verdict.js` exit non-zero | The test result could not be read |
| `build-failed` (iOS) | The build failed: `<firstError>`; project-specific build settings go in `testing.testCommand` of `.crashpilot.json` (the full base: `-project` or `-workspace`, `-scheme`, then the settings) |
| `unreadable` build bundle (iOS) | The build result could not be read |
| `crash-unreadable` (iOS) | The crash report could not be read from the result bundle |
| `not-run` (iOS) | The test did not run (no result for `<testId>`) |
| `no-tests` (iOS) | The test case `<testId>` did not pass or fail |
| Bash timeout, build step (iOS) | The build timed out after 10 minutes |
| `red` after the patch | The test still fails after the patch |
| Suite failed | The `<module>` unit test task failed; the regression test was green |
| Suite timed out | The `<module>` unit test task timed out; the regression test was green |
| Suite failed (iOS) | The `<testTarget>` test target failed; the regression test was green |
| Suite timed out (iOS) | The `<testTarget>` test target timed out; the regression test was green |
| Suite's build step `build-failed`, `unreadable` or timed out (iOS) | The `<testTarget>` test target did not build; the regression test was green |
| Gradle or xcodebuild run denied at its permission prompt | The test command was not approved |
| An Edit denied or failed after Gate 2 | The patch was not fully applied |
| `fix-snapshot.js save` of the patch files refused | The patch target could not be snapshotted (<stderr line>) |
| `fix-snapshot.js mark` refused, after the test Write or the patch Edits | The written files could not be recorded, so Revert cannot remove them (<stderr line>) |

## Dry-run screen

Shown by `--dry-run`, interactive or not. Nothing is written and nothing runs.

````
<issue title> - <subtitle>
Fix plan (dry run) | <errorType> | Confidence <High|Medium> | [file:<path>:<line>]

| Item | Value |
| --- | --- |
| Module | `<module>` (`<moduleDir>`) |
| Test file | `<testFile>` (new) |
| Class | `<testClass>` |
| Framework | <framework> (<script|inferred>) |
| Mocking | <mocking> (<script|inferred>) |
| Command | `<command>` |
| Expected failure | `<expectedFailure>` |

<drift line, only when the file changed since the shipped build, has uncommitted edits at the crash line, or drift was not checked>

Regression test
```<kotlin|java>
<whole test file>
```

PROVISIONAL — red not yet observed
```diff
<unified diff of the patch>
```

Dry run: nothing written, no tests run.
````

- The test file's fence is `kotlin` for a `.kt` test and `java` for a `.java` test; `swift` for a `.swift` test (iOS).
- iOS plan table: the Android rows `Module`, `Class`, `Mocking` and the `Test file` suffix are replaced as below; the other rows stay. The drift line, the fenced test file, the patch and the end line are as on Android.

  | Item | Value |
  | --- | --- |
  | Target | `<testTarget>` in `<container>` |
  | Scheme | `<scheme>` |
  | Destination | `<destination>`, or from `testing.testCommand` when it sets its own `-destination`, or ``not available (<stderr line>)`` when the lookup failed in `--dry-run` |
  | Test file | `<testFile>` (new) |
  | Test id | `<testId>` |
  | Framework | <xctest|swift-testing> (<script|inferred>) |
  | Command | both commands as they will run, build first, one per line, each in backticks; `<bundle>` stays as written, since `next-bundle` gives each step its path right before it runs |
  | Expected failure | `swift-trap` |

- Plan refusal reasons, iOS (the `<reason>` of "Plan refused"; `testing-guide.md`, "iOS test stack" and "iOS test command"):
  - the test target `<testTarget>` is not a synchronized folder, so a new test file would not be compiled
  - the agent's project-structure gap, verbatim, when `scheme` or `testTarget` is `""`: `no scheme lists a test target for <appTarget>`, `scheme not determinable for <testTarget>`, `test target not determinable for <appTarget>`
  - testing.testCommand is not an xcodebuild command
  - testing.testCommand needs -project or -workspace and -scheme
  - testing.testCommand sets <flag>, which fix adds itself (`<flag>` is one of `-only-testing`, `-resultBundlePath`, or an action word)
- Drift line, by the agent's `drift` and gaps:
  - `changed: true` with a `headLine`: "`<path>` changed after the shipped build [commit:<hash7>]; the line is now <headLine>."
  - `changed: true` with `headLine: null`: "`<path>` [commit:<hash7>]: the crash line changed since the shipped build and could not be found at HEAD."
  - `changed: false` with the gap `working tree differs from the shipped build at line <L>`: "`<path>` has uncommitted edits at the crash line; the line is now <headLine>.", or, with `headLine: null`, "`<path>` has uncommitted edits at the crash line, and the crash line could not be found."
  - `changed: null` (`<to>` unknown, the drift check could not run, or its `git show` failed): "Drift not checked (<gap>).", with `<gap>` the agent's drift gap without its leading `drift not checked: ` (`boundary commit unknown`, `drift check failed: <reason>`), or `no reason given` when there is none.
- The patch touches only `<moduleDir>/src/main/`, at most 3 files. On iOS, at most 3 existing app source files (the fix skill's Rule 2).

## Gate 1 screen

````
<issue title> - <subtitle>
Fix plan | <errorType> | Confidence <High|Medium> | [file:<path>:<line>]

<plan table, as on the dry-run screen>

<drift line, as on the dry-run screen>

Regression test
```<kotlin|java>
<whole test file>
```

<gitignore line, only when `.crashpilot/.gitignore` exists without a `*` line>
````

Then the Gate 1 question. `<command>` is the exact command, `testCommand` verbatim when the config sets it.

Non-interactive run without `--dry-run`: the same screen, then the line "Pending: Gate 1 (no dialog in this run). Nothing written." in place of the question. End. No patch is drafted or shown.

## Red evidence line

After the red run, when the red checks in `testing-guide.md` ("Judging the verdict") all pass. Quote the matched case:

```
Red: `<case>` failed with `<type>: <message>`.
```

## Gate 2 screen

````
Red: `<case>` failed with `<type>: <message>`.
<line-not-checked line, only when red check 3 skipped its line test>

Patch
```diff
<unified diff of the patch>
```
````

- Line-not-checked line: "Line not checked: the code changed since the shipped build." when the agent's `drift.changed` is `true` or its gaps hold `working tree differs from the shipped build at line <L>`; "Line not checked: the drift check did not run." when `drift.changed` is `null`.

Then the Gate 2 question. Its question text starts with the dirty-target sentence of each dirty file and the unknown-target-state sentence of each file with `dirty: null`, in path order, then "Apply this patch to `<files>`?".

## Result screen

````
<issue title> - fixed, not committed
Red: `<case>` failed with `<type>: <message>`.
Green: `<case>` passed after the patch.
Suite: `<module>:<testTask>` <passed|skipped>

Patch
```diff
<unified diff of the patch, as applied>
```

Changed files
| File | Change |
| --- | --- |
| `<testFile>` | new regression test |
| `<path>` | patch (+<added> -<removed> lines) |

Not committed. Review with `git diff`.
````

- iOS: the Red line is the iOS red evidence line, the Green line names `<testId>` in place of `<case>`, and the Suite line is `Suite: `<testTarget>` <passed|skipped>`.

## Failure screen

````
<issue title> - fix stopped
Verdict: `<status>` | tests <n>, failures <n>, errors <n>, skipped <n>
<Runner>: <the one decisive output line, or "no output line">

Files touched so far
| File | State |
| --- | --- |
| `<path>` | <new|changed|unchanged> |
````

The second line depends on the cause:

| Cause | Second line |
| --- | --- |
| Gradle verdict (`not-run`, `stale`, `no-tests`, `red` after the patch) | Verdict: `<status>` \| tests <n>, failures <n>, errors <n>, skipped <n> |
| Bash timeout, test run | Verdict: none (the test command timed out after 10 minutes) |
| `test-verdict.js` exit 1 | Verdict: none (<its stderr line>) |
| iOS verdict (`not-run`, `no-tests`, `build-failed`, `crash-unreadable`, `red` after the patch) | Verdict: `<status>` |
| Build `unreadable` (iOS) | Verdict: none (the build result could not be read) |
| Bash timeout, build step (iOS) | Verdict: none (the build timed out after 10 minutes) |
| `xcode-verdict.js` exit non-zero | Verdict: none (<its stderr line>) |
| Suite failed | Suite: `<module>:<testTask>` failed; regression test green |
| Suite timed out | Suite: `<module>:<testTask>` timed out after 10 minutes; regression test green |
| Suite failed (iOS) | Suite: `<testTarget>` failed; regression test green |
| Suite timed out (iOS) | Suite: `<testTarget>` timed out after 10 minutes; regression test green |
| Suite's build step `build-failed`, `unreadable` or timed out (iOS) | Suite: `<testTarget>` not built (`<build-result status>`, or timed out after 10 minutes); regression test green |
| Gradle denied, Edit denied or failed, patch-file snapshot refused, `mark` refused | Verdict: none (<reason>) |

The line is `<Runner>: <line>`, with `<Runner>` `Gradle` or `xcodebuild`. For iOS, `xcode-verdict.js` gives no test counts, so the iOS rows print the status alone. The decisive line is `build-result`'s `firstError` after a build failure, else the verdict's first `failureMessages` entry, or "no output line" when the status has neither (`build-failed` from `verdict`, `crash-unreadable`, `not-run`, `no-tests`, an unreadable build, a timeout).

For a suite failure, the `<Runner>:` line names the failing classes (Gradle) or tests (xcodebuild).

Then the failure question.

- `Revert`: run `fix-snapshot.js restore`, then print "Reverted: restored <paths>; removed <paths>." (a part with no paths says "none"). Then, from `failed`:
  - the paths with the reason `changed outside CrashPilot`: "Kept <paths>: changed outside CrashPilot during the run, so Revert left them as they are."; a path whose `mark` was refused in this run gets "Kept <paths>: written by CrashPilot but not recorded, so Revert left them as they are." instead, since `restore` cannot tell it from an outside edit;
  - the paths with any other reason: "Revert failed for <paths>; the snapshot is kept in `.crashpilot/snapshots/<safe-id>/`.";
  - `restore` exits non-zero with no JSON: "Revert failed for <paths> (<stderr line>); …" with the paths saved in this run.

  Every other `restore` (after a not-red, after a denied test Write) prints the same lines in place of its end line when `failed` is not empty.
- `Keep changes`: print the "Files touched so far" table from `fix-snapshot.js status`, then "Not committed. Review with `git diff`.". When `status` exits non-zero, print "Status unavailable (<stderr line>); the snapshot is kept in `.crashpilot/snapshots/<safe-id>/`." in place of the table.

## RCA-only screen

Shown when the crash is not reproducible, or when the red run was not a red (`green`, or `red` for another reason: `testing-guide.md`, "Judging the verdict").

```
<issue title> - <subtitle>
No regression test | <errorType> | Confidence <High|Medium>

Why there is no fix
<1 or 2 sentences with citations: why it is not unit-reproducible, or what the red run showed>

Repro steps
1. <step> [crumb:<ISO time>]

Devices and OS
| Device | OS | Version | Event |
| --- | --- | --- | --- |
| <device> | Android <os> | <version> | [event:<id>] |

What to watch
- <check>

No files changed.
```

- The OS cell says `Android <os>` for an Android event and `iOS <os>` for an iOS event.
- After a not-red, "Why there is no fix" states the verdict: `green` before the patch, or the red check that failed (`testing-guide.md`, "Judging the verdict", checks 1 to 4) with the matched failure's `<type>: <message>`. The last line is "Test file removed; no other files changed.".
- What to watch: the issue's events on the next version, the breadcrumb or custom key before the crash, and the nearest check (instrumented test, StrictMode, manual repro).

## Example

Synthetic data (the rca example's crash, with a `found` mapping to `app/`; hashes are synthetic). Dry-run screen:

````
java.lang.IllegalStateException - Coupon expired before checkout completed
Fix plan (dry run) | FATAL | Confidence High | [file:app/src/main/java/com/example/crashpilot/checkout/CartViewModel.kt:142]

| Item | Value |
| --- | --- |
| Module | `:app` (`app`) |
| Test file | `app/src/test/java/com/example/crashpilot/checkout/CartViewModelExpiredCouponTest.kt` (new) |
| Class | `com.example.crashpilot.checkout.CartViewModelExpiredCouponTest` |
| Framework | junit4 (script) |
| Mocking | mockk (inferred) |
| Command | `./gradlew ':app:testDebugUnitTest' --tests 'com.example.crashpilot.checkout.CartViewModelExpiredCouponTest'` |
| Expected failure | `java.lang.IllegalStateException` |

Regression test
```kotlin
package com.example.crashpilot.checkout

import com.example.crashpilot.testing.MainDispatcherRule
import io.mockk.every
import io.mockk.mockk
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test

class CartViewModelExpiredCouponTest {
    @get:Rule
    val mainDispatcherRule = MainDispatcherRule()

    private val couponService = mockk<CouponService>()

    @Test
    fun `applyCoupon with an expired coupon shows the expired state`() {
        every { couponService.find("SPRING25") } returns Coupon(code = "SPRING25", expired = true)
        val viewModel = CartViewModel(couponService)

        viewModel.applyCoupon("SPRING25")

        assertEquals(CouponState.Expired, viewModel.couponState.value)
    }
}
```

PROVISIONAL — red not yet observed
```diff
--- a/app/src/main/java/com/example/crashpilot/checkout/CartViewModel.kt
+++ b/app/src/main/java/com/example/crashpilot/checkout/CartViewModel.kt
@@ -140,5 +140,8 @@ class CartViewModel(
     fun applyCoupon(code: String) {
         val coupon = couponService.find(code)
-        check(!coupon.expired) { "Coupon expired" }
+        if (coupon.expired) {
+            _couponState.value = CouponState.Expired
+            return
+        }
         _couponState.value = CouponState.Applied(coupon)
     }
```

Dry run: nothing written, no tests run.
````

In apply mode, the same plan leads to these lines:

```
Red: `applyCoupon with an expired coupon shows the expired state` failed with `java.lang.IllegalStateException: Coupon expired`.
Green: `applyCoupon with an expired coupon shows the expired state` passed after the patch.
```

When `CartViewModel.kt` held a local edit before the run, Gate 2 asks:

```
`app/src/main/java/com/example/crashpilot/checkout/CartViewModel.kt` has uncommitted changes; the patch goes on top of them. Apply this patch to `app/src/main/java/com/example/crashpilot/checkout/CartViewModel.kt`?
```
