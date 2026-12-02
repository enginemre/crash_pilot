# Platform rules

Per-platform rules for reading Crashlytics stack traces. The rca skill loads this after fetching the event. Frame fields (`file`, `line`, `symbol`, `library`, `owner`, `blamed`) are in `crashlytics-mcp.md`.

## Android

### Choosing the frame to analyze

Do this first. The guardrail below runs on the frame you choose here.

- `blameFrame` is a hint, not the answer. Crashlytics blames by its own heuristic.
- In-app frame: a package under the app's `applicationId` or `namespace`, with any flavor or build-type suffix (for example `.debug`) stripped.
- Library or platform frame: a package under one of `android.`, `androidx.`, `java.`, `javax.`, `kotlin.`, `kotlinx.`, `dalvik.`, `com.android.`, `com.google.android.`, `sun.`, `libcore.`, `okhttp3.`, `retrofit2.`, `io.reactivex.`, unless it is under the app's own package (so an app id like `io.example.app` is still in-app). This is the only prefix list; the guardrail reuses it. Known limit: `scripts/locate-frame.js` takes no app package, so a frame under a listed prefix always comes back `not-in-app`, even when it is the app's own (an app package such as `com.android.example.demo`). Such an app's frames get no file mapping in this version.
- When `blameFrame` has `owner` or `library` of a library, framework or the SDK (see the library or platform frame list above): walk the blamed exception's frames from the top and take the first in-app frame. Say which frame you picked and why. A library frame without a line (`Native Method`, `SourceFile`) is skipped like any other library frame.
- No frame matches the app package: first evaluate the obfuscation signatures (below) on the blamed frame and the top frames that are not library or platform frames. A hit means the app's frames are renamed, so this is the obfuscation stop with the symbol-upload fix, not "not locatable". No hit: the fault is in library code driven by app state. Report the first app-owned call site if any exists in `threads`, otherwise "no in-app frame; root cause not locatable from this trace". Do not pick a library line as the fix site.
- Wrapped exceptions: use the innermost `Caused by` that has an in-app frame; the outermost is often only a wrapper.
- ANR (`errorType: ANR`): there is no exception. Choose the first in-app frame of the main thread in `threads`. The blamed frame is often `MessageQueue.nativePollOnce` or `Object.wait(Native Method)`; skip it.
- Frames past the `... frames omitted ...` marker are unavailable. Do not infer them.

### Obfuscation guardrail

Run this check on the chosen in-app frame (and its in-app neighbours). When no frame matches the app package, run it on the blamed frame and the top non-library frames, as described above. Never run it on library or platform frames (the list in the previous section); they are never evidence, even with `SourceFile`, `Native Method` or no line.

Stop signatures, on the frame being checked:

| Signature | Example |
| --- | --- |
| Obfuscated name pattern: three or more consecutive one-or-two-letter segments, or a one-letter class with a one-letter method | `a.b.c.d`, `com.example.crashpilot.x.a.b`, `a.b.c.a(…)` |
| `SourceFile` or `Unknown Source` with no line | `at a.b.c.a(SourceFile)` |
| `<redacted>` (angle brackets) in a frame symbol or file | `at <redacted>` |
| The frame being checked has no `file` or no `line` | `blamed: true`, `line` missing |

Supporting evidence only, never a stop on its own: `$r8$lambda$`, `$$ExternalSyntheticLambda`. D8/R8 desugaring emits them in deobfuscated traces too. Treat them as a stop only when the frame being checked also has no line or no readable name.

Real short segments are fine. Do not match:

- Real package segments: `android.os.Handler`, `java.io.File`, `io.ktor.client`, `com.example.crashpilot.ui.HomeFragment`, `….db.`, `….di.`, `….vm.`.
- Kotlin lambdas and inner classes with readable names: `HomeViewModel$load$1`, `Foo$1`, `Outer$Inner`.
- Two short segments inside a readable path, or a one-letter class with a readable method on a readable package.

`<redacted>` is Crashlytics' own marker, not CrashPilot's `[REDACTED]` PII mask (`privacy.md`).

When a signature fires:

1. Stop. Never guess or reconstruct a `file:line` from the obfuscated names.
2. Report the signature you saw and the Event ID. Confidence is Low at best; do not name a root cause from the code.
3. Give the symbol-upload fix. The exact snippets are in the doctor skill (Symbol upload row, Fixes): `mappingFileUploadEnabled = true` in the minified build type (Kotlin DSL: `configure<CrashlyticsExtension> { mappingFileUploadEnabled = true }`; Groovy: `firebaseCrashlytics { mappingFileUploadEnabled true }`), or manually `./gradlew uploadCrashlyticsMappingFile<Variant>` (for example `…ProdRelease`) in the build that produced the shipped artifact. Suggest `/crashpilot:doctor` to check the project.
4. A mapping uploaded later does not fix events already ingested for that build. Say so when the crashing version predates the fix; newer events deobfuscate.

Mixed traces: when only library or framework frames are obfuscated and the chosen in-app frame has `file` and `line`, continue.

### Frame naming

Map a frame to a source symbol, then to a file. Never invent the file when the name does not resolve.

| Frame shape | Meaning | Look for |
| --- | --- | --- |
| `Outer$Inner.method` | Nested or inner class `Inner` in `Outer` | `class Inner` inside `Outer.kt`/`Outer.java` |
| `Foo$method$1`, `Foo$bar$1$2` | Anonymous object or lambda inside `Foo.method` | The lambda or `object :` in that method |
| `Foo$$inlined$bar$1`, `$$inlined$` | Body of an inline function copied into the caller | The caller, and the inline function's body |
| `FooKt.bar` | Top-level function `bar` in `Foo.kt` | `fun bar` at file level, not a class `FooKt` |
| `Foo$bar$1.invokeSuspend` | Coroutine state machine for suspend `bar` or a launched lambda | The suspend function; the line is the resume point |
| `ComposableSingletons$FooKt.lambda-3$…` | Compose lambda hoisted out of `Foo.kt` | The `@Composable` lambda in `Foo.kt` |
| `Foo$Companion.bar` | Companion method | `companion object` in `Foo` |
| `Foo$WhenMappings` | Compiler-generated `when` table on an enum | The `when` on that enum; the real fault is the enum |

Lambda indexes and `lambda-N` are compiler-assigned: do not map the number to a position in the file.

### Crash classes and evidence

For each class: what the trace shows, and what to look for before concluding.

| Class | Evidence to collect |
| --- | --- |
| `IllegalStateException`, Fragment or lifecycle (`Can not perform this action after onSaveInstanceState`, `Fragment not attached`, `Activity has been destroyed`) | The in-app call site and the lifecycle callback it runs in. Async work (callback, coroutine, handler) finishing after `onStop` or `onDestroy`. Breadcrumbs for navigation or rotation just before the crash. |
| `IllegalStateException`, coroutine (`Job was cancelled`, `Flow was aborted`, `Already resumed`) | Who cancels the scope (`viewModelScope`, `lifecycleScope`, a manual `cancel()`). Whether `CancellationException` is caught and swallowed. A `launch` on a scope that is already cancelled. |
| `NullPointerException`, Kotlin `!!` (`NullPointerException` with no message in a Kotlin frame), Java NPE | The exact dereference at the in-app `file:line`. Where the value is assigned; platform-type values from Java or `findViewById`. Custom keys or breadcrumbs showing the state that left it null. |
| `UninitializedPropertyAccessException` (`lateinit property x has not been initialized`) | Where `x` is assigned, and the path that reads it first (lifecycle order, DI, process death restoring a screen without its setup). |
| `IndexOutOfBoundsException`, `ArrayIndexOutOfBoundsException` | The index and size in the message (`Index: 3, Size: 3`). The code that computes the index. Whether the list is mutated by another thread or by an async update. |
| `ConcurrentModificationException` | The collection and the iteration site. Every writer to it. The threads involved (`threads`). Almost always a data race: needs the writer, not just the reader. |
| `NetworkOnMainThreadException` | The in-app call chain from the main thread to the network call. Usually a plain code defect with a deterministic trace. Check `StrictMode` use. |
| `WindowManager$BadTokenException`, `Unable to add window` | The dialog, popup or toast shown, and the Activity state when it was shown (finishing, destroyed, backgrounded). Async result showing UI after the host is gone. |
| `TransactionTooLargeException` | What is put into a `Bundle`, `Intent` extras or `onSaveInstanceState`. Size of the payload (the message may give it). Large lists, bitmaps or serialised models passed between components. |
| ANR (`errorType: ANR`) | Not an exception. Read the main-thread frames in `threads`: what the main thread is blocked on (lock, `Binder`, I/O, `SharedPreferences.apply` waits, `runBlocking`). Which other thread holds the lock. No exception message exists; do not invent one. |
| OOM (`OutOfMemoryError`) | `memory` (free and total), `processState`, `device` RAM. Stack shows the allocation that failed, not the leak. Look for bitmap, cache or list growth in breadcrumbs and for a repeated trend across events. |

### Usually not unit-reproducible

These depend on timing, device state or the OS, so a unit test rarely reproduces them. The fix skill (slice 3) proposes a test only when it can state what would fail; otherwise it says "not unit-reproducible" and names the nearest check (instrumented test, StrictMode, manual repro):

- ANR
- OOM
- `TransactionTooLargeException`
- `BadTokenException`
- `ConcurrentModificationException` (race; a deterministic single-thread reproduction is only valid when the trace shows a same-thread modification in the loop)
- Fragment or lifecycle `IllegalStateException` (needs Activity or Fragment state; Robolectric can sometimes drive it)
- Coroutine cancellation `IllegalStateException`

Usually unit-reproducible:

- `NullPointerException`, `!!`, `UninitializedPropertyAccessException`, `IndexOutOfBoundsException` when the input that triggers them is visible in the trace, message or custom keys
- `NetworkOnMainThreadException` (a test asserting the call runs on an injected IO dispatcher)

## iOS

Event shape (YAML text, no `exceptions`, `threads` text form) is in `crashlytics-mcp.md`. The issue title is `[<BINARY>] <File>.swift - <symbol>` and the `subtitle` is the signal or exception (see Crash kind). Example values: binary `DemoShop`, bundle `com.example.crashpilot`.

### Choosing the frame to analyze (iOS)

The Missing-dSYM guardrail below runs first, on the sampled event; this choice follows it.

- Only `blameFrame` carries `library` and `owner`. `threads` and `errors` frames are text: `at <symbol> (<file>:<line>)`, or a bare `at <symbol>`.
- `[<BINARY>]` in the issue title and `blameFrame.library` name the app binary. They are evidence for the Evidence row, not a file mapping.
- Candidate 1 is `blameFrame`, when `owner: DEVELOPER`, it has `file` and `line`, and `file` is not `<compiler-generated>`.
- Then walk the crashed thread from the top (`Thread:  (crashed)` in `threads`; for `errorType: NON_FATAL`, the `errors` text). Skip frames with no `(<file>:<line>)`, `<compiler-generated>` frames (the line after it is a bogus big number), and frames whose symbol starts with:
  - `Swift runtime failure:`;
  - Swift stdlib and runtime: `_assertionFailure`, `swift_`, `libswift`;
  - compiler glue: `thunk for`, `partial apply for`, `protocol witness for`;
  - throw machinery: `__exceptionPreprocess`, `objc_exception_throw`, `-[NSObject(NSObject) doesNotRecognizeSelector:]`, `___forwarding___`, `_CF_forwarding_prep_0`;
  - system symbols: `-[UI…`, `CF…`, `_dispatch_…`, `UIApplicationMain`.
- Skip a thread frame identical to a tried `blameFrame` (nothing is skipped when `blameFrame` was not a candidate). The remaining frames are candidates, in order.
- A candidate is in-app only when `locate-frame.js` maps it (`found` or `ambiguous`). The locator skips `Pods`, `Carthage`, `SourcePackages`, `.build`, `DerivedData` and `build`, so a dependency frame that has a file (`ObserveOn.swift:198`) comes back `not-found`.
- At most 3 `locate-frame.js` calls in total, `blameFrame` included. The first `found` or `ambiguous` is the chosen frame.
- `weak-match` is never chosen: keep walking, and record its paths as "unconfirmed" in the Evidence.
- No candidate maps: the locate status is the last status a `locate-frame.js` call returned (`not-found`, `weak-match` or `not-in-app`), or `not-in-app` when no call ran. The result is "no in-app frame maps to a local file; root cause not locatable from this trace". A frame may be named by its symbol only, marked unmapped, never with a `file:line`. Do not pick a library line as the fix site.
- Frames after `... frames omitted ...` do not exist. Do not infer them.

### Missing-dSYM guardrail

Check it before any frame is chosen: signature 1 on the `blameFrame`, signature 2 on the `blameFrame` and the crashed thread text, signature 3 on the crashed thread text. A frame mapped later never cancels a stop that a signature raised. Stop signatures:

| Signature | Example |
| --- | --- |
| 1. `blameFrame` with `owner: DEVELOPER` and no `file`, or with a raw-address (`0x` + hex) or `<redacted>` symbol | `owner: DEVELOPER`, `file` missing; `symbol: 0x000000010a3b4c5d` |
| 2. No `blameFrame`, or an unsymbolicated one (no symbol, a raw-address or `<redacted>` symbol, or `owner: DEVELOPER` with no `file`), and a crashed thread with no frame that has a `(<file>:<line>)` outside `<compiler-generated>`. Never when the `blameFrame` has a `file` | no `blameFrame`, and every frame is bare or `<compiler-generated>` |
| 3. A crashed-thread frame whose symbol is a raw address (`0x` + hex) or `<redacted>`, or a bare `at` with nothing after it, above the first frame that has a `(<file>:<line>)` whose file is not `<compiler-generated>` (anywhere in the thread when no such frame exists). It is an unsymbolicated app frame, decided from the thread text before any `locate-frame.js` call | `at 0x000000010a3b4c5d`, `at <redacted>`, `at` |

Never a stop on its own: `<compiler-generated>` frames, `thunk for`, `partial apply for`, `protocol witness for`, `closure #N in …` without a file. They are compiler glue; keep walking. Also never a stop on its own (signature 3 still applies): a `blameFrame` with a `file` and no `line`, such as `at main (AppDelegate.swift)` (symbolicated; it is only not candidate 1); a named system `blameFrame` with no `file`; a crashed thread with no `(<file>:<line>)` frame under a symbolicated `blameFrame` (`EXC_BAD_ACCESS` in `objc_msgSend`, an NSException raised inside UIKit, an app frame past the frame cut).

No signature fires and no candidate maps: not a stop. The "no in-app frame maps to a local file" result in the frame choice applies, with Confidence Low, and the run goes on (rca step 7), as on Android when no in-app frame exists.

When a signature fires:

1. Stop. Never guess or reconstruct a `file:line`.
2. Report the signature you saw and the Event ID. Confidence is Low at best; do not name a root cause from the code.
3. Give the symbol-upload fix. The exact snippets are in the doctor skill (iOS symbol upload): `DEBUG_INFORMATION_FORMAT = dwarf-with-dsym` in every shipped configuration, plus the Crashlytics Run Script as the target's last build phase: `"${BUILD_DIR%/Build/*}/SourcePackages/checkouts/firebase-ios-sdk/Crashlytics/run"` (SwiftPM) or `"${PODS_ROOT}/FirebaseCrashlytics/run"` (CocoaPods). Or upload manually: `upload-symbols -gsp <GoogleService-Info.plist> -p ios <dSYMs>`. Suggest `/crashpilot:doctor` to check the project.
4. A later upload does not re-symbolicate events already ingested. Say so when the crashing version predates the fix; newer events symbolicate.

### Frame naming (Swift and Objective-C)

Map a frame to a source symbol, then to a file. Never invent the file when the name does not resolve.

| Frame shape | Meaning | Look for |
| --- | --- | --- |
| `Type.method(_:label:)` | Method of `Type` | `class`, `struct`, `enum`, `actor` or `extension Type`; the file may be `Type+Feature.swift` |
| `closure #N in Type.method()` | Closure inside that method | The closure in that method; `N` is compiler-assigned, do not map it to a position |
| `specialized …`, `merged …` | Compiler copy of a generic or merged function | The generic or original function |
| `thunk for …`, `partial apply for …`, `protocol witness for …` | Compiler glue | Never the fault; use the frame it calls or the caller |
| `-[Type selector:]`, `+[Type selector]` | Objective-C instance or class method | `@implementation Type`; a category `Type(Category)` is in `Type+Category.m` |
| `App.Type.method` | Module-prefixed symbol | Match the trailing `Type.method` |

### Crash kind

Read the issue `subtitle`. It is the signal, or for an uncaught Objective-C exception the exception name and reason.

| Subtitle | Kind |
| --- | --- |
| `SIGTRAP`, `EXC_BREAKPOINT`, `SIGILL`, `EXC_BAD_INSTRUCTION` | Swift runtime trap: force unwrap of nil, `as!`, `try!`, index out of range, arithmetic overflow, `fatalError`, `preconditionFailure`. The message is not in the event; do not invent one. |
| `SIGSEGV`, `SIGBUS`, `EXC_BAD_ACCESS` | Invalid memory access |
| `SIGABRT` | Abort, often an uncaught NSException |
| Starts with an identifier ending in `Exception` (`NSInvalidArgumentException …`) | Uncaught NSException: name, then reason |
| Anything else | Kind unknown; quote the subtitle |

The report's `Blamed exception (<eventId>)` line uses the signal for a signal subtitle and `<ExceptionName>: <reason>` for an exception subtitle (`rca-template.md`).

### Crash classes and evidence (iOS)

| Class | Evidence to collect |
| --- | --- |
| Swift trap (`SIGTRAP`, `EXC_BREAKPOINT`) | The mapped line: look for `!`, `as!`, `try!`, subscripts, `fatalError` or `precondition`, and the guard that leads there. Where the value comes from. Custom keys or breadcrumbs showing the input. |
| `EXC_BAD_ACCESS` | `unowned` or `unsafe` references, objects used after deallocation, and the threads involved (`threads`). Almost always lifetime or a race: needs the owner and the user, not just the crash line. |
| NSException, unrecognized selector (`NSInvalidArgumentException`) | The receiver's type at the call site, Objective-C bridging, `performSelector`. |
| `NSInternalInconsistencyException` | `UITableView` or `UICollectionView` batch updates, data source counts, UIKit used off the main thread. |
| `NSRangeException` | The array index and count in the reason, and the code that computes the index. |
| UIKit from a background thread | `threads` and the `DispatchQueue` that runs the call; breadcrumbs for the screen. |

### Usually not unit-reproducible (iOS)

These depend on timing, device state or the OS. The fix skill proposes a test only when it can state what would fail; otherwise it says "not unit-reproducible" and names the nearest check (UI test, Thread Sanitizer, manual repro):

- `EXC_BAD_ACCESS` races
- UIKit view-hierarchy or lifecycle crashes
- `NSInternalInconsistencyException` from batch updates
- watchdog terminations

Usually unit-reproducible: force unwrap of nil, index out of range, `as!`, `fatalError` or `precondition`, when the triggering input is visible in the trace, breadcrumbs or the mapped code.
