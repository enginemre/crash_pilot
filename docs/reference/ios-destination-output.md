---
type: schema
doc_kind: reference
title: iOS destination output schema
description: Output, simulator pick order and exit codes of scripts/ios-destination.js, which picks the iPhone simulator that /crashpilot:fix passes to xcodebuild as -destination.
tags: [fix, ios, xcode, simulator, schema]
---

# iOS destination output schema

`node scripts/ios-destination.js` takes no arguments. It runs `xcrun simctl list devices available --json` with a 30 s timeout. On success it prints one line to stdout, `id=<UDID>`, which `/crashpilot:fix` uses as `-destination 'id=<UDID>'`.

Implemented in `scripts/ios-destination.js` and `scripts/lib/ios-destination.js`. The script writes nothing. It does not boot, create or erase a simulator.

## Pick order

Candidates are devices that meet all of these:

- available (`isAvailable: true`);
- have a string `udid`;
- have a name that starts with `iPhone`;
- are listed under an iOS runtime (a runtime id ending in `.iOS-<major>`, optionally followed by `-<minor>` and more parts).

They are ordered by four keys, in this order:

1. booted first (no boot wait);
2. then the highest iOS runtime version;
3. then the name;
4. then the UDID.

The last two keys only make the pick stable. The first candidate wins.

## Exit codes

| Exit code | Condition | stdout | stderr |
| --- | --- | --- | --- |
| 0 | A simulator was picked | `id=<UDID>` | empty |
| 1 | No candidate, including `simctl` output that parses but has no `devices` object | empty | `crashpilot-ios-destination: no available iPhone simulator` |
| 2 | `simctl` failed, timed out or printed text that is not JSON | empty | `crashpilot-ios-destination: could not list simulators with xcrun simctl` |
| 2 | Any argument given | empty | `crashpilot-ios-destination: usage: ios-destination.js (no arguments)` |

The stderr lines are fixed. They never carry `simctl` output or a host path.
