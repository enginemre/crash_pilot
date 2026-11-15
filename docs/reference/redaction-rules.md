---
type: rules
doc_kind: reference
title: Redaction rules
description: Exact PII masking rules, exemptions and replacement token used by the CrashPilot redaction core.
tags: [redaction, pii, security, rules]
---

# Redaction rules

Implemented in `scripts/lib/redact-rules.js` (data) and `scripts/lib/redact-core.js` (walkers).

## Replacement token

Every masked value becomes exactly `[REDACTED]`.

## Entry points

- `redactText(text)` returns `{ text, count }`. It processes the text line by line.
- `redactValue(value)` returns `{ value, count }`. It walks arrays and objects, keeps every key and array length, and leaves non-string values untouched unless a key rule applies.
- A string whose trimmed form starts with `{` or `[` and parses as a JSON object or array is redacted structurally and re-serialised with `JSON.stringify`. If nothing in it is masked, the original string is returned unchanged. When masked values are present, re-serialisation rounds integers above 2^53.

## Value rules

Applied in this order to every line:

1. JWT: `eyJ…​.eyJ…​.…`.
2. `Bearer <token>`: token of 8 or more characters containing a digit.
3. `Basic <base64>`: 8 or more base64 characters containing a lowercase letter followed later by an uppercase letter, digit, `+` or `/`.
4. Google API key: `AIza` followed by 35 characters of `[0-9A-Za-z_-]`.
5. AWS access key: `AKIA` followed by 16 characters of `[0-9A-Z]`.
6. Email address.
7. IPv6: the full 8-group form, or a compressed form that contains `::` and at least one digit.
8. IPv4: each octet 0-255, not adjacent to `[\w.-]`, so `/192.168.1.24`, `host:192.168.1.24` and `http://192.168.1.24:8080` are masked.
9. International phone: a leading `+` and 7-15 digits, with spaces, parentheses, `-` and `.` as separators. A `+` directly after `tel:` also starts a match.
10. Grouped phone: a first group of 2-5 digits followed by 1-4 groups of 2-8 digits, joined by a single space, `-` or `.`, totalling 10-15 digits. A leading `YYYY-MM-DD` is never matched.

## Exemptions

- IPv4 and both phone rules are not applied to a value whose key matches `/version/i`.
- A bare digit run without `+` is never a phone number.
- Timestamps, `file:line` references, stack frames and issue and event IDs are not matched by any value rule.
- Limitation: a four-part version outside a version key, such as a breadcrumb `from: 4.12.0.1`, is masked as IPv4.

## Sensitive keys

A key is split into tokens on `_`, `-`, `.`, whitespace and camelCase boundaries. It is sensitive when its token sequence ends with one of these names. A name elsewhere in the key does not count, so `phone_model`, `email_verified` and `auth_token_expiry` are not sensitive while `userEmail` and `refreshToken` are:

- `email`, `e_mail`, `email_address`
- `phone`, `phone_number`, `msisdn`
- `client_secret`
- `auth_token`, `authorization`, `auth_header`, `access_token`, `refresh_token`, `id_token`, `api_key`
- `ssn`, `iban`, `card_number`, `cvv`
- `home_address`, `ip_address`, `street_address`
- `first_name`, `last_name`, `full_name`, `user_name`, `username`
- `birth_date`, `dob`

A key is also sensitive when its last token is `token` (`fcmToken`, `pushToken`, `session_token`), or when its tokens contain `password`, `passwd`, `secret` or `private_key` anywhere (`password_confirmation`, `secretKey`, `private_key`). There is no substring matching, so `name`, `id`, `user_tier`, `auth_state`, `authProvider`, `isAuthenticated`, `crashAddress` and `tokenizer_state` are not sensitive.

## Identifier keys

`installationUuid`, `sessionId` and `firebaseInstallationId`. Matching uses the same tokenisation, so `session_id` also matches.

## Key rules in text

- On a `key: value` or `key=value` pair, on a line or inside `{ … }` breadcrumb parameters, a sensitive or identifier key has its value replaced. Inside `{ … }` the value ends at `,` or `}`. On a plain line it runs to the end of the line, so `home_address: 221B Baker St, London` is fully masked.
- When a sensitive or identifier key's value is a YAML block indicator (`|`, `|-`, `|+`, `>`, `>-`, `>+`), the indicator is kept and every following line indented deeper than the key is replaced with `[REDACTED]` (indentation kept). Blank lines pass through, and the block ends at the first non-blank line that is not indented deeper than the key.
- A `user:` line (optionally `user: |`, `|-` or `>`) followed by an indented `id: <value>` line has that `id` value replaced. Only an `id` at the first indentation level of the block is replaced.

## Key rules in objects

- A non-empty value whose key is sensitive or an identifier key is replaced, whatever its type.
- `id` is replaced only when the parent key is `user`.
