# Platform rules

Per-platform rules for reading Crashlytics stack traces. The rca skill loads this after fetching the event. Frame fields (`file`, `line`, `symbol`, `library`, `owner`, `blamed`) are in `crashlytics-mcp.md`.

## Android

### Obfuscation guardrail

Run this check on the blamed exception's frames before naming any `file:line`. Any one signature means the trace is obfuscated or line-less:

| Signature | Example |
| --- | --- |
| Package or class segments of one or two letters | `a.b.c.d`, `com.example.crashpilot.x.a` |
| `SourceFile` or `Unknown Source` with no line | `at a.b.c.a(SourceFile)` |
| `<redacted>` (angle brackets) in a frame symbol or file | `at <redacted>` |
| The blamed frame has no `file` or no `line` | `blamed: true`, `line` missing |
| R8 synthetic lambda `$r8$lambda$` | `Foo$$ExternalSyntheticLambda0`, `$r8$lambda$x1y2z3` |

`<redacted>` is Crashlytics' own marker, not CrashPilot's `[REDACTED]` PII mask (`privacy.md`). A single `SourceFile` frame in a library (`library: true`) is not a signature; the blamed in-app frame decides.

When a signature fires:

1. Stop. Never guess or reconstruct a `file:line` from the obfuscated names.
2. Report the signature you saw and the Event ID. Confidence is Low at best; do not name a root cause from the code.
3. Give the symbol-upload fix. The exact snippets are in the doctor skill (Symbol upload row, Fixes): `mappingFileUploadEnabled = true` in the minified build type (Kotlin DSL: `configure<CrashlyticsExtension> { mappingFileUploadEnabled = true }`; Groovy: `firebaseCrashlytics { mappingFileUploadEnabled true }`), or manually `./gradlew uploadCrashlyticsMappingFile<Variant>` (for example `…ProdRelease`) in the build that produced the shipped artifact. Suggest `/crashpilot:doctor` to check the project.
4. A mapping uploaded later does not fix events already ingested for that build. Say so when the crashing version predates the fix; newer events deobfuscate.

Mixed traces: when only library or framework frames are obfuscated and the blamed in-app frame has `file` and `line`, continue.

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

### Choosing the frame to analyze

- `blameFrame` is a hint, not the answer. Crashlytics blames by its own heuristic.
- When `blameFrame` has `owner` or `library` of a library, framework or the SDK (`androidx.`, `android.`, `java.`, `kotlinx.`, `okhttp3.`, `retrofit2.`, `com.google.`): walk the blamed exception's frames from the top and take the first in-app frame (a package prefix under the app's `applicationId`). Say which frame you picked and why.
- No in-app frame in the trace: the fault is in library code driven by app state. Report the first app-owned call site if any exists in `threads`, otherwise "no in-app frame; root cause not locatable from this trace". Do not pick a library line as the fix site.
- Wrapped exceptions: use the innermost `Caused by` that has an in-app frame; the outermost is often only a wrapper.
- Frames past the `... frames omitted ...` marker are unavailable. Do not infer them.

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

## iOS — slice 4
