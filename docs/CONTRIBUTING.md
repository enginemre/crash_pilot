---
type: guide
doc_kind: how-to
title: Contribute to CrashPilot
description: How to set up the repository, run the checks and open a pull request for CrashPilot.
tags: [contributing, development, tests, pull-request]
---

# Contribute to CrashPilot

## Set up

1. Install Node.js 20 or later, git and Claude Code.
2. Clone the repository. CrashPilot has no dependencies, so there is no install step.
3. Load the plugin from your clone in a project:

   ```sh
   claude --plugin-dir <path-to-your-clone>
   ```

   After you edit a skill, reference or agent, run `/reload-plugins` in that session.

## Run the checks

1. Run the unit tests:

   ```sh
   npm test
   ```

2. Validate the plugin:

   ```sh
   claude plugin validate . --strict
   ```

3. For a change to a skill, a reference or an agent, run the changed command on the demo app. [Try CrashPilot offline](tutorials/try-crashpilot-offline.md) shows how to generate it.
4. Optional, costs model calls: run the evals as [evals/README.md](../evals/README.md) shows.

## Keep real data out

- Never commit real crash data: no Crashlytics payloads, user ids, installation ids, emails, app ids or stack traces from a real app.
- Fixtures and test data are synthetic. Use the existing fixtures in `fixtures/` and `tests/fixtures/` as a model.
- Put no real data in issues or pull request descriptions either.

## Write code that fits

- Scripts are zero-dependency Node ESM, so users need no `npm install`.
- Write the failing test first, then the code that makes it pass.
- Each doc under `docs/` starts with the frontmatter keys `type`, `doc_kind`, `title`, `description` and `tags`, and is one of tutorial, how-to, reference or explanation. Add it to the `index.md` of its folder.

## Open a pull request

1. Create a branch from `main`.
2. Make the change, with its tests and docs.
3. Run the checks above.
4. Open the pull request and fill in the template. CI runs the tests on Node 20, 22, 24 and 26 and validates the plugin.

To report a vulnerability, follow the [security policy](SECURITY.md) instead.
