java.lang.IllegalStateException - Coupon expired before checkout completed
FATAL | SIGNAL_FRESH, SIGNAL_REGRESSED | first 4.11.0 (4110) | last 4.12.0 (4120)

Obfuscated trace — cannot map to code
`a.b.c.d` matches three consecutive one-letter segments [event:4e5f6a7b8c9d0e1f2a3b4c5d6e7f8091]. No file:line is guessed; root cause not determined.

Fix: upload the R8/ProGuard mapping file
- build.gradle.kts, in the minified build type: configure<CrashlyticsExtension> { mappingFileUploadEnabled = true } (import com.google.firebase.crashlytics.buildtools.gradle.CrashlyticsExtension)
- build.gradle: firebaseCrashlytics { mappingFileUploadEnabled true }
- or ./gradlew uploadCrashlyticsMappingFile<Variant> in the build that produced the shipped artifact
A mapping uploaded later does not deobfuscate events already ingested for 4.12.0 (4120); newer builds will.

Confidence: Low - obfuscated frame (three consecutive one-letter segments)
Next: run /crashpilot:doctor to check the symbol upload, then rerun rca on an event from a build with its mapping.
