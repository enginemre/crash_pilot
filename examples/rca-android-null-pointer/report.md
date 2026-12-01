# RCA a7c3e91b5d2f4086b1e4c7a90d3f5b28: java.lang.NullPointerException

## Issue
java.lang.NullPointerException - Attempt to invoke virtual method 'java.lang.String com.example.crashpilot.profile.Address.getCity()' on a null object reference. FATAL, SIGNAL_FRESH, state OPEN. First seen 4.12.0 (4120) at 2025-10-28T09:14:02.000Z, last seen 4.12.0 (4120) at 2025-10-30T08:21:15.602Z. https://console.firebase.google.com/project/crashpilot-synthetic/crashlytics/app/android:com.example.crashpilot/issues/a7c3e91b5d2f4086b1e4c7a90d3f5b28

## Sampled events
| Event ID | Time | Version | Device | OS |
| --- | --- | --- | --- | --- |
| b3d5f7091a2c4e6f8091a3b5c7d9e1f3 | 2025-10-30T08:21:15.602Z | 4.12.0 (4120) | Google Pixel 7 | Android 14 |
| c4e6a8102b3d4f70a192b4c6d8e0f2a4 | 2025-10-30T07:40:02.118Z | 4.12.0 (4120) | OnePlus CPH2449 | Android 14 |

## Root cause
`ProfileViewModel.formatAddress` calls `Address.getCity()` on a null `Address` and the exception is uncaught [event:b3d5f7091a2c4e6f8091a3b5c7d9e1f3]. The user had no address saved when the profile opened [crumb:2025-10-30T08:21:09.000Z] [event:b3d5f7091a2c4e6f8091a3b5c7d9e1f3]. A second event shows the same frame and message [event:c4e6a8102b3d4f70a192b4c6d8e0f2a4].

## Evidence
| Claim | Evidence |
| --- | --- |
| Blamed frame is in-app, owner DEVELOPER, `ProfileViewModel.kt:64` | [event:b3d5f7091a2c4e6f8091a3b5c7d9e1f3] |
| Locate status `found`, line 64 in range at 4.12.0 | [file:app/src/main/java/com/example/crashpilot/profile/ProfileViewModel.kt:64] |
| 2 of 2 sampled events share frame and message | [event:b3d5f7091a2c4e6f8091a3b5c7d9e1f3] [event:c4e6a8102b3d4f70a192b4c6d8e0f2a4] |

## Frames
Blamed exception (b3d5f7091a2c4e6f8091a3b5c7d9e1f3): `java.lang.NullPointerException: Attempt to invoke virtual method 'java.lang.String com.example.crashpilot.profile.Address.getCity()' on a null object reference`
| Frame | File:line | Owner | Chosen | Locate status | Mapped path |
| --- | --- | --- | --- | --- | --- |
| com.example.crashpilot.profile.ProfileViewModel.formatAddress | ProfileViewModel.kt:64 | DEVELOPER | chosen: first in-app frame, also the blamed frame | found | <repo>/app/src/main/java/com/example/crashpilot/profile/ProfileViewModel.kt |
| com.example.crashpilot.profile.ProfileScreenKt$ProfileScreen$1.invoke | ProfileScreen.kt:41 | DEVELOPER |  |  |  |
| android.os.Handler.handleCallback | Handler.java:958 | PLATFORM |  |  |  |

## Candidate commits
| Commit | Date | Author | Subject | Score | Rules fired | Path |
| --- | --- | --- | --- | --- | --- | --- |
| 7a1c3e5 | 2025-10-27 | dev-a | Show city in profile header | 7 | touches lines 58-70, file, module, names formatAddress | app/src/main/java/com/example/crashpilot/profile/ProfileViewModel.kt |
| 2d4f6a8 | 2025-10-25 | dev-b | Make Address optional in ProfileRepository | 3 | touches file and module | app/src/main/java/com/example/crashpilot/profile/ProfileViewModel.kt |

## Git commands run
| Command | Result summary |
| --- | --- |
| locate-frame.js . --symbol=com.example.crashpilot.profile.ProfileViewModel.formatAddress --file=ProfileViewModel.kt --line=64 | found, 1 path |
| release-boundary.js . 4.12.0 | boundary 9e8d7c6b5a4f3e2d1c0b9a8f7e6d5c4b3a291807 (toVersion, fromVersion) source tag, ref v4.12.0, notes none |

## Breadcrumb timeline
[crumb:2025-10-30T08:21:09.000Z] profile_opened { has_address: false }
[crumb:2025-10-30T08:21:15.590Z] profile_header_rendered { screen: profile }

## Confidence
Medium - mapped frame, known tag boundary and a repeating trace; commits are ranked by heuristic and no diff is cited.

## Limits
Crashlytics keeps the last 10 breadcrumbs; earlier steps are unknown. Two events were read. The commit list is a heuristic, not proof of cause.

## Next step
Save the report, then run `/crashpilot:fix a7c3e91b5d2f4086b1e4c7a90d3f5b28`.
