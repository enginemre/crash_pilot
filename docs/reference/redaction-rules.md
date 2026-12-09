---
type: rules
doc_kind: reference
title: Redaction rules
description: Exact PII masking rules, exemptions, replacement token and hook input/output shape used by the CrashPilot redaction core.
tags: [redaction, pii, security, rules]
---

# Redaction rules

Implemented in `scripts/lib/redact-rules.js` (data) and `scripts/lib/redact-core.js` (walkers).

## Replacement token

Every masked value becomes exactly `[REDACTED]`.

## Entry points

- `redactText(text)` returns `{ text, count }`. It processes the text line by line.
- `redactValue(value)` returns `{ value, count }`. It walks arrays and objects, keeps every key and array length, and leaves non-string values untouched unless a key rule applies. It accepts JSON values only: a `Date` or `Map` comes back as `{}`, and a cyclic object throws `RangeError`, which the hook withholds.
- A string whose trimmed form starts with `{` or `[` and parses as a JSON object or array is redacted structurally and re-serialised with `JSON.stringify`. If nothing in it is masked, the original string is returned unchanged. When masked values are present, re-serialisation rounds integers above 2^53.

## Value rules

Applied in this order to every line:

1. JWT: `eyJ…​.eyJ…​.…`.
2. `Bearer <token>`: token of 8 or more characters containing a digit.
3. `Basic <base64>`: 8 or more base64 characters containing a lowercase letter followed later by an uppercase letter, digit, `+` or `/`. A camel-case class name such as `Basic AuthInterceptor` is kept: two or more capitalised words with an optional trailing digit, no `+`, `/` or `=`, that also decode without a `:`. A `user:pass` credential always decodes with a `:`, so it is masked even when it looks like a class name.
4. Google API key: `AIza` followed by 35 characters of `[0-9A-Za-z_-]`.
5. AWS access key: `AKIA` followed by 16 characters of `[0-9A-Z]`.
6. Email address. A retina asset name, `@<n>x.png`, `.jpg`, `.jpeg` or `.pdf` at the end of the match (`icon@2x.png`), is not an email.
7. Card number: `4-4-4-4` digit groups or the `4-6-5` grouping, separated by single spaces or single hyphens, or contiguous digits: 13-19 starting with `3`-`6`, or 16 starting with `2221`-`2720` (Mastercard 2-series). The digits must pass the Luhn check. A contiguous card may also be glued to the text before it with `_`, or with `-` after a letter or digit, so `4.12.0_4111111111111111`, `x_4111111111111111` and `4.12.0-4111111111111111` lose the card. A `-` with no letter or digit before it is a sign, so `-4111111111111111` is kept. Crashlytics event ids are evidence and are exempt: the card rule skips a 19-digit value after an `eventId` key (inline, quoted, the body of an `eventId: |` block scalar, or an `eventId` string in object input) and exactly 19 digits (not followed by another digit) after `/events/<hex>_` anywhere in the text, hex = `[0-9A-Fa-f]`, 1-64 characters: in an event resource name (`events/<hex>_6931198402236651907`) and equally in any other text, such as a breadcrumb URL (`https://api.example.com/events/abc_6931198402236651907`). Any other card match is still masked when it passes the Luhn check, including a 19-digit run under another key (`note: 6931198402236651907`) and a card of another length or after a non-hex name in a URL (`/events/x_4111111111111111`).
8. IPv6: the full 8-group form, or a compressed form that contains `::` and at least one digit within its first 39 characters.
9. IPv4: each octet 0-255, not adjacent to `[\w.-]`, so `/192.168.1.24`, `host:192.168.1.24` and `http://192.168.1.24:8080` are masked.
10. International phone: a leading `+` and 7-15 digits, with spaces, parentheses, `-` and `.` as separators. A `+` directly after `tel:` also starts a match.
11. Grouped phone: a first group of 2-5 digits followed by 1-4 groups of 2-8 digits, joined by a single space, `-` or `.`, totalling 10-15 digits. A leading `YYYY-MM-DD` is never matched.

Not a rule: a generic "long secret-like token" pattern (for example 32 or more mixed-case letters and digits). It would also match Swift-mangled symbols, camel-case class names with digits, and hashes in stack frames and build metadata, which are evidence. Secrets are caught by key (any key ending in `token`, containing `secret` or `password`, and the other names below) and by the shape rules 1-5.

## Exemptions

- Under a key that matches `/version/i`, the card, IPv4 and both phone rules skip a match only when it lies wholly inside a version token. A match that starts inside a token and runs past it is masked, so `appVersion: 44 20 7946 0958` and `appVersion: 4111 1111 1111 1111` lose the number.
  - A version token contains a dot: a number such as `4.12.0.1` or `v10.0.0.2`, optionally quoted, with optional letters and pre-release or build parts (`4.12.0-beta1`, `2.0.0+build.7`). `appVersion: 4111111111111111` has no dot, so the card is masked. A `-` or `_` part never starts with a contiguous card prefix (13 digits starting with `3`-`6`, or 16 starting with `22`-`27`), so in `4.12.0_4111111111111111` the card is not part of the token; `4.12.0-20251030065648` is one token.
  - A token directly followed by `+` and a digit is not exempt. An IPv4-shaped token there is masked first, so an international phone glued to it with `+` is masked too (`webview_version: Chrome/120.0.0.0+020-7946-0958`, `{ appVersion: '10.0.0.2+378282246310005 x' }`).
  - A name may come first: `Chrome/120.0.0.0` and `okhttp/4.12.0` with a slash, `Android 14` and `iOS 17.5.1` with one space. After a space the number may have no dot, but it has at most 9 digits and is not shaped like an IPv4 address.
  - A parenthesised build is part of the token only when it is 1-9 digits, as in `4.12.0 (4120)`. `4.12.0 (4111111111111111)` and `Android 14 (10.1.2.3)` keep the version and mask the parentheses.
  - The token at the start of the value is exempt, and so are the further items of a comma list of versions (`4.12.0, 4.13.0`, `Chrome/120.0.0.0, Chrome/121.0.0.0`). A list item shaped like an IPv4 address or a grouped phone number is not, and every item of a `[…]` list counts as a list item.
  - A dotted number that the grouped-phone rule matches, such as `06.12.34.56.78`, is exempt only as a bare token after a version key in text (`appVersion: 06.12.34.56.78`) or as a whole object string. After a name, as a list item, or followed by more text in an object string it is masked, so `appVersion: Mobile 06.12.34.56.78` loses the number.
  - Everything else in the value gets every rule, so in `{ app_version: 4.12.0, note: paid, card 4111111111111111 }` the card is masked and in `displayVersion: 10.0.0.2 (4120, arm64)` nothing is.
  - In object input, a string under a version key is treated the same way from its start: `4.12.0.1 (release build)` is kept, and `4.12.0, card 4111111111111111` loses the card. Only the first line of a multi-line string starts with a token.
- A bare digit run without `+` is never a phone number.
- Epoch timestamps in milliseconds, microseconds or nanoseconds start with `1`, so the card rule never matches them. Compact timestamps such as `20251030065648` start with `20`, outside the `2221`-`2720` range, so they are kept even when they pass the Luhn check.
- Timestamps, `file:line` references, stack frames and issue and event IDs are not matched by any value rule.

## Limits

- A four-part version outside a version key, such as a breadcrumb `from: 4.12.0.1`, is masked as IPv4 (Ruling 8).
- Under a version key, an IPv4-shaped token at the start of the value is kept (`appVersion: 10.1.2.3`, `webview_version: Chrome/10.1.2.3`), because it cannot be told apart from a four-part version. A `Name/a.b.c.d` item of a comma list is kept in any position, as in `app_version: 4.12.0, Chrome/10.1.2.3` and `versions: [Chrome/10.1.2.3]` (Ruling 49). An IPv4-shaped list item is masked, so the text `versions: [4.12.0.1, 4.13.0.2]` loses both versions (Ruling 46, privacy first). A calendar version with ten or more digits, such as `2024.11.15.10`, is likewise masked as a grouped phone number when it is a list item, follows a name, or starts an object string that goes on.
- A build part of 13 or more digits that starts with `3`-`6` ends the version token (it reads as a card), so a following `Name/a.b.c.d` list item loses its version exemption (Ruling 57).
- A version token glued to `+` and a digit loses its exemption, so an IPv4-shaped token there is masked: `version: 1.2.3.4+20130313` is masked whole (the `+20130313` build reads as a phone number), and `Chrome/120.0.0.0+020-7946-0958` keeps only `Chrome/`. The same holds after a quote or a build part (`"4.12.0.1"+…`, `4.12.0.1+b4111-…+44 …`), and for a calendar version (`2024.11.15.10+…` loses `2024.11.15.10`). The version is lost even when nothing after the `+` is masked, as with a card (below). An international phone that follows can take a parenthesised build with it: `Chrome/10.1.2.3+06.12.34.56.78 (4120, arm64)` keeps only `, arm64)`.
- A calendar version glued to a card, as in the object string `2024.11.15.10-4111111111111111`, is masked whole: the card is not part of the token, so the token is followed by more text (see the calendar version above).
- These glued forms are not masked:
  - a grouped card after `-` or `_` (`4.12.0-4111-1111-1111-1111`, `x-4111-1111-1111-1111`; in `x_4111 1111 1111 1111` only the last 12 digits are masked, as a grouped phone);
  - a grouped phone after `-` or `_` (`4.12.0_020 7946 0958`, `4.12.0-020 7946 0958`), and under a version key also one joined by `-` or `.` inside a build part (`4.12.0_020-7946-0958`, `4.12.0_06.12.34.56.78`);
  - a phone after `+` and a version that is not IPv4-shaped (`version: 4.12.0+020-7946-0958`, `version: 2024.11.15.10+5500 000000 00004`), because the international phone rule cannot start after a digit;
  - a card after `+`, whatever comes before it (`17.5.1+5555555555554444`, `osVersion: 10.0.0.2+4111-1111-1111-1111`, `note: x+4111111111111111`), because the card rule never starts after `+`.

  Admitting `_` or `-` as a boundary for grouped forms lets a rejected match that starts inside a longer digit sequence consume the start of the next number. In the fuzz this kept cards and phones that are masked today.
- In `4.12.0_+44 20 7946 0958` only the country code `+44` is left, because the international phone rule does not start after `_`.
- A contiguous 13-19-digit run after `_`, or after `-` that follows a letter or digit, is masked as a card when it starts with `3`-`6` and passes the Luhn check, even when it is an identifier (`order-4111111111111111`). This is the same cost as the card rule's own (Ruling 41).
- A run of 10-15 digits in space-separated groups, such as `pid 12345 67890 4321`, is masked as a grouped phone number. The rule is not narrowed, because such runs are indistinguishable from phone numbers.
- A contiguous 13-19-digit number starting with `3`-`6` that passes the Luhn check is masked as a card number, even when it is a build number or other identifier.
- Inside `{ … }`, a comma tail of a sensitive value that is itself shaped `key: value`, such as `Floor: 3` in `{ address: Flat 2, Floor: 3 }`, is kept (with any brackets inside it). A later non-sensitive value that contains a comma is masked with the sensitive one, so `{ email: a@b.co, stack: at A(A.kt:1), at B(B.kt:2) }` loses both frames. A `{ … }` that never closes on its line, or whose `}` also closes a stray `[`, masks from a sensitive key to its end (see [Key rules in text](#key-rules-in-text)).
- Inline-flow `user: { id: … }` is not handled; only the block-style `user:` form that `firebase-tools` emits is (Ruling 5). JSON and object input are covered by the key rules in objects.

## Sensitive keys

A key is split into tokens on `_`, `-`, `.`, whitespace and camelCase boundaries. It is sensitive when its token sequence ends with one of these names. A name elsewhere in the key does not count, so `phone_model`, `email_verified` and `auth_token_expiry` are not sensitive while `userEmail` and `refreshToken` are:

- `email`, `e_mail`, `email_address`
- `phone`, `phone_number`, `msisdn`
- `client_secret`
- `auth_token`, `authorization`, `auth_header`, `access_token`, `refresh_token`, `id_token`, `api_key`
- `ssn`, `iban`, `card_number`, `cvv`
- `home_address`, `ip_address`, `street_address`, `shipping_address`, `billing_address`, `delivery_address`, `postal_address`, `mailing_address`
- `first_name`, `last_name`, `full_name`, `user_name`, `username`, `surname`
- `user_id`, `cookie` (so also `set_cookie` and `Set-Cookie`)
- `birth_date`, `dob`

A key that is exactly `address` (one token) is sensitive unless its value is a memory address: an optionally quoted decimal number or `0x` hex number, such as a blamed frame's `address: 4371234567`. A bare `address` suffix is not a rule, so `crashAddress` stays.

A key is also sensitive when its last token is `token` (`fcmToken`, `pushToken`, `session_token`), or when its tokens contain `password`, `passwd`, `secret` or `private_key` anywhere (`password_confirmation`, `secretKey`, `private_key`). There is no substring matching, so `name`, `id`, `user_tier`, `auth_state`, `authProvider`, `isAuthenticated`, `crashAddress`, `address_book_count`, `cookie_consent`, `userIdHash` and `tokenizer_state` are not sensitive.

## Identifier keys

`installationUuid`, `sessionId`, `crashlyticsSessionId` and `firebaseInstallationId`. Matching uses the same tokenisation, so `session_id` and `crashlytics_session_id` also match.

The session ID also appears inside event resource names, as `events/<sessionId>_<eventId>` in an event's `name` and an issue's `sampleEvent`. Those names are not masked: `crashlytics_batch_get_events` takes them exactly as the issue returned them.

## Key rules in text

- On a `key: value` or `key=value` pair, on a line or inside `{ … }` breadcrumb parameters, a sensitive or identifier key has its value replaced. Inside `{ … }` the value ends at a comma of its own bracket level only when every later segment up to the closing bracket is itself `<key>: …` (or `<key>= …`; the key may be quoted, as in inline JSON `,"frame":`). Otherwise it runs to the closing `}` or `]` of its level, or to the end of the line when that bracket never closes. No comma is trusted in a level that never closes on its line, in a `[` level that a `}` closes, or in the `{` level whose `}` closes such a `[`, because the stray bracket may hide the value's own commas (`{ address: Flat 2, Floor: 3 [x, 12 Baker St }`, `{ items: [ address: Flat 2, Floor: 3 [x, 12 Baker St }`). So `{ full_name: Jane Example, Esq, method: password }` keeps `method: password` and masks the whole name, `{ address: Flat 2, Floor: 3, 12 Baker St }` masks everything up to `}`, and in `{"email":"a@b.co","frames":[{"f":"A.kt:1"},{"f":"B.kt:2"}]}` the commas inside `[…]` do not count, so the frames are kept. A later non-sensitive value that contains a comma is masked with the sensitive one, because it cannot be told apart from a comma inside the sensitive value: `{ email: a@b.co, stack: at A(A.kt:1), at B(B.kt:2) }` loses both frames. A pair-shaped tail inside the sensitive value, such as `Floor: 3` in `{ address: Flat 2, Floor: 3 }`, is kept for the same reason. On a plain line it runs to the end of the line, so `home_address: 221B Baker St, London` is fully masked.
- When a sensitive or identifier key's value is a YAML block header, the header is kept and every following line indented deeper than the key is replaced with `[REDACTED]` (indentation kept). A block header is `|` or `>` followed by an optional indentation digit (1-9) and chomping sign (`+` or `-`) in either order: `|`, `|-`, `>+`, `|2-`, `|-2`. `firebase-tools` emits `|2-` when a value starts with spaces. Blank lines pass through, and the block ends at the first non-blank line that is not indented deeper than the key. For a list item (`- token: |`) the key's indentation includes the `- ` markers, so the sibling key `other:` on the next item line ends the block.
- A `user:` line (optionally followed by a block header) followed by an indented `id: <value>` line has that `id` value replaced. Only an `id` at the first indentation level of the block is replaced. When the `id` value is itself a block header, its body is masked like a sensitive key's block.
- Pair scanning, the braced-value terminator, the card rule and the `Basic` rule run in time linear in the line length; the braced-value terminator is computed for the whole line in one pass. Measured on Node 26 for the worst shapes in the tests (colon-hex runs, whitespace-padded or unclosed braces, inline JSON, key pairs followed by a non-pair tail, nested brackets, long digit runs, a long `Basic` token): under 0.5 s per MB of long lines. Short lines cost more per MB because each line is set up separately: about 0.35 s per MiB for one-character lines and 0.15 s per MiB for short `key: value` lines; blank lines are skipped. The bracket layout is built once per line, and only for a line that has a key pair. Linear time does not bound arbitrarily large output; the hook's time budget does (see [Fail-closed behaviour](#fail-closed-behaviour)).

## Key rules in objects

- A non-empty value whose key is sensitive or an identifier key is replaced, whatever its type. An `address` key follows the memory-address exemption above.
- `id` is replaced only when the parent key is `user`.

## Report saving

Persist-time layer, implemented in `scripts/save-report.js`. The hook redacts what the model reads. This layer redacts what the rca skill writes, so a model-composed report cannot carry a value the hook missed or one the model recalled from elsewhere.

- Interface: `saveReport(root, issueId, markdown)` returns `{ path, redactions }`. The CLI is `node scripts/save-report.js <root> <issueId> < report.md` and prints that JSON. It exits 1, writing nothing, on a missing argument, a `root` that is not an existing directory, an empty or whitespace-only stdin, an empty issue id after sanitizing, or stdin above the hook's read cap.
- Redaction: the whole markdown goes through `redactText` once, before any directory is created. The same rules, exemptions and limits apply. The RCA citation forms `[commit:abc1234]`, `[file:<path>:<line>]`, `[event:<32 hex>]` and `[crumb:<ISO timestamp>]` and a version such as `4.12.0 (4120)` are not matched by any rule; a test pins them.
- Target: `<root>/.crashpilot/reports/<id>.md`. The id is untrusted, so every character outside `[A-Za-z0-9._-]` becomes `_`, leading dots are removed, and the result is cut to 100 characters. An id that is empty afterwards (`''`, `..`) is rejected.
- Directories: created with `mkdirSync` one level at a time, and only under an existing root. An existing `.crashpilot` or `reports` that resolves outside the root (a symlink) stops the write.
- Self-ignoring directory: `.crashpilot/.gitignore` with the single line `*` is created only when missing, matching the doctor skill. An existing file is kept as it is. The project's own `.gitignore` is never read or written.
- Overwrite: an existing report with the same id is replaced. The text goes to a temporary file that is renamed over the target, so a symlink at the target is replaced, never written through.

## Hook input/output shape

Implemented in `scripts/redact-hook.js`. `hooks/hooks.json` registers `scripts/redact-hook-cli.js` as a `PostToolUse` hook limited to Crashlytics MCP tools. The CLI entry has no main-module check, so it cannot turn into a silent no-op; it imports the hook module and runs it. The hook redacts in a worker thread (`scripts/lib/redact-worker.js`) under a time budget (`scripts/lib/redact-budget.js`).

- Input: the hook reads one JSON object from stdin, asynchronously and capped at 16 MiB or less (`scripts/lib/hook-stdin.js`), and redacts its `tool_response` with `redactValue`.
- Observed `tool_response` for an MCP tool: an array of content blocks, `[{ "type": "text", "text": "<YAML>" }]`. The `text` value holds the tool output as YAML text.
- Output: when at least one value is masked, the hook writes `{ "hookSpecificOutput": { "hookEventName": "PostToolUse", "updatedToolOutput": <redacted tool_response> } }` to stdout. `updatedToolOutput` has the same shape as the input `tool_response`. When nothing is masked, the hook writes nothing. The output is built in full and written once.
- Shape requirement: the Claude Code hooks reference says `updatedToolOutput` "must match the tool's output shape", that a mismatching value is ignored for built-in tools, and that "MCP tool output is passed through without schema validation". In a real Claude Code 2.1.325 run, a mismatching replacement was logged as not matching the output shape and the original output was used. Which applies to MCP tools depends on the Claude Code version, so the hook always replies in the input's shape.
- Shape log: when `CRASHPILOT_HOOK_SHAPE_LOG` is set, the hook appends one JSON line `{ "tool_name", "shape" }` per call to that path. `shape` contains only types and string lengths, never values. An object key is logged as written only when it matches `^[A-Za-z_][\w.-]{0,63}$` and no value rule masks it; any other key, such as `a@b.co` or an `AKIA…` key, is logged as `<key>`. Sensitive key names such as `auth_token` are names, not data, and are kept. Arrays are described by their length and the shape of their first item. Nesting is cut off at depth 6, an object after 50 keys (`"…": "<n> more keys"`) and the whole shape after 500 objects and arrays. The log is written after the output, outside the deadline, so these caps keep it fast whatever the input size. Observed line for the fake Crashlytics server: `{"tool_name":"mcp__fakefirebase__crashlytics_get_issue","shape":{"array(1)":{"type":"string(4)","text":"string(649)"}}}`.

### Fail-closed behaviour

On any failure the hook replaces the output with the `WITHHELD` message, `[CrashPilot: Crashlytics output withheld — redaction failed. …]`, and writes only the error name to stderr (an error message may quote the tool output).

| Case | `updatedToolOutput` |
| --- | --- |
| Redaction throws, `tool_response` is a string | The `WITHHELD` string. |
| Redaction throws, `tool_response` is an array of content blocks | An array of the same length in which every block is exactly `{ "type": "text", "text": WITHHELD }`. No original field is kept: `_meta`, `annotations` and other optional fields can carry the same data. |
| Redaction throws, `tool_response` is `{ "content": [blocks] }` | `{ "content": [withheld blocks] }`, plus `isError` when it is a boolean. Other keys, such as `structuredContent`, are dropped because they can carry the same data. |
| Unknown shape: stdin cannot be read, stdin is not JSON, `tool_response` is missing, or it is none of the shapes above | No same-shape value can be built. The hook writes the `WITHHELD` string as `updatedToolOutput`, plus `decision: "block"` with the message as `reason`, and `continue: false` with a `stopReason`. |
| Redaction exceeds the time budget | The same-shape value as for a redaction error. |
| stdin is larger than the read cap (16 MiB, lower on a small heap; see Size cap) | The unknown-shape output, a constant of under 1 KB. The hook stops reading at the cap and never parses the input. |
| stdin ends with less than 3 s of the 25 s deadline left | The unknown-shape output, without parsing: `JSON.parse` and the copy into the worker could otherwise run past the deadline. |
| Withholding an array of more than 1000 content blocks | The unknown-shape output: one withheld block per input block would multiply a flood of tiny blocks. Real Crashlytics output is one block. |
| The output cannot be serialised | The unknown-shape output: a value rebuilt from the input could fail the same way. |
| The whole hook exceeds its 25 s deadline (for example a stdin read that never ends) | The same-shape value when stdin was already parsed, otherwise the unknown-shape output. |
| The redaction worker outgrows its 1024 MB heap | The same-shape value as for a redaction error. |
| The hook module cannot be loaded | `scripts/redact-hook-cli.js` writes the unknown-shape output itself. |

Limits of the unknown-shape case, per the Claude Code hooks reference: `decision: "block"` only "adds the `reason` next to the tool result. Claude still sees the original output", and exit code 2 only shows stderr to Claude because the tool already ran. `continue: false` stops Claude from processing further in that turn. Whether the `WITHHELD` string replaces the original depends on whether the running Claude Code version validates MCP output shape (see above). If it rejects the string, the original reaches the model's context, and the stop only keeps Claude from acting on it in that turn.

Time budget: redaction runs in a worker thread and gets 20 s, below the 30 s hook timeout in `hooks/hooks.json`. When the budget runs out, the hook terminates the worker, which stops even a synchronous runaway regex, and withholds the output as for a redaction error. A slow rule therefore fails closed instead of reaching the hook timeout. The worker's heap is capped at 1024 MB, so a worker that runs out of memory fails with an error the hook withholds instead of taking the hook process down.

Deadline: one 25 s deadline covers the whole hook, from the start of the stdin read to the single write. When it passes, the hook destroys stdin, terminates the worker, writes the withheld output and exits, 5 s before the hook timeout. A result that arrives later is dropped. `JSON.parse` and the copy into the worker are synchronous, so the deadline cannot interrupt them; at the 16 MiB cap they took up to 1.7 s together (an array of 5.6 million empty objects). A stdin read that ends with less than 12% of the deadline left (3 s of 25 s) is therefore not parsed: the hook writes the unknown-shape output at once. `CRASHPILOT_HOOK_BUDGET_MS` and `CRASHPILOT_HOOK_DEADLINE_MS` lower the budget and the deadline for tests; a value that is not a positive integer below the default (20000 and 25000) is ignored, so neither can be raised.

Size cap: the hook reads at most 16 MiB of stdin, less when its V8 heap limit is small (see below). When more arrives, it stops reading and writes the constant unknown-shape output. The cap bounds the synchronous steps the deadline cannot interrupt (`JSON.parse`, the copy into the worker, `JSON.stringify`) and the hook's memory. The withheld output is bounded too: at most 1000 withheld blocks, otherwise the unknown shape.

Measured on Node 26 (macOS, default heap limit) with inputs just below 16 MiB, whole hook including the worker (ranges are this run and an independent review run):

| Input | Time | Peak resident memory |
| --- | --- | --- |
| Array of 5.6 million empty objects | 3.4 s | 1.9 GB |
| Array of 5.6 million empty arrays | 2.6 s | 1.5 GB |
| 8.4 million nested `[` | 0.7 s (worker `RangeError`, withheld) | 1.3 GB |
| 1.3 million tiny content blocks | 4.2 s | 0.6 GB |
| 4.2 million `[{}]` plus one email, so the redacted value is copied back | 4.1-4.3 s | 1.9-2.1 GB |
| Objects with unique keys plus one email | 4.8-4.9 s | 1.4 GB |
| 0.5 million content blocks holding an email (output 18 MB) | 3.8 s | 0.4 GB |
| One text block of stack lines with emails | 2.8 s | 0.3 GB |

Memory failure depends on the V8 heap limit of the hook's `node`, not on free RAM. Node derives that limit from physical memory, and `NODE_OPTIONS` in the user's environment can change it. Without a cap that follows it, adversarial 16 MiB inputs (empty objects, nested `[`) ran the main thread out of memory at old-generation sizes of 256-448 MiB: the hook crashed with no output, which passes the original.

So the hook sizes its read cap from the old generation, which holds the parsed input. The V8 heap limit (`v8.getHeapStatistics()`) is the old generation plus three semi-spaces of young generation. The hook reads the semi-space size the way V8 does (measured on Node 20, 22, 24 and 26): double quotes in `NODE_OPTIONS` are dropped as Node drops them (`"--max-semi-space-size=100"` and `--max-semi-space-size="100"` both set 100), the last `--max-semi-space-size` wins, a command-line flag wins over `NODE_OPTIONS`, a positive value is rounded up to the next power of two (`33` gives 64 MiB, `100` gives 128 MiB), `0` means the default, and a negative value is ignored. The default differs by Node version (16 MiB on Node 20 and 22, 64 MiB on 24, 32 MiB on 26), so without a flag the hook assumes 64 MiB. On Node 20, 22 and 26 it then counts up to 144 MiB less old generation than V8 reserves, which only lowers the cap. The cap is `(old generation - 24 MiB) / 64`, at most 16 MiB:

| Old generation | Read cap |
| --- | --- |
| 1048 MiB or more (the default on a 64-bit machine with 8 GB or more) | 16 MiB |
| 256 MiB | 3.6 MiB |
| 64 MiB | 0.6 MiB |
| 32 MiB | 128 KiB |
| 24 MiB or less | 0: every input is withheld unread |

The formula stays below every measured safe point. By bisection, the largest adversarial inputs that never crashed were 2, 4, 8.5 and 16 MiB at old generations of 64, 128, 256 and 512 MiB. 0.67 MiB crashed at 32 MiB and 0.83 MiB passed at 48 MiB. Nine adversarial shapes just below the cap (empty objects or arrays with and without an email, nested `[`, two-byte strings, unique keys, sensitive keys, tiny blocks) exited normally, two runs each, at `--max-old-space-size` 32, 48, 64, 128 and 256, at 32 and 64 with `--max-semi-space-size` 64 and 128, and at the default old generation with `--max-semi-space-size=1`. Nine shapes, two runs each, also exited normally with semi-space values that are not powers of two or are `0`: 0, 3, 17, 33, 100, 513 and 1000 at an old generation of 32 MiB, 100 at 48, 129 at 64 and 33 at 128. So did the double-quoted forms `"--max-semi-space-size=100"`, `--max-semi-space-size="100"`, `--max-semi-space-size=1""00` and `"--max-semi-space-size=64"` in `NODE_OPTIONS` at 32 MiB, and `"--max-semi-space-size=64"` at 64. Nothing masked means the worker sends no value back, so the main thread does not hold a second copy of a clean input.

Cases the hook cannot cover at all: the hook process itself being killed, or running out of memory despite the old-generation cap (not seen in that matrix; the 64 bytes per input byte are measured on Node 26 and macOS, and another Node or V8 version, or an input shape outside the matrix, could need more), a start-up so slow that the hook still reaches the 30 s timeout, the hook being cancelled, or `node` missing from the hook's environment. Claude Code then treats the hook as a non-blocking error and passes the original output.

### Verification status

- Interactive end-to-end run (Claude Code 2.1.325, fake Crashlytics MCP server in `tests/e2e/fake-crashlytics-mcp.js`): passed. `user.id`, `auth_token`, the breadcrumb email and `installationUuid` reached the model as `[REDACTED]`. `CartViewModel.kt:142`, `user_tier: gold`, the event ID, `displayVersion` `4.12.0 (4120)` and `buildVersion` `4.12.0.1` were preserved. No output shape mismatch was reported.
- Headless end-to-end run (`claude -p`): not completed. A managed permission policy that blocks MCP tool permissions in `claude -p` stops the MCP tool call from running there.
