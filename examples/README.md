# Examples

What CrashPilot prints, built from the bundled synthetic fixtures in `../fixtures/`. They are **illustrative and hand-written to the templates, not captured from a live run**. Authors, commit hashes and repo history are invented. A test (`tests/examples.test.js`) checks every event id, breadcrumb timestamp and header field against the fixtures, so they cannot drift from them.

| Example | Shows |
| --- | --- |
| `rca-android-null-pointer/screen.md` | The compact RCA the `rca` skill prints (`/crashpilot:rca --fixture android-null-pointer`, run in a project that contains the class). |
| `rca-android-null-pointer/report.md` | The full report saved under `.crashpilot/reports/<issue>.md` after the user chooses Save. `/crashpilot:fix` reads it. |
| `rca-android-obfuscated/screen.md` | The stop screen for an obfuscated trace (`--fixture android-obfuscated`). No file or line is guessed. |
| `triage/` | `input.json` is the data the `triage` skill builds. `rows.json` is the **real output** of `node scripts/triage-score.js examples/triage/input.json`. `table.md` is the table printed from those rows. |

Not included: a `fix` session. It is interactive (two dialogs and a real test run), so a static file would show nothing true about it.
