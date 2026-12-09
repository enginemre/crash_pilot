java.lang.NullPointerException - Attempt to invoke virtual method 'java.lang.String com.example.crashpilot.profile.Address.getCity()' on a null object reference
FATAL | SIGNAL_FRESH | first 4.12.0 (4120) | last 4.12.0 (4120)

Root cause
`ProfileViewModel.formatAddress` calls `Address.getCity()` on a null `Address` and the exception is uncaught, so it ends the process via `Handler.handleCallback` [event:b3d5f7091a2c4e6f8091a3b5c7d9e1f3].
The user had no address saved when the profile opened, and the crash came 12 ms after the header rendered [crumb:2025-10-30T08:21:09.000Z] [crumb:2025-10-30T08:21:15.590Z] [event:b3d5f7091a2c4e6f8091a3b5c7d9e1f3].
A second event on another device shows the same frame, message and `has_address: false` [event:c4e6a8102b3d4f70a192b4c6d8e0f2a4].

Evidence
| Claim | Evidence |
| --- | --- |
| Blamed frame is in-app, owner DEVELOPER, `ProfileViewModel.kt:64` | [event:b3d5f7091a2c4e6f8091a3b5c7d9e1f3] |
| Caller is a Compose lambda, `ProfileScreen.kt:41` | [event:b3d5f7091a2c4e6f8091a3b5c7d9e1f3] |
| Locate status `found`: one file maps the frame, line 64 is in range at 4.12.0 | [file:app/src/main/java/com/example/crashpilot/profile/ProfileViewModel.kt:64] |
| 2 of 2 sampled events share frame and message | [event:b3d5f7091a2c4e6f8091a3b5c7d9e1f3] [event:c4e6a8102b3d4f70a192b4c6d8e0f2a4] |

Candidate commits (tag range 4.11.0..4.12.0)
1. [commit:7a1c3e5] touches lines 58-70, file, module, names formatAddress (7), 2025-10-27, "Show city in profile header"
2. [commit:2d4f6a8] touches file and module (3), 2025-10-25, "Make Address optional in ProfileRepository"

Breadcrumbs
[crumb:2025-10-30T08:21:09.000Z] profile_opened { has_address: false }
[crumb:2025-10-30T08:21:15.590Z] profile_header_rendered { screen: profile }

Confidence: Medium - mapped frame, known tag boundary and a repeating trace; commits are ranked by heuristic and no diff is cited.
Next: Save the report, then run `/crashpilot:fix a7c3e91b5d2f4086b1e4c7a90d3f5b28`.
