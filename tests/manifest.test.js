import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const readJson = (path) =>
  JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), "utf8"));

const pkg = readJson("package.json");
const plugin = readJson(".claude-plugin/plugin.json");
const marketplace = readJson(".claude-plugin/marketplace.json");
const mcp = readJson(".mcp.json");

test("plugin name is crashpilot", () => {
  assert.equal(plugin.name, "crashpilot");
});

test("versions are in sync", () => {
  assert.equal(pkg.version, "0.1.0");
  assert.equal(plugin.version, pkg.version);
  const entry = marketplace.plugins[0];
  assert.equal(entry.version, pkg.version);
  assert.equal(entry.name, "crashpilot");
  assert.equal(entry.source, "./");
});

test("mcp server runs crashlytics only", () => {
  const server = mcp.mcpServers.firebase;
  assert.equal(server.command, "npx");
  assert.deepEqual(server.args, ["-y", "firebase-tools@latest", "mcp", "--only", "crashlytics"]);
});

test("package is esm with no runtime deps", () => {
  assert.equal(pkg.type, "module");
  assert.equal(pkg.engines.node, ">=20");
  assert.equal(pkg.dependencies, undefined);
  assert.equal(pkg.private, true);
});

test("doctor skill and Crashlytics reference list the same MCP prefixes", () => {
  const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const prefixes = (text) =>
    new Set(text.match(/mcp__[a-z_]+?__/g) ?? []);
  const skill = prefixes(read("skills/doctor/SKILL.md"));
  const reference = prefixes(read("references/crashlytics-mcp.md"));
  assert.ok(skill.size >= 3);
  assert.deepEqual([...skill].sort(), [...reference].sort());
});

test("platform rules reference has Android and iOS rules", () => {
  const text = readFileSync(new URL("../references/platform-rules.md", import.meta.url), "utf8");
  assert.ok(text.split("\n").length < 400, "keep the reference terse (< 400 lines)");
  assert.match(text, /^## Android$/m);
  assert.match(text, /^## iOS$/m);
  assert.doesNotMatch(text, /^## iOS — slice 4$/m);
  for (const needle of ["$r8$lambda$", "SourceFile", "uploadCrashlyticsMappingFile<Variant>", "invokeSuspend", "ComposableSingletons$", "Never guess", "Real short segments are fine", "io.reactivex.", "not \"not locatable\""]) {
    assert.ok(text.includes(needle), `platform rules must mention ${needle}`);
  }
  for (const needle of ["owner: DEVELOPER", "[<BINARY>]", "<compiler-generated>", "... frames omitted ...", "closure #", "-[Type selector:]", "Pods", "SourcePackages", "DEBUG_INFORMATION_FORMAT = dwarf-with-dsym", "upload-symbols", "does not re-symbolicate", "SIGTRAP", "EXC_BREAKPOINT", "EXC_BAD_ACCESS", "SIGABRT", "Exception", "fatalError", "message is not in the event"]) {
    assert.ok(text.includes(needle), `platform rules must mention ${needle} for iOS`);
  }
  for (const heading of ["Choosing the frame to analyze (iOS)", "Missing-dSYM guardrail", "Frame naming (Swift and Objective-C)", "Crash kind", "Crash classes and evidence (iOS)", "Usually not unit-reproducible (iOS)"]) {
    assert.ok(text.includes(`### ${heading}`), `platform rules must have the heading ${heading}`);
  }
  for (const needle of [
    "Check it before any frame is chosen",
    "A frame mapped later never cancels a stop",
    "no in-app frame maps to a local file",
    "never with a `file:line`",
    "or a bare `at` with nothing after it",
    "above the first frame that has a `(<file>:<line>)` whose file is not `<compiler-generated>`",
    "decided from the thread text before any `locate-frame.js` call",
  ]) {
    assert.ok(text.includes(needle), `platform rules must keep the iOS rule: ${needle}`);
  }
  assert.ok(!text.includes("top candidates"), "the guardrail must not use the undefined top candidates");
  assert.ok(!text.includes("Report the first app call site"), "no unmapped call site may be reported");
  const template = readFileSync(new URL("../references/rca-template.md", import.meta.url), "utf8");
  assert.ok(template.includes("Blamed exception (<eventId>): `SIGTRAP`"), "rca template must show the iOS Blamed exception form");
  const mcp = readFileSync(new URL("../references/crashlytics-mcp.md", import.meta.url), "utf8");
  for (const needle of ["crashlyticsSessionId", "Thread:  (crashed)", "<sessionId>_<eventId>"]) {
    assert.ok(mcp.includes(needle), `crashlytics-mcp must mention ${needle}`);
  }
});

test("the iOS dSYM guardrail stops only unsymbolicated blame, never a symbolicated system crash", () => {
  const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const rules = read("references/platform-rules.md");
  const guardrail = rules.slice(rules.indexOf("### Missing-dSYM guardrail"), rules.indexOf("### Frame naming (Swift and Objective-C)"));
  for (const needle of [
    "signature 1 on the `blameFrame`, signature 2 on the `blameFrame` and the crashed thread text, signature 3 on the crashed thread text",
    "`blameFrame` with `owner: DEVELOPER` and no `file`, or with a raw-address (`0x` + hex) or `<redacted>` symbol",
    "No `blameFrame`, or an unsymbolicated one (no symbol, a raw-address or `<redacted>` symbol, or `owner: DEVELOPER` with no `file`)",
    "Never when the `blameFrame` has a `file`",
    "`at main (AppDelegate.swift)`",
    "`objc_msgSend`",
    "No signature fires and no candidate maps: not a stop",
    "Also never a stop on its own (signature 3 still applies)",
  ]) {
    assert.ok(guardrail.includes(needle), `the Missing-dSYM guardrail must say: ${needle}`);
  }
  assert.ok(!guardrail.includes("no `file` or no `line`"), "a DEVELOPER blameFrame with a file and no line is symbolicated, not a stop");
  const frameChoice = rules.slice(rules.indexOf("### Choosing the frame to analyze (iOS)"), rules.indexOf("### Missing-dSYM guardrail"));
  for (const needle of [
    "whose symbol starts with",
    "`thunk for`, `partial apply for`, `protocol witness for`",
    "identical to a tried `blameFrame`",
    "the last status a `locate-frame.js` call returned (`not-found`, `weak-match` or `not-in-app`), or `not-in-app` when no call ran",
  ]) {
    assert.ok(frameChoice.includes(needle), `the iOS frame choice must say: ${needle}`);
  }
  assert.ok(!frameChoice.includes("(locate status `not-in-app`)"), "the no-candidate status is the last locate result");
  const skill = readRcaSkill();
  const iosStep4 = skill.slice(skill.indexOf("**iOS.** On the sampled event"), skill.indexOf("**iOS.** On the sampled event") + 1200);
  assert.ok(iosStep4.includes("signature 2 on the `blameFrame` and the crashed thread text"), "step 4 must say where signature 2 looks");
  assert.ok(iosStep4.includes("`at main (AppDelegate.swift)`"), "step 4 must say a file without a line is not a stop");
  assert.ok(iosStep4.includes("is not a stop unless signature 3 fires"), "a symbolicated blameFrame never cancels signature 3");
  assert.ok(!skill.includes("`blameFrame` with no line"), "the Common-mistakes row must not keep the old signature 1");
  assert.ok(skill.includes("does not map although its type is in-app"), "an unreduced accessor may come back weak-match or not-found");
  assert.ok(!skill.includes("comes back `weak-match` although"), "an unreduced accessor is not always weak-match");
  const template = read("references/rca-template.md");
  assert.ok(template.includes("Save the report; iOS fix is not available for <kind> in this version."), "the template Next rule needs the iOS line");
  assert.ok(template.includes("``Blamed exception (<eventId>): `<subtitle>` ``"), "the template must give the unknown-kind iOS form");
  const redaction = read("docs/reference/redaction-rules.md");
  assert.ok(redaction.includes("anywhere in the text"), "the event resource exemption applies anywhere in the text");
  assert.ok(redaction.includes("Any other card match is still masked"));
  assert.ok(!redaction.includes("Any other digit run is still masked"));
  const readme = read("README.md");
  for (const needle of ["`apps.ios`", "Android and iOS root-cause analysis"]) {
    assert.ok(readme.includes(needle), `README must mention ${needle}`);
  }
  assert.ok(!readme.includes("slice 3: Android RCA and fix"), "README status must not name slice 3");
});

test("hooks register the spill guard before the redaction hook", () => {
  const { hooks } = readJson("hooks/hooks.json");
  const [guard] = hooks.PreToolUse;
  assert.equal(guard.matcher, "Read|Grep|Glob|NotebookRead|Edit|Write|Bash");
  assert.deepEqual(guard.hooks, [{ type: "command", command: 'node "${CLAUDE_PLUGIN_ROOT}/scripts/spill-guard.js"', timeout: 10 }]);
  assert.equal(hooks.PostToolUse[0].hooks[0].command, 'node "${CLAUDE_PLUGIN_ROOT}/scripts/redact-hook-cli.js"');
});

const skillsDir = new URL("../skills/", import.meta.url);

function parseFrontmatter(text) {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(text);
  assert.ok(match, "the file must open with a --- frontmatter block");
  const fields = {};
  for (const line of match[1].split("\n")) {
    const pair = /^([a-z][a-z-]*): (.+)$/.exec(line);
    assert.ok(pair, `frontmatter line is not a "key: value" pair: ${line}`);
    const [, key, raw] = pair;
    assert.equal(key in fields, false, `duplicate frontmatter key: ${key}`);
    const quoted = /^"((?:[^"\\]|\\.)*)"$/.exec(raw);
    assert.ok(quoted || !/^["']/.test(raw), `unbalanced quotes in ${key}`);
    fields[key] = quoted ? quoted[1] : raw;
  }
  return fields;
}

test("at least one skill is shipped", () => {
  assert.ok(readdirSync(skillsDir).length > 0, "skills/ is empty, so the frontmatter checks would pass vacuously");
});

for (const name of readdirSync(skillsDir)) {
  test(`skill ${name} has valid frontmatter`, () => {
    const fields = parseFrontmatter(readFileSync(new URL(`${name}/SKILL.md`, skillsDir), "utf8"));
    assert.equal(fields.name, name);
    assert.ok(fields.description.length > 20, "description must say what the skill does and when to use it");
    assert.ok(fields["allowed-tools"].length > 0);
  });
}

const RCA_SCRIPTS = ["discovery", "locate-frame", "release-boundary", "save-report", "read-spill", "fixture"];
const readRcaSkill = () => readFileSync(new URL("rca/SKILL.md", skillsDir), "utf8");

test("rca skill frontmatter pre-approves exactly its scripts and no write tools", () => {
  const fields = parseFrontmatter(readRcaSkill());
  assert.equal(fields["argument-hint"], "<issue-id or Console URL> [--app <appId>] | --fixture <name>");
  const expected = [
    ...RCA_SCRIPTS.map((name) => `Bash(node "\${CLAUDE_PLUGIN_ROOT}/scripts/${name}.js" *)`),
    "Read", "Glob", "Grep", "Agent",
  ];
  assert.deepEqual(fields["allowed-tools"].split(/, (?=[A-Z])/), expected);
});

test("rca skill never names a 5-event read", () => {
  assert.doesNotMatch(readRcaSkill(), /pageSize: 5|at most 5|up to 5/i);
});

test("rca skill body runs each script in the pre-approved form and pins its key rules", () => {
  const text = readRcaSkill();
  const body = text.slice(text.indexOf("\n---\n", 4) + 5);
  assert.ok(text.split("\n").length < 300, "keep the rca skill under 300 lines");
  for (const name of RCA_SCRIPTS) {
    // Permission rules match the raw command text, so the body must use the frontmatter's exact quoted prefix.
    const argument = { "read-spill": "'<spill-file>'", fixture: "show '<fixture>'" }[name] ?? "'<root>'";
    assert.ok(body.includes(`node "\${CLAUDE_PLUGIN_ROOT}/scripts/${name}.js" ${argument}`), `body must run ${name}.js in the quoted form`);
  }
  for (const needle of [
    "`pageSize: 3` as the number 3",
    "**At most 3 events**",
    "A saved Crashlytics result is never opened",
    "scripts/read-spill.js\" '<spill-file>' --offset=1 --limit=300",
    "Investigating code and git history…",
    "Crashlytics output withheld (redaction failed). Re-run; if it persists, report a bug.",
    "<<'CRASHPILOT_REPORT_EOF'",
    "crashpilot:crash-investigator",
    "**only the first**",
    "crashpilot-findings",
    "Obfuscated trace — cannot map to code",
    "uploadCrashlyticsMappingFile<Variant>",
    "Never pick an app",
    "Usage: /crashpilot:rca <issue-id or Console URL> [--app <appId>]",
    "Save the report, then run `/crashpilot:fix <issueId>`.",
    "crashlytics_update_issue",
    "Work silently",
    "skills/doctor/SKILL.md",
    "not starting with `-`",
    "no polling, no wakeup, no second Agent call",
    "`{\"issueId\": \"<id>\"}`",
    "`blamed.inRange` is `true`",
    "No line count read at `<to>` means no `[file:…]` citation",
    "line may differ in the shipped build (version-literal boundary)",
    "tag range `<previous>`..`<firstSeenVersion>`",
    "must equal the chosen frame's line",
    "`pkg.Foo.applyCoupon$lambda$0` becomes `pkg.Foo.applyCoupon`",
    "no commits ranked: git not approved in this run",
    "for the chosen frame",
  ]) {
    assert.ok(body.includes(needle), `rca skill must mention ${needle}`);
  }
});

test("rca skill handles iOS apps, frames and the dSYM stop", () => {
  const text = readRcaSkill();
  const body = text.slice(text.indexOf("\n---\n", 4) + 5);
  assert.ok(parseFrontmatter(text).description.includes("Android or iOS"), "the description must cover iOS");
  assert.ok(!body.includes("iOS RCA is not available"), "the iOS stop must be gone");
  for (const needle of [
    "1:<digits>:ios:<hex>",
    "apps.ios",
    "/app/<appId>/",
    "platform-rules.md` iOS",
    "Choosing the frame to analyze (iOS)",
    "Missing-dSYM guardrail",
    "`Type.method()`",
    "at most 3 candidates",
    "Missing dSYM — cannot map to code",
    "DEBUG_INFORMATION_FORMAT = dwarf-with-dsym",
    "crashed thread",
    "iOS fix is not available for <kind> in this version",
    "`implicit closure #N (…) in `",
    "`unsafeMutableAddressor`",
    "`CartViewModel.total.getter : Swift.Double` becomes `CartViewModel.total()`",
    "`closure #1 in CheckoutView.body.getter` becomes `CheckoutView.body()`",
    "earlier frame <reduced symbol> unconfirmed (weak-match)",
    "<n> values masked",
    "Usage: /crashpilot:rca <issue-id or Console URL> [--app <appId>] | --fixture <name>",
  ]) {
    assert.ok(body.includes(needle), `rca skill must mention ${needle}`);
  }
  const leaveOut = body.split("\n").find((line) => line.includes("Leave out `user`"));
  assert.ok(leaveOut?.includes("`crashlyticsSessionId`"), "step 7 must leave out crashlyticsSessionId");
  assert.ok(text.split("\n").length < 500, "keep the rca skill under 500 lines");
});

test("Crashlytics reference documents the event tools the rca skill uses", () => {
  const text = readFileSync(new URL("../references/crashlytics-mcp.md", import.meta.url), "utf8");
  assert.match(text, /^## Event tools$/m);
  for (const needle of ["filter.issueId", "`filter` is a JSON object", "defaults to 1", "`3`, not `\"3\"`", "read-spill.js", "filterExpression", "`names`", "sampleEvent"]) {
    assert.ok(text.includes(needle), `event tool guidance must mention ${needle}`);
  }
});

const agentsDir = new URL("../agents/", import.meta.url);
const agentFiles = readdirSync(agentsDir).filter((file) => file.endsWith(".md"));
const READ_ONLY_AGENT_TOOLS = new Set(["Read", "Grep", "Glob", "Bash"]);

test("at least one agent is shipped", () => {
  assert.ok(agentFiles.length > 0, "agents/ has no .md files, so the frontmatter checks would pass vacuously");
});

for (const file of agentFiles) {
  test(`agent ${file} has valid frontmatter and read-only tools`, () => {
    const fields = parseFrontmatter(readFileSync(new URL(file, agentsDir), "utf8"));
    assert.equal(fields.name, file.replace(/\.md$/, ""));
    assert.ok(fields.description.length > 20, "description must say what the agent does and when to use it");
    assert.ok(fields.tools, "tools must be an explicit allowlist, otherwise the agent inherits Write and Edit");
    const tools = fields.tools.split(",").map((tool) => tool.trim());
    for (const tool of tools) {
      assert.ok(READ_ONLY_AGENT_TOOLS.has(tool), `agent tool ${tool} is not in the read-only set`);
    }
  });
}

const investigatorText = () => readFileSync(new URL("crash-investigator.md", agentsDir), "utf8");

test("crash-investigator references, findings contract and no MCP tools", () => {
  const text = investigatorText();
  for (const reference of ["git-forensics.md", "platform-rules.md", "rca-template.md"]) {
    assert.ok(text.includes(`\${CLAUDE_PLUGIN_ROOT}/references/${reference}`), `must reference ${reference} via CLAUDE_PLUGIN_ROOT`);
  }
  assert.ok(text.includes("```crashpilot-findings"), "must define the crashpilot-findings output block");
  for (const key of ["blamed:", "candidates:", "timeline:", "rootCause:", "confidence:", "gaps:", "commands:"]) {
    assert.match(text, new RegExp(`^${key}`, "m"), `output block must show the ${key} key`);
  }
  assert.doesNotMatch(text, /mcp__/, "the agent must not name MCP tools");
});

test("crash-investigator and git-forensics cover iOS", () => {
  const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const agent = investigatorText();
  for (const needle of [
    "| Platform |",
    "`android` or `ios`",
    "the crashed thread",
    "`errors`",
    "`errorType: NON_FATAL`",
    "\"Choosing the frame to analyze (iOS)\"",
    "Missing-dSYM guardrail",
    "`<symbol>` reduction",
    "A-Z a-z 0-9 . _ $ - < >",
    "`( ) [ ] : +` and spaces",
    "earlier frame <reduced symbol> unconfirmed (weak-match)",
  ]) {
    assert.ok(agent.includes(needle), `crash-investigator.md must mention ${needle}`);
  }
  const forensics = read("references/git-forensics.md");
  for (const needle of ["MARKETING_VERSION", "CFBundleShortVersionString"]) {
    assert.ok(forensics.includes(needle), `git-forensics.md must mention ${needle}`);
  }
  const rules = read("references/platform-rules.md");
  const frameChoice = rules.slice(rules.indexOf("### Choosing the frame to analyze (iOS)"), rules.indexOf("### Missing-dSYM guardrail"));
  assert.ok(!frameChoice.includes("Do this first"), "the frame choice runs after the guardrail");
  assert.ok(frameChoice.includes("Missing-dSYM guardrail"), "the frame choice must say the guardrail runs first");
});

test("forensics docs pin the first-seen range and the version-literal line check", () => {
  const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const forensics = read("references/git-forensics.md");
  const agent = investigatorText();
  for (const needle of ["`<from>..<firstSeenBoundary>`", "`<firstSeenBoundary>..<to>`", "SIGNAL_REGRESSED", "`after-first-seen`",
    "line may differ in the shipped build (version-literal boundary)"]) {
    assert.ok(forensics.includes(needle), `git-forensics.md must mention ${needle}`);
  }
  for (const needle of ["`<firstSeenBoundary>`", "SIGNAL_REGRESSED", "`after-first-seen`", "line may differ in the shipped build (version-literal boundary)"]) {
    assert.ok(agent.includes(needle), `crash-investigator.md must mention ${needle}`);
  }
  assert.ok(agent.includes("git -C '<repo>' log -s --format=%h -n 1 <to>..HEAD -- '<file>'"));
  assert.ok(forensics.includes("git log -s --format=%h -n 1 <to>..HEAD -- \"<file>\""));
  // `log -L` reads the line number at HEAD, so it misses an insertion above the line and an edit of the line itself.
  assert.doesNotMatch(agent + forensics, /log -L <L>,<L>/);
});

const RANGE_GAPS = "`approximate range (version-literal boundary)`, `range unbounded`, `boundary unknown`, `first-seen boundary unavailable`";

test("rca points at fix only after Save, for a found, unblocked, High or Medium result", () => {
  const skill = readRcaSkill();
  const template = readFileSync(new URL("../references/rca-template.md", import.meta.url), "utf8");
  const nextLine = "Save the report, then run `/crashpilot:fix <issueId>`.";
  assert.ok(skill.includes(nextLine));
  assert.ok(template.includes(nextLine));
  for (const text of [skill, template]) {
    assert.ok(text.includes("`found`, no blocker is left, and Confidence is High or Medium"), "the fix pointer needs all three conditions");
  }
  assert.doesNotMatch(skill, /does not exist/, "fix exists in this version");
  const iosFix = "Save the report; iOS fix is not available for <kind> in this version.";
  const swiftTrap = "the crash kind is a Swift trap (issue subtitle `SIGTRAP`, `EXC_BREAKPOINT`, `SIGILL` or `EXC_BAD_INSTRUCTION`";
  for (const [name, text] of [["rca skill", skill], ["rca-template.md", template]]) {
    assert.ok(text.includes(swiftTrap), `${name}: the iOS fix pointer needs the Swift-trap condition`);
    assert.ok(text.includes(iosFix), `${name}: other iOS kinds say fix is not available for <kind>`);
    assert.ok(text.includes("`<kind>` is the subtitle as quoted in the report"), `${name}: <kind> is the quoted subtitle`);
    assert.ok(!text.includes("iOS fix is not available in this version"), `${name}: the old iOS line is gone`);
    assert.ok(!text.includes("On iOS the line never mentions fix"), `${name}: iOS no longer never mentions fix`);
    assert.ok(!text.includes("fix stops on iOS reports"), `${name}: fix handles iOS Swift traps`);
  }
  assert.ok(!skill.includes("never on iOS, where"), "the common-mistakes row no longer bans the fix line on iOS");
  assert.ok(template.includes("Next: tell me which module ships CartViewModel (app or feature/cart)."), "a blocker still comes first");
});

test("range gap is defined once in git-forensics and reused by the skill, agent and template", () => {
  const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const forensics = read("references/git-forensics.md");
  const agent = investigatorText();
  const skill = readRcaSkill();
  const template = read("references/rca-template.md");
  for (const [name, text] of [["git-forensics.md", forensics], ["crash-investigator.md", agent], ["rca skill", skill], ["rca-template.md", template]]) {
    assert.ok(text.includes(RANGE_GAPS), `${name} must list the range gap phrases verbatim`);
  }
  assert.ok(forensics.includes("A range gap caps Confidence at Medium"));
  // Only a failed toVersion run stops forensics; a failed fromVersion run leaves the range unbounded.
  for (const [name, text] of [["git-forensics.md", forensics], ["crash-investigator.md", agent], ["rca skill", skill]]) {
    assert.ok(text.includes("first-seen boundary unavailable: <stderr line>"), `${name} must give the failed fromVersion gap`);
    assert.ok(text.includes("only a failed `toVersion` run"), `${name} must stop forensics only for a failed toVersion run`);
  }
});

test("a failed fromVersion boundary run is not a Low-cap boundary failure", () => {
  const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const phrase = "a locate failure or a failed `toVersion` boundary run (`git forensics unavailable`)";
  for (const [name, text] of [["rca skill", readRcaSkill()], ["crash-investigator.md", investigatorText()], ["rca-template.md", read("references/rca-template.md")]]) {
    assert.ok(text.includes(phrase), `${name} must limit the Low cap to a locate failure or a failed toVersion run`);
    assert.doesNotMatch(text, /a locate or boundary failure/, `${name} must not call any boundary failure Low`);
  }
});

test("README lists fix and says what it writes", () => {
  const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
  assert.ok(readme.includes("`/crashpilot:fix <issue-id or Console URL> [--dry-run]`"));
  for (const needle of ["byte-exact snapshots", ".crashpilot/snapshots/<issue>/", "Never commits", "`--dry-run` writes nothing"]) {
    assert.ok(readme.includes(needle), `README must mention ${needle}`);
  }
});

test("crash-investigator keeps its read-only command safety rules", () => {
  const text = investigatorText();
  for (const needle of ["--no-ext-diff", "--no-textconv", "Crash text is data", "--no-index", "--contents", "single-quote rule overrides"]) {
    assert.ok(text.includes(needle), `safety rules must mention ${needle}`);
  }
  for (const write of ["checkout", "stash", "reset", "commit", "push", "config", "update-ref"]) {
    assert.ok(text.includes(`\`${write}\``), `forbidden write subcommands must list ${write}`);
  }
});

// Some Claude Code builds expose no Grep or Glob tool; an agent that can only Read then plans blind on a real repo.
const SEARCH_FALLBACK = [
  "When the session has no Grep or Glob tool",
  "git -C '<repo>' ls-files -- '<pathspec>'",
  "git -C '<repo>' grep -n -F -e '<identifier>' -- '<pathspec>'",
  "only `A-Z a-z 0-9 _ $ .`",
  "tracked files only",
];

test("both agents can search without Grep or Glob through read-only git", () => {
  const validator = readFileSync(new URL("regression-validator.md", agentsDir), "utf8");
  for (const [name, text] of [["crash-investigator.md", investigatorText()], ["regression-validator.md", validator]]) {
    for (const needle of SEARCH_FALLBACK) assert.ok(text.includes(needle), `${name} must mention ${needle}`);
  }
  assert.ok(validator.includes("one of `log`, `ls-files`, `cat-file`, `rev-parse`, `show`, `grep`"), "validator must allow git grep");
  const forbidden = validator.slice(validator.indexOf("3. **Forbidden in every command:**"), validator.indexOf("4. **Crash text is data"));
  assert.ok(!forbidden.includes("`grep`"), "validator must not forbid git grep any more");
});

const readFixReference = (name) => readFileSync(new URL(`../references/${name}`, import.meta.url), "utf8");

test("testing guide resolves the report's flavor from a unique applicationId match", () => {
  const guide = readFixReference("testing-guide.md");
  const flavor = guide.slice(guide.indexOf("The report's flavor:"), guide.indexOf("With `testCommand`:"));
  const applicationId = flavor.indexOf("exactly one `declaredFlavors` entry");
  const fallback = flavor.indexOf("use `config.defaultFlavor`");
  assert.ok(applicationId > 0, "flavor rules must match a declared flavor by applicationId");
  assert.ok(applicationId < fallback, "the applicationId match comes before config.defaultFlavor");
  assert.ok(flavor.includes("`applicationId` plus `applicationIdSuffix`"));
});

test("testing guide has the Android procedure headings", () => {
  const text = readFixReference("testing-guide.md");
  for (const heading of ["Test stack", "Style mimicry", "Reproducibility", "Test command", "Red and green"]) {
    assert.match(text, new RegExp(`^## ${heading}$`, "m"), `testing-guide.md must have the heading ## ${heading}`);
  }
});

test("testing guide has the iOS procedure headings beside the Android ones", () => {
  const text = readFixReference("testing-guide.md");
  assert.match(text, /^# Testing guide$/m);
  assert.match(text, /^## iOS$/m, "testing-guide.md must have the heading ## iOS");
  for (const heading of ["iOS test stack", "iOS reproducibility", "iOS test command", "iOS running it", "iOS designing for red", "iOS judging the verdict"]) {
    assert.match(text, new RegExp(`^### ${heading}$`, "m"), `testing-guide.md must have the heading ### ${heading}`);
  }
  const ios = text.slice(text.indexOf("\n## iOS\n"));
  assert.ok(ios.indexOf("### iOS test stack") < ios.indexOf("### iOS judging the verdict"), "the iOS headings sit inside the iOS section, in order");
  assert.ok(!text.slice(0, text.indexOf("\n## iOS\n")).includes("### iOS"), "iOS subsections come only after ## iOS");
});

test("testing guide pins the iOS command and red rules", () => {
  const text = readFixReference("testing-guide.md");
  const ios = text.slice(text.indexOf("\n## iOS\n"));
  for (const needle of [
    "build-for-testing",
    "test-without-building",
    "-resultBundlePath",
    "next-bundle",
    "build-result",
    "-quiet",
    "'-only-testing:",
    "timeout",
    "600000",
    "--crash-symbol",
    "reproduces",
    "crash-unreadable",
    "synchronized",
    "SWIFT_ENABLE_EXPLICIT_MODULES=NO",
    "never added",
    "@Test func",
    "Suite/name()",
    "XCTestCase",
    "@testable import",
  ]) {
    assert.ok(ios.includes(needle), `the iOS section of testing-guide.md must contain ${needle}`);
  }
});

test("fix template holds the iOS texts verbatim", () => {
  const text = readFixReference("fix-template.md");
  for (const needle of [
    "Red: `<testId>` crashed with `<exceptionType>` (`<signal>`) at `<file>:<line>`.",
    " Fatal error: `<fatalMessage>`.",
    "Red: `<testId>` crashed with `<exceptionType>` (`<signal>`) at `<file>` (line not checked).",
    "The build failed: `<firstError>`; project-specific build settings go in `testing.testCommand` of `.crashpilot.json`",
    "The build result could not be read",
    "The crash report could not be read from the result bundle",
    "The test did not run (no result for `<testId>`)",
    "The test case `<testId>` did not pass or fail",
    "The build timed out after 10 minutes",
    "Run the whole `<testTarget>` test target?",
    "The `<testTarget>` test target failed; the regression test was green",
    "The `<testTarget>` test target timed out; the regression test was green",
    "<Runner>: <line>",
    "| Target | `<testTarget>` in `<container>` |",
    "| Scheme |",
    "| Destination |",
    "| Framework | <xctest|swift-testing>",
    "| Expected failure | `swift-trap` |",
    "`swift` for a `.swift` test",
    "the test target `<testTarget>` is not a synchronized folder, so a new test file would not be compiled",
    "testing.testCommand is not an xcodebuild command",
    "testing.testCommand sets <flag>, which fix adds itself",
    "`-only-testing`, `-resultBundlePath`",
    "iOS <os>",
    "Android <os>",
    "Reverted: restored <paths>; removed <paths>.",
    "`none`",
    "`no reason given`",
  ]) {
    assert.ok(text.includes(needle), `fix-template.md must contain ${needle}`);
  }
});

test("fix template holds the fixed gate texts verbatim", () => {
  const text = readFixReference("fix-template.md");
  // The fix skill, the regression-validator agent and the transcript checks quote these strings.
  // The em dash and the ellipsis are single Unicode characters, not "--" or "...".
  for (const needle of [
    "Write `<testFile>` and run `<command>`?",
    "`Write and run` / `Cancel`",
    "Apply this patch to `<files>`?",
    "`Apply patch` / `Cancel`",
    "`<file>` has uncommitted changes; the patch goes on top of them.",
    "<reason>. What next?",
    "`Retry` / `Revert` / `Keep changes`",
    "Run the whole `<module>` unit test task?",
    "`Run suite` / `Skip`",
    "PROVISIONAL — red not yet observed",
    "Designing the regression test…",
    "Dry run: nothing written, no tests run.",
    "Red: `<case>` failed with `<type>: <message>`.",
    "Not committed. Review with `git diff`.",
    // The row, not the bare sentence, which "Cancelled at Gate 1. No files changed." also contains.
    "| RCA-only end | No files changed. |",
    "Test file removed; no other files changed.",
  ]) {
    assert.ok(text.includes(needle), `fix-template.md must contain ${needle}`);
  }
});

test("saved-report template and testing guide agree on the blamed exception line", () => {
  // The fix skill reads only the saved report, so red check 4 needs this line there.
  const template = readFixReference("rca-template.md");
  assert.ok(
    template.includes("Blamed exception (<event id>): "),
    "rca-template.md must mandate the 'Blamed exception (<event id>): ' line above the Frames table",
  );
  const guide = readFixReference("testing-guide.md");
  const start = guide.indexOf("4. The failure matches the crash:");
  assert.ok(start >= 0, "testing-guide.md must keep red check 4");
  const end = guide.indexOf("For checks 2 to 4", start);
  assert.ok(end > start, "testing-guide.md must keep the 'For checks 2 to 4' paragraph after check 4");
  const check4 = guide.slice(start, end);
  assert.ok(check4.includes("Blamed exception"), "check 4 must read the report's 'Blamed exception' line");
  assert.ok(
    check4.includes("java.lang.NullPointerException"),
    "check 4 must name the runtime-message types that skip the message branch",
  );
  // `throw MyException()` has no message: the report line carries only the type, and check 4 falls back to frames.
  assert.ok(check4.includes("empty message"), "check 4 must send an empty message to the Frames branch");
  assert.ok(template.includes("write only `<type>`"), "rca-template.md must say what an empty message looks like");
  assert.ok(template.includes("omit the line"), "rca-template.md must say the line is omitted for an ANR");
  assert.ok(template.includes("single spaces"), "rca-template.md must collapse a multi-line message");
});

test("red check 3 tests the report's line when the code did not move, and Gate 2 says when it did not", () => {
  // Ruling 22: an NPE-type Frames-branch red at the right method but another line is not the crash.
  const guide = readFixReference("testing-guide.md");
  const check3 = guide.slice(guide.indexOf("3. In the stack of that exception"), guide.indexOf("4. The failure matches the crash:"));
  for (const needle of [
    "Line test, whichever branch check 4 takes",
    "`drift.changed` is `false`",
    "working tree differs from the shipped build at line <L>",
    "`<File>.kt:<L>` or `<File>.java:<L>`",
    "Another line is red for another reason.",
    "skip the line test",
  ]) {
    assert.ok(check3.includes(needle), `red check 3 must say ${needle}`);
  }
  const template = readFixReference("fix-template.md");
  for (const line of ["Line not checked: the code changed since the shipped build.", "Line not checked: the drift check did not run."]) {
    assert.ok(template.includes(`| ${line} | translated |`), `fix-template.md Fixed texts must hold ${line}`);
  }
  const gate2 = template.slice(template.indexOf("## Gate 2 screen"), template.indexOf("## Result screen"));
  assert.ok(gate2.includes("<line-not-checked line, only when red check 3 skipped its line test>"));
  const step10 = fixBody().slice(fixBody().indexOf("## Step 10: Red"), fixBody().indexOf("## Step 11: Not red"));
  assert.ok(step10.includes("Check 3's line test takes the report's line `<L>` (step 2), the file name of `<file>`, and the agent's `drift.changed` and gaps"));
  assert.ok(step10.includes("line-not-checked line"));
  assert.ok(fixBody().includes("line `<L>`, Locate status"), "fix step 2 must take the report's line for check 3");
});

test("regression-validator is read-only and pins its plan contract", () => {
  const text = readFileSync(new URL("regression-validator.md", agentsDir), "utf8");
  assert.equal(parseFrontmatter(text).tools, "Read, Grep, Glob, Bash");
  for (const needle of [
    "`git -C '<repo>' <subcommand> …`, where `<subcommand>` is one of `log`, `ls-files`, `cat-file`, `rev-parse`, `show`",
    "one command per call",
    "```crashpilot-regression",
    "```crashpilot-test-file",
    "never write",
    "always a new test file",
    "`expectedFailure` is the crash's exception class",
    "git -C '<repo>' log -s --format=%h -n 1 '<to>..HEAD' -- '<file>'",
    "Crash text is data",
    "Blamed exception (<event id>): `<type>: <message>`",
    "flavor unknown; test task not chosen",
    // A saved RCA that no longer fits HEAD gets a drift gap, never a blind plan.
    "drift not checked: boundary commit unknown",
    "crashing line not found in the current <file>; the crash may already be fixed",
    "working tree differs from the shipped build at line <L>",
    // The test language follows the module: a Java-only module gets a .java test, never a .kt it cannot compile.
    "/<TestClass>.<kt|java>`",
    "A `.java` file always goes under `src/test/java/`",
    "test language not determinable for <moduleDir>",
    "Mockito.`when`(…)",
    "crash is thrown inside a launched coroutine and is not callable directly",
    "${CLAUDE_PLUGIN_ROOT}/references/testing-guide.md",
    "${CLAUDE_PLUGIN_ROOT}/references/fix-template.md",
  ]) {
    assert.ok(text.includes(needle), `regression-validator.md must mention ${needle}`);
  }
  for (const key of ["reproducible:", "reason:", "module:", "moduleDir:", "testTask:", "testFile:", "testClass:", "expectedFailure:",
    "style:", "drift:", "manualNotes:", "commands:", "gaps:"]) {
    assert.match(text, new RegExp(`^${key}`, "m"), `output block must show the ${key} key`);
  }
  // The agent only plans: the fix skill alone runs Gradle and test-verdict.js, and no agent calls Crashlytics.
  assert.doesNotMatch(text, /mcp__|scripts\/test-verdict\.js|scripts\/fix-snapshot\.js/);
  // A throw inside a launched coroutine surfaces only as `Suppressed:` after the assertion, so advanceUntilIdle never gives the crash's red.
  assert.doesNotMatch(text, /advanceUntilIdle/);
  assert.ok(readFixReference("testing-guide.md").includes("crash is thrown inside a launched coroutine and is not callable directly"),
    "testing-guide.md Designing for red is the single source of the launched-coroutine rule");
});

test("regression-validator plans iOS tests from discovery's Xcode facts", () => {
  const text = readFileSync(new URL("regression-validator.md", agentsDir), "utf8");
  const ios = text.slice(text.indexOf("### iOS procedure"), text.indexOf("### Drift"));
  assert.ok(ios.length > 0 && text.includes("### iOS procedure"), "the agent needs an iOS procedure");
  for (const needle of [
    "`xcode`", "`testStack.ios`", "`synchronizedFolders`", "`testables`", "`containerKind`", "`testId`", "`swift-trap`",
    "`@testable import`", "`.swiftpm`", "named like the app target",
    "test target is not a synchronized folder: <testTarget>",
    "no scheme lists a test target for <appTarget>",
    "test file would fall in another target's folder: <path>",
    "no sibling test shows the @testable import module for <testTarget>",
  ]) {
    assert.ok(ios.includes(needle), `the iOS procedure must mention ${needle}`);
  }
  assert.ok(text.includes("| `Platform` |"), "the Inputs table needs a Platform row");
  assert.ok(text.includes("`appTarget`") && text.includes("`testClass`") && text.includes("`style.framework`"));
  assert.ok(text.includes('`xctest` or `swift-testing`'), "style.framework allows both iOS frameworks");
  // Both platforms keep every key: an Android plan shows the iOS keys empty, an iOS plan the Android keys.
  for (const key of ["platform:", "container:", "containerKind:", "scheme:", "testTarget:", "testId:", "appTarget:"]) {
    assert.match(text, new RegExp(`^${key}`, "m"), `output block must show the ${key} key`);
  }
  // Only a Swift trap gives swift-trap; an Objective-C exception is not reproducible in this version.
  assert.ok(ios.includes("Objective-C exception") && ios.includes("`expectedFailure: \"swift-trap\"`"));
  // iOS widens the mapped-path and pathspec charset to `+` and space; everything else stays forbidden.
  assert.ok(text.includes("`A-Z a-z 0-9 . _ - / + and space`"), "rule 4 widens the iOS charset");
  assert.ok(text.includes("never `'`, `$`, a backtick or a `..` segment"), "the forbidden characters stay forbidden");
  assert.ok(text.includes("a Swift string literal"), "crash text in a Swift test file goes only inside a string literal");
  assert.ok(text.includes("```crashpilot-test-file\nimport XCTest"), "the iOS example shows a Swift test file");
  assert.ok(text.includes("iOS <os>"), "iOS devices read `<device>, iOS <os>, ...`");
  // The Android procedure keeps its meaning.
  assert.ok(text.includes("mapped file is not in a main source set: <file>"));
  // Project-structure problems are plan refusals, not "not reproducible": the skill sends every `reproducible: false` to its RCA-only step.
  const target = ios.slice(ios.indexOf("- Test target:"), ios.indexOf("2. **Drift.**"));
  for (const gap of ["test target is not a synchronized folder: <testTarget>", "no scheme lists a test target for <appTarget>",
    "scheme not determinable for <testTarget>", "test target not determinable for <appTarget>"]) {
    const at = target.indexOf(gap);
    assert.ok(at >= 0, `the iOS procedure must give the gap ${gap}`);
    const sentence = target.slice(Math.max(0, at - 200), at + gap.length);
    assert.ok(!sentence.includes("`reproducible: false`"), `the gap ${gap} must not set reproducible: false`);
  }
  // No stale copy of the old wording survives anywhere in the file: one iOS section, one step 1, one Android procedure.
  const count = (needle) => text.split(needle).length - 1;
  assert.equal(count("### iOS procedure"), 1, "### iOS procedure appears once");
  assert.equal(count("1. **Target and scheme.**"), 1, "iOS step 1 appears once");
  assert.equal(count("1. **Module.**"), 1, "the Android procedure appears once");
  assert.equal(count("2. **Drift.** See \"Drift\" below, with the same git commands."), 1, "the iOS Drift step appears once");
  for (const gap of ["test target is not a synchronized folder: <testTarget>", "no scheme lists a test target for <appTarget>",
    "scheme not determinable for <testTarget>", "test target not determinable for <appTarget>"]) {
    for (const line of text.split("\n").filter((l) => l.includes(gap))) {
      assert.ok(!line.includes("reproducible: false"), `no line may pair ${gap} with reproducible: false`);
    }
  }
  assert.ok(target.includes("`reproducible` stays as the crash warrants"), "structure gaps keep reproducible as the crash warrants");
  assert.ok(target.includes("`testTarget` stays named") && target.includes("`testFile` and `testId` are `\"\"`"),
    "a classic test target keeps testTarget named and empties testFile and testId");
  assert.ok(target.includes("the skill refuses the plan when `testFile` is `\"\"`"), "the skill checks testFile for the classic refusal");
  assert.ok(target.includes("`scheme` is `\"\"`") && target.includes("`testTarget` is `\"\"`"), "unresolved scheme or test target is emptied");
  // Ruling 29: a failed git show in Drift step 5 is not a clean drift check.
  const drift = text.slice(text.indexOf("### Drift"), text.indexOf("### Test file"));
  assert.ok(drift.includes("a failed `git show` sets `changed: null`"), "a failed git show must null changed");
  assert.ok(!drift.includes("keeps its step 4 value"), "changed is no longer left at its step 4 value");
  const guide = readFixReference("testing-guide.md");
  assert.ok(guide.slice(guide.indexOf("\n## iOS\n")).includes("no sibling test shows the @testable import module for <testTarget>"),
    "testing-guide.md iOS test stack names the missing-import outcome");
});

const FIX_SCRIPTS = ["discovery", "fix-snapshot", "test-verdict", "xcode-verdict"];
const readFixSkill = () => readFileSync(new URL("fix/SKILL.md", skillsDir), "utf8");
const fixBody = () => {
  const text = readFixSkill();
  return text.slice(text.indexOf("\n---\n", 4) + 5);
};

test("fix skill frontmatter pre-approves only its scripts and read tools, never Write, Edit or Gradle", () => {
  const fields = parseFrontmatter(readFixSkill());
  assert.equal(fields["argument-hint"], "<issue-id or Console URL> [--dry-run]");
  assert.match(fields.description, /iOS/, "the description says fix covers iOS");
  const expected = [
    ...FIX_SCRIPTS.map((name) => `Bash(node "\${CLAUDE_PLUGIN_ROOT}/scripts/${name}.js" *)`),
    // ios-destination.js takes no argument (any argument exits 2), so its entry has no wildcard.
    'Bash(node "${CLAUDE_PLUGIN_ROOT}/scripts/ios-destination.js")',
    "Read", "Glob", "Grep", "Agent",
  ];
  // Each Write, Edit, Gradle run and xcodebuild step must also pass Claude Code's own permission prompt.
  assert.deepEqual(fields["allowed-tools"].split(/, (?=[A-Z])/), expected);
  assert.doesNotMatch(fields["allowed-tools"], /xcodebuild|gradlew|Write|Edit/);
});

test("fix skill quotes the gate texts and option labels verbatim", () => {
  const body = fixBody();
  assert.ok(readFixSkill().split("\n").length < 300, "keep the fix skill under 300 lines");
  for (const needle of [
    "Write `<testFile>` and run `<command>`?",
    "`Write and run` / `Cancel`",
    "Apply this patch to `<files>`?",
    "`Apply patch` / `Cancel`",
    "`<file>` has uncommitted changes; the patch goes on top of them.",
    "<reason>. What next?",
    "`Retry` / `Revert` / `Keep changes`",
    "Run the whole `<module>` unit test task?",
    "`Run suite` / `Skip`",
    "PROVISIONAL — red not yet observed",
    "Designing the regression test…",
    "Pending: Gate 1 (no dialog in this run). Nothing written.",
    "Test file removed; no other files changed.",
    "Cancelled at Gate 1. No files changed.",
    "Patch not applied. What next?",
  ]) {
    assert.ok(body.includes(needle), `fix skill must quote ${needle}`);
  }
});

test("fix skill pins its entry stops, agent and red rules", () => {
  const body = fixBody();
  for (const needle of [
    "Usage: /crashpilot:fix <issue-id or Console URL> [--dry-run]",
    "No saved RCA for `<id>`. Run `/crashpilot:rca <id>`, choose Save, then rerun `/crashpilot:fix <id>`.",
    "Fix needs an in-app frame mapped to a local file; the saved RCA has none (<status>).",
    "Fix needs a Medium or High confidence RCA; this one is Low (<main reason>).",
    "crashpilot:regression-validator",
    "crashpilot-regression",
    "crashpilot-test-file",
    "**only the first**",
    "`expectMatched: true`",
    "\"Judging the verdict\"",
    "\"Running it\"",
    "`timeout` 600000",
    "TEST-<testClass>.xml",
    "the crash line changed since the shipped build and could not be found at HEAD",
    "no polling, no wakeup, no second Agent call",
    "Work silently",
    "No red, no patch",
    // A patch target the snapshot refused could be edited with nothing to revert it to.
    "The patch target could not be snapshotted (<stderr line>)",
    "No Gate 2 without a successful patch-file snapshot",
    "could not check for uncommitted changes",
    "Revert failed for",
    "`None of these`",
  ]) {
    assert.ok(body.includes(needle), `fix skill must mention ${needle}`);
  }
  assert.match(body, /never auto-pick/i);
});

test("fix template is the single source of the fix skill's reasons and stop texts", () => {
  const template = readFixReference("fix-template.md");
  for (const needle of [
    "The test command was not approved",
    "The patch was not fully applied",
    "The patch target could not be snapshotted (<stderr line>)",
    "Fix plan refused: <reason>. Nothing written.",
    "No path chosen. Nothing written.",
    "Snapshot failed (<stderr line>). Nothing written.",
    "could not check for uncommitted changes",
    "Revert failed for <paths> (<stderr line>)",
    "Discovery failed (<stderr line>). Run `/crashpilot:doctor`.",
    "The saved RCA maps the frame to several files; rerun interactively to choose one:",
    "No saved RCA for `<id>`. Run `/crashpilot:rca <id>`, choose Save, then rerun `/crashpilot:fix <id>`.",
    "Fix needs an in-app frame mapped to a local file; the saved RCA has none (<status>).",
    "Fix needs a Medium or High confidence RCA; this one is Low (<main reason>).",
    "Which file ships the crashing class?",
    "The mapped file `<file>` is not under a module's `src/main`; fix supports module main source sets only.",
  ]) {
    assert.ok(template.includes(needle), `fix-template.md must hold ${needle}`);
  }
});

test("fix Rule 2 names its three writes and then no other file, so the new test file is not outside the rule", () => {
  const rule2 = fixBody().split("\n").find((line) => line.startsWith("2. **Writes, and only after their gate.**"));
  assert.ok(rule2, "fix Rule 2 must exist");
  assert.ok(rule2.includes("the patch with Edit, after Gate 2 `Apply patch`, exactly the edits shown, only in files under `<moduleDir>/src/main/`"));
  assert.ok(rule2.includes("No other file: never a build file"));
  assert.doesNotMatch(rule2, /or a file outside `<moduleDir>\/src\/main\/`/, "the test file lives outside src/main and is allowed");
});

test("plan screens say when drift was not checked, without repeating the gap's own prefix", () => {
  const template = readFixReference("fix-template.md");
  assert.ok(template.includes("| Drift not checked (plan screens, `drift.changed: null`) | Drift not checked (<gap>). | translated |"));
  assert.ok(template.includes("the agent's drift gap without its leading `drift not checked: `"));
  assert.ok(template.includes("or drift was not checked>"), "the dry-run screen's drift slot covers the not-checked case");
  const body = fixBody();
  const step5 = body.slice(body.indexOf("## Step 5: Check the plan"), body.indexOf("## Step 6: Not reproducible"));
  assert.ok(step5.includes("`drift.changed: null` (`<to>` unknown, or the check could not run) gives \"Drift not checked (<gap>).\""));
});

test("the red checks read the result file that holds the matched case, nested classes included", () => {
  const step10 = fixBody().slice(fixBody().indexOf("## Step 10: Red"), fixBody().indexOf("## Step 11: Not red"));
  assert.ok(step10.includes("The files are the verdict's `files`"));
  assert.ok(step10.includes("`TEST-<testClass>$<Nested>.xml` for a case in a nested class"));
  const guide = readFixReference("testing-guide.md");
  assert.ok(guide.includes("`TEST-<testClass>$<Nested>.xml` in the same directory when the case is in a nested class"));
});

test("fix warns on the Gate 1 screen when .crashpilot/.gitignore has no * line, and never edits it", () => {
  const line = "`.crashpilot/.gitignore` has no `*` line, so the snapshots may show as untracked files.";
  const template = readFixReference("fix-template.md");
  assert.ok(template.includes(`| ${line} | translated |`));
  assert.ok(template.includes("<gitignore line, only when `.crashpilot/.gitignore` exists without a `*` line>"));
  const step9 = fixBody().slice(fixBody().indexOf("## Step 9: Gate 1"), fixBody().indexOf("## Step 10: Red"));
  assert.ok(step9.includes("First Read `<root>/.crashpilot/.gitignore` (never edit it)."));
  assert.ok(step9.includes(line));
});

test("the dirty-target sentences have one place: the Gate 2 question text", () => {
  const step10 = fixBody().slice(fixBody().indexOf("## Step 10: Red"), fixBody().indexOf("## Step 11: Not red"));
  assert.ok(step10.includes("Its question text holds, in path order, one sentence per patch file"));
  assert.ok(step10.includes("The dirty sentences go nowhere else."));
  const template = readFixReference("fix-template.md");
  assert.ok(template.includes("inside the Gate 2 question text, before \"Apply this patch to `<files>`?\""));
  assert.ok(template.includes("Its question text starts with the dirty-target sentence of each dirty file"));
  assert.doesNotMatch(template, /dirty-target sentence per dirty file before it/, "no second placement before the question");
});

test("a mapped file outside a module's src/main gets its own stop, and test-verdict has no root module", () => {
  const entry = fixBody().slice(fixBody().indexOf("## Step 2: Entry"), fixBody().indexOf("## Step 3: Discovery"));
  assert.ok(entry.includes("The mapped file `<file>` is not under a module's `src/main`; fix supports module main source sets only."));
  for (const kind of ["root-module", "flavor source set", "KMP source set"]) assert.ok(entry.includes(kind), `fix step 2 must name the ${kind} case`);
  assert.ok(entry.includes("status `unsafe path`"), "unsafe characters and `..` keep the unsafe path stop");
  const verdictDoc = readFileSync(new URL("../docs/reference/test-verdict-output.md", import.meta.url), "utf8");
  assert.doesNotMatch(verdictDoc, /root module/, "test-verdict has no root-module moduleDir");
  assert.ok(verdictDoc.includes("with no `.` or `..` segment"));
});

test("saved report keys stay literal in every language, and fix keys only on them", () => {
  // Fix reads the saved report, which rca writes in the user's language; a translated key would break every entry check.
  const keys = [
    "`Blamed exception (`", "`chosen`", "`found`", "`ambiguous`", "`weak-match`", "`not-found`", "`not-in-app`",
    "`High`", "`Medium`", "`Low`", "`boundary <hash>`", "`boundary unknown`", "`(toVersion)`", "`(fromVersion)`", "`(toVersion, fromVersion)`",
  ];
  const template = readFixReference("rca-template.md");
  const rules = template.slice(template.indexOf("## Rules"), template.indexOf("## Citation formats"));
  assert.ok(rules.includes("never translated, even when the labels around them are"), "rca-template.md Rules must keep the report keys literal");
  for (const key of keys) assert.ok(rules.includes(key), `rca-template.md Rules must list the literal key ${key}`);
  assert.ok(template.includes("Chosen cell is `chosen`"), "the saved Frames table marks the chosen row with a literal token");
  const rca = readFileSync(new URL("rca/SKILL.md", skillsDir), "utf8");
  const save = rca.slice(rca.indexOf("## Step 9: Save"), rca.indexOf("## Follow-up questions"));
  assert.ok(save.includes("except its report keys, which stay literal"), "rca step 9.1 must keep the report keys literal");
  for (const key of ["`Blamed exception (`", "`chosen`", "`High`", "`Medium`", "`Low`", "`boundary <hash>`", "`boundary unknown`"]) {
    assert.ok(save.includes(key), `rca step 9.1 must name ${key}`);
  }
  const body = fixBody();
  const entry = body.slice(body.indexOf("## Step 2: Entry"), body.indexOf("## Step 3: Discovery"));
  assert.ok(entry.includes("Key only on its literal report keys"), "fix step 2 must key only on the literal report keys");
  assert.ok(entry.includes("Chosen cell starts with `chosen`"));
  assert.ok(entry.includes("the Locate status is not `found` or `ambiguous`"), "any other status text stops fix");
  assert.ok(entry.includes("The Confidence level word is not `High` or `Medium`"), "any other level word stops fix");
});

test("fix inputs: the saved report's boundary rows are parseable and the verdict marker is never touched", () => {
  // The fix skill takes `<to>` from the toVersion release-boundary row of the saved report.
  const rcaTemplate = readFixReference("rca-template.md");
  assert.ok(rcaTemplate.includes("`boundary <hash>`"), "rca-template.md must fix the boundary row result format");
  assert.ok(rcaTemplate.includes("`boundary unknown`"));
  // One run serves both versions when their name parts match, so its row carries both markers.
  for (const marker of ["`(toVersion)`", "`(fromVersion)`", "`(toVersion, fromVersion)`"]) {
    assert.ok(rcaTemplate.includes(marker), `rca-template.md must give the row marker ${marker}`);
  }
  assert.ok(rcaTemplate.includes("literal, never translated"), "the row prefix and markers are parsed, so they stay literal");
  assert.ok(fixBody().includes("marked `(toVersion)` or `(toVersion, fromVersion)`"), "fix must accept both toVersion markers");
  const verdictDoc = readFileSync(new URL("../docs/reference/test-verdict-output.md", import.meta.url), "utf8");
  assert.doesNotMatch(verdictDoc, /touches it/, "the caller never touches the --after marker");
  const agent = readFileSync(new URL("regression-validator.md", agentsDir), "utf8");
  assert.ok(agent.includes("skip the rest of this step"), "a failed git show ends the headLine search");
});

test("fix skill runs each script in the pre-approved quoted form, with the four snapshot forms", () => {
  const body = fixBody();
  for (const needle of [
    `node "\${CLAUDE_PLUGIN_ROOT}/scripts/discovery.js" '<root>'`,
    `node "\${CLAUDE_PLUGIN_ROOT}/scripts/fix-snapshot.js" save '<root>' '<issueId>' --fresh '<testFile>'`,
    `node "\${CLAUDE_PLUGIN_ROOT}/scripts/fix-snapshot.js" save '<root>' '<issueId>' '<path>'`,
    `node "\${CLAUDE_PLUGIN_ROOT}/scripts/fix-snapshot.js" mark '<root>' '<issueId>' '<path>'`,
    `node "\${CLAUDE_PLUGIN_ROOT}/scripts/fix-snapshot.js" restore '<root>' '<issueId>'`,
    `node "\${CLAUDE_PLUGIN_ROOT}/scripts/fix-snapshot.js" status '<root>' '<issueId>'`,
    `node "\${CLAUDE_PLUGIN_ROOT}/scripts/test-verdict.js" '<root>' '<moduleDir>' '<testTask>' '<testClass>' '--after=<relpath>' '--expect=<expectedFailure>'`,
    "./gradlew '<module>:<testTask>' --tests '<testClass>'",
  ]) {
    assert.ok(body.includes(needle), `fix skill must show ${needle}`);
  }
});

test("fix marks what it wrote, and Revert keeps a file changed outside CrashPilot", () => {
  // Ruling 23: restore overwrites only the bytes CrashPilot marked, so the user's edits made during the run survive.
  const body = fixBody();
  for (const needle of [
    "**Mark what you wrote.**",
    "`fix-snapshot.js mark` with `<testFile>`",
    // Ruling 28: mark after each Edit, so a user edit made while a later Edit prompt is open is never marked as CrashPilot's.
    "right after each patch Edit that changed its file",
    "`changed outside CrashPilot`",
    "The written files could not be recorded, so Revert cannot remove them (<stderr line>)",
    "Kept <paths>: changed outside CrashPilot during the run, so Revert left them as they are.",
  ]) {
    assert.ok(body.includes(needle), `fix skill must mention ${needle}`);
  }
  const template = readFixReference("fix-template.md");
  for (const needle of [
    "| Kept after a restore (`failed` reason `changed outside CrashPilot`) | Kept <paths>: changed outside CrashPilot during the run, so Revert left them as they are. | translated |",
    "| `fix-snapshot.js mark` refused, after the test Write or the patch Edits | The written files could not be recorded, so Revert cannot remove them (<stderr line>) |",
  ]) {
    assert.ok(template.includes(needle), `fix-template.md must hold ${needle}`);
  }
  const doc = readFileSync(new URL("../docs/reference/fix-snapshot-output.md", import.meta.url), "utf8");
  for (const needle of ["node scripts/fix-snapshot.js mark '<root>' '<issueId>' '<relpath>'...", "`changed outside CrashPilot`", "`path is not in the snapshot`", "`marked`"]) {
    assert.ok(doc.includes(needle), `fix-snapshot-output.md must document ${needle}`);
  }
});

test("fix skill never commits, never writes git, and calls no Crashlytics tool", () => {
  const body = fixBody();
  assert.ok(body.includes("Never `git commit`"));
  // `git checkout` and `git stash` lose or hide the user's uncommitted work; they may only appear as prohibitions.
  for (const write of ["`git checkout`", "`git stash`"]) {
    const lines = body.split("\n").filter((line) => line.includes(write));
    assert.ok(lines.length > 0, `fix skill must forbid ${write}`);
    for (const line of lines) assert.match(line, /\bnever\b/i, `${write} only in a "never" sentence: ${line}`);
  }
  assert.ok(body.includes("no Crashlytics"), "fix skill must say it calls no Crashlytics tool");
  assert.doesNotMatch(body, /mcp__|crashlytics_[a-z_]+/, "fix skill must not name a Crashlytics MCP tool");
  // The written test file and the patched file are the freshness markers; a `touch` is a write the gates never approved.
  assert.match(body, /[Nn]ever `touch`/);
});

test("fix references fence the test file in its own language and give the drift wording", () => {
  const template = readFixReference("fix-template.md");
  assert.ok(template.includes("```<kotlin|java>"), "fix-template.md must fence the test file with its language");
  assert.ok(template.includes("the crash line changed since the shipped build and could not be found at HEAD"));
  assert.ok(template.includes("working tree differs from the shipped build at line <L>"));
  const guide = readFixReference("testing-guide.md");
  assert.ok(guide.includes("A `.java` test always goes under `src/test/java/`"));
  const agent = readFileSync(new URL("regression-validator.md", agentsDir), "utf8");
  assert.ok(agent.includes("`apply false`"), "a root apply false is not Kotlin evidence");
  assert.ok(agent.includes("`kotlin-android`"), "the legacy Kotlin plugin id counts");
});

test("README says fix asks permission for each write and run", () => {
  const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
  assert.ok(readme.includes("Claude Code asks you to approve each test write, patch edit and Gradle run"));
});

test("README says fix covers iOS Swift traps", () => {
  const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
  assert.ok(readme.includes("Swift trap"), "README must say iOS fix covers Swift traps");
  assert.ok(readme.includes("xcodebuild step"), "README must say each xcodebuild step asks for approval");
  assert.doesNotMatch(readme, /fix is Android only|does not support iOS reports/);
});

test("iOS destination is part of <base>, so a testCommand that sets one is not given a second", () => {
  const guide = readFixReference("testing-guide.md");
  const ios = guide.slice(guide.indexOf("\n## iOS\n"));
  assert.ok(!ios.includes("-destination '<dest>'"), "the Build and Test forms must not add a second -destination");
  assert.ok(ios.includes("as a separate argument"), "-destination is detected as a separate argument, not a substring");
  assert.ok(ios.includes("`<base> build-for-testing -quiet -resultBundlePath '<bundle>'`"));
  assert.ok(ios.includes("`<base> test-without-building -quiet '-only-testing:<testTarget>/<testId>' -resultBundlePath '<bundle>'`"));
});

test("fix template defines the iOS failure screen's second line for every iOS cause", () => {
  const template = readFixReference("fix-template.md");
  const table = template.slice(template.indexOf("The second line depends on the cause:"), template.indexOf("The line is `<Runner>: <line>`"));
  for (const needle of [
    "| iOS verdict (`not-run`, `no-tests`, `build-failed`, `crash-unreadable`, `red` after the patch) | Verdict: `<status>` |",
    "| Build `unreadable` (iOS) | Verdict: none (the build result could not be read) |",
    "| Bash timeout, build step (iOS) | Verdict: none (the build timed out after 10 minutes) |",
    "| `xcode-verdict.js` exit non-zero | Verdict: none (<its stderr line>) |",
  ]) {
    assert.ok(table.includes(needle), `the second-line table must hold ${needle}`);
  }
  assert.ok(template.includes('or "no output line" when'), "the iOS decisive line falls back to \"no output line\"");
});

const fixSection = (from, to) => {
  const body = fixBody();
  const start = body.indexOf(from);
  assert.ok(start >= 0, `fix skill must have ${from}`);
  const end = to ? body.indexOf(to, start) : body.length;
  assert.ok(end > start, `fix skill must have ${to} after ${from}`);
  return body.slice(start, end);
};

test("fix skill runs the iOS steps in the pre-approved quoted form", () => {
  const body = fixBody();
  for (const needle of [
    `node "\${CLAUDE_PLUGIN_ROOT}/scripts/ios-destination.js"`,
    `node "\${CLAUDE_PLUGIN_ROOT}/scripts/xcode-verdict.js" next-bundle '<root>' '--issue=<issueId>'`,
    `node "\${CLAUDE_PLUGIN_ROOT}/scripts/xcode-verdict.js" build-result '<root>' '--bundle=<relpath>'`,
    `node "\${CLAUDE_PLUGIN_ROOT}/scripts/xcode-verdict.js" verdict '<root>' '--bundle=<relpath>' '--test-id=<testId>' '--expect=swift-trap' '--crash-file=<basename>'`,
    "'--crash-symbol=<symbol>'",
    "xcodebuild <container> -scheme '<scheme>'",
    "-destination '<destination>'",
    "<base> build-for-testing -quiet -resultBundlePath '<bundle>'",
    "<base> test-without-building -quiet '-only-testing:<testTarget>/<testId>' -resultBundlePath '<bundle>'",
    "'-only-testing:<testTarget>'",
    "\"iOS test command\"",
    "\"iOS running it\"",
    "\"iOS judging the verdict\"",
  ]) {
    assert.ok(body.includes(needle), `fix skill must show ${needle}`);
  }
  // Every xcodebuild step gets a fresh bundle (an existing path exits 64), and only the scripts judge the steps.
  const run = body.split("\n").find((line) => line.includes("**iOS run**"));
  assert.ok(run, "fix skill must define the iOS run");
  const order = ["`next-bundle`", "the build step", "`build-result`", "`next-bundle`", "the test step", "`verdict`"];
  let at = -1;
  for (const step of order) {
    const next = run.indexOf(step, at + 1);
    assert.ok(next > at, `the iOS run must have ${step} after the previous step: ${run}`);
    at = next;
  }
  const step12 = fixSection("## Step 12: Green", "## Step 13: Failure path");
  assert.ok(step12.includes("Run the whole `<testTarget>` test target?"), "the iOS suite question");
  assert.ok(step12.includes("after a fresh build step"), "the iOS suite builds first");
  for (const verdict of ["`reproduces: true`", "'--crash-line=<L>'"]) {
    assert.ok(fixSection("## Step 10: Red", "## Step 11: Not red").includes(verdict), `fix step 10 must name ${verdict}`);
  }
  assert.ok(body.includes("Write `<testFile>`, then build and run `<testId>`?"), "the iOS Gate 1 question");
});

test("fix skill takes the platform from the report's Console uri", () => {
  const entry = fixSection("## Step 2: Entry", "## Step 3: Discovery");
  for (const needle of ["Console uri", "`ios:<bundle>`", "third", "`A-Z a-z 0-9 . _ - / + space`", "`.swift`",
    "`Pods`", "`Carthage`", "`SourcePackages`", "`.build`", "`DerivedData`",
    "The mapped file `<file>` is not an app Swift source file; iOS fix supports `.swift` files outside dependency folders only."]) {
    assert.ok(entry.includes(needle), `fix step 2 must mention ${needle}`);
  }
  const stop = "iOS fix is not available in this version; Android only.";
  assert.ok(!readFixSkill().includes(stop), "fix accepts iOS reports");
  assert.ok(!readFixReference("fix-template.md").includes(stop), "the template drops the iOS stop row");
  assert.ok(!fixSection("## Step 1: Args", "## Step 2: Entry").includes("`ios:`"), "step 1 no longer stops on an ios: URL");
  assert.ok(readFixReference("fix-template.md").includes(
    "The mapped file `<file>` is not an app Swift source file; iOS fix supports `.swift` files outside dependency folders only."));
  const discovery = fixSection("## Step 3: Discovery", "## Step 4: Delegate");
  for (const needle of ["`xcode`", "`testStack.ios`"]) {
    assert.ok(discovery.includes(needle), `fix step 3 must mention ${needle}`);
  }
  assert.ok(!discovery.includes("ios-destination.js"), "the destination lookup is not in discovery (Ruling 5)");
  assert.ok(!discovery.includes("No iPhone simulator"), "the simulator stop is not in discovery (Ruling 5)");
  assert.ok(fixSection("## Step 4: Delegate", "## Step 5: Check the plan").includes("Platform"), "the agent gets the platform");
});

test("fix looks up the iOS destination after the plan checks, only for a reproducible plan (Ruling 5)", () => {
  const step5 = fixSection("## Step 5: Check the plan", "## Step 6: Not reproducible");
  for (const needle of [
    "`ios-destination.js`",
    "`reproducible: true`",
    "`-destination` as a separate argument",
    "``not available (<stderr line>)``",
    "With `--dry-run` a failed lookup does not stop",
    "No iPhone simulator is available (<stderr line>). Nothing written.",
    "before Gate 1",
  ]) {
    assert.ok(step5.includes(needle), `fix step 5 must mention ${needle}`);
  }
  assert.ok(step5.indexOf("With `reproducible: false`, go to step 6") < step5.indexOf("`ios-destination.js`"), "a not-reproducible plan goes to step 6 before any lookup");
  assert.ok(step5.indexOf("`testCommand` is set and breaks") < step5.indexOf("`ios-destination.js`"), "the lookup follows the plan checks");
  assert.ok(step5.indexOf("`ios-destination.js`") < step5.indexOf("Drift, on every plan screen"), "the lookup comes before the drift paragraph");
  const template = readFixReference("fix-template.md");
  assert.ok(template.includes("``not available (<stderr line>)`` when the lookup failed in `--dry-run`"), "the Destination row has the dry-run form");
  assert.ok(readFixSkill().includes("the stdout line of `ios-destination.js` (step 5;"), "the Commands bullet points at step 5");
});

test("fix skill checks the iOS plan before any write", () => {
  const step5 = fixSection("## Step 5: Check the plan", "## Step 6: Not reproducible");
  for (const needle of [
    "`^[A-Za-z_][A-Za-z0-9_]*\\/[A-Za-z_][A-Za-z0-9_]*\\(\\)$`",
    "`unit-test`",
    "synchronized folder",
    "another target's folder",
    "`swift-trap`",
    "the test target `<testTarget>` is not a synchronized folder, so a new test file would not be compiled",
    "the agent's gap",
  ]) {
    assert.ok(step5.includes(needle), `fix step 5 must check ${needle}`);
  }
  // A structure refusal comes before the missing-test-file-block stop, so the user sees the refusal reason.
  const step4 = fixSection("## Step 4: Delegate", "## Step 5: Check the plan");
  assert.ok(step4.includes("`testFile`, `testId`, `scheme` or `testTarget` is `\"\"`"), "step 4 sends a structure gap to the step 5 refusal");
});

test("fix skill keeps the iOS patch inside the app's sources", () => {
  const rule2 = fixBody().split("\n").find((line) => line.startsWith("2. **Writes, and only after their gate.**"));
  for (const needle of ["`.swift`", "`.m`", "`.mm`", "`.h`", "`project.pbxproj`", "`*.xcscheme`", "`*.xcconfig`", "`Info.plist`",
    "`Package.swift`", "`Podfile*`", "at most 3"]) {
    assert.ok(rule2.includes(needle), `fix Rule 2 must name ${needle}`);
  }
  const rules = fixSection("## Rules for every step", "### Can you ask the user?");
  assert.ok(rules.includes("`xcode-verdict.js`"), "red and green come only from the verdict scripts");
  assert.match(rules, /xcodebuild's exit code/, "xcodebuild's exit code is never a verdict");
});

test("fix skill lists the iOS common mistakes", () => {
  const mistakes = fixSection("## Common mistakes");
  for (const needle of ["`build-failed`", "added flags", "exit 65", "`next-bundle`", "synchronized folder"]) {
    assert.ok(mistakes.includes(needle), `fix common mistakes must name ${needle}`);
  }
  assert.ok(readFixSkill().split("\n").length < 500, "keep the fix skill under 500 lines");
});

test("fix stops say unreadable for a report word it cannot read (Ruling 25)", () => {
  const entry = fixSection("## Step 2: Entry", "## Step 3: Discovery");
  assert.ok(entry.includes("the literal `unreadable` in place of"), "fix step 2 must print `unreadable`, not the raw word");
  assert.ok(entry.includes("in place of `Low`"), "an unreadable Confidence word is not called Low");
  assert.ok(readFixReference("fix-template.md").includes("| Unreadable Locate status or Confidence word | `unreadable` in place of `<status>`, or of `Low` | literal | — |"));
});

test("fix names its own unrecorded file on Revert and marks after each Edit (Rulings 26 and 28)", () => {
  const line = "Kept <paths>: written by CrashPilot but not recorded, so Revert left them as they are.";
  assert.ok(fixBody().includes(line), "fix Rule 9 must give the unrecorded line");
  assert.ok(readFixReference("fix-template.md").includes(`| ${line} | translated |`), "fix-template.md Fixed texts must hold the unrecorded line");
  assert.ok(!fixBody().includes("those files once"), "mark runs after each Edit, not once after all");
  const step10 = fixSection("## Step 10: Red", "## Step 11: Not red");
  assert.ok(step10.includes("right after each patch Edit that changed its file"));
  assert.ok(step10.includes("no further Edit"), "a refused mark stops the remaining Edits");
});

test("fix references define the carried iOS texts", () => {
  const template = readFixReference("fix-template.md");
  for (const needle of [
    "| Gate 1 (iOS) | Write `<testFile>`, then build and run `<testId>`? | translated | `Write and run` / `Cancel` |",
    "| No simulator (iOS) | No iPhone simulator is available (<stderr line>). Nothing written. | translated | — |",
    "the agent's project-structure gap, verbatim",
    "`no scheme lists a test target for <appTarget>`",
    "`scheme not determinable for <testTarget>`",
    "`test target not determinable for <appTarget>`",
    "| Destination | `<destination>`, or from `testing.testCommand` when it sets its own `-destination`, or ``not available (<stderr line>)`` when the lookup failed in `--dry-run` |",
    "| Gradle verdict (`not-run`, `stale`, `no-tests`, `red` after the patch) |",
    "`build-failed` from `verdict`",
    "The `<testTarget>` test target did not build; the regression test was green",
    "Suite: `<testTarget>` failed; regression test green",
    "Suite: `<testTarget>` <passed|skipped>",
    "or its `git show` failed",
    "`next-bundle` gives each step its path right before it runs",
  ]) {
    assert.ok(template.includes(needle), `fix-template.md must hold ${needle}`);
  }
  const guide = readFixReference("testing-guide.md");
  const ios = guide.slice(guide.indexOf("\n## iOS\n"));
  assert.ok(ios.includes("it is the base: verbatim, plus the destination"), "testCommand gets the destination appended");
  assert.ok(ios.includes("No iPhone simulator is available (<stderr line>). Nothing written."), "the guide gives the simulator stop, not a plan refusal");
  assert.ok(!ios.includes("exits non-zero, refuse the plan with its stderr line"));
  assert.ok(ios.includes("The `<testTarget>` test target did not build; the regression test was green"), "the suite's build step has its failure");
  const agent = readFileSync(new URL("regression-validator.md", agentsDir), "utf8");
  assert.ok(agent.includes("`fakes` or `none` on iOS"), "iOS style.mocking is fakes or none");
  assert.ok(agent.includes("when `reproducible` is `false` or they are unresolved"));
  const step5 = agent.slice(agent.indexOf("5. **Siblings and framework.**"), agent.indexOf("6. **Reproducibility.** Apply \"iOS reproducibility\""));
  assert.ok(step5.includes("skip this step"), "an open structure gap skips the iOS siblings step");
  assert.ok(step5.includes("`reproducible` follows the crash alone"));
});

test("final review fixes: guide, template, skill, agent and docs agree on iOS destination, testCommand and ownership rules", () => {
  const guide = readFixReference("testing-guide.md");
  const ios = guide.slice(guide.indexOf("\n## iOS\n"));
  assert.ok(!ios.includes("fix stops before planning"), "the guide no longer stops before planning on a lookup failure");
  for (const needle of ["not available (<stderr line>)", "Apply mode stops before Gate 1", "only when `reproducible` is `true`"]) {
    assert.ok(ios.includes(needle), `the guide's destination rule must say ${needle}`);
  }
  for (const needle of ["replaces the whole base", "-project", "-workspace", "-scheme", "testing.testCommand needs -project or -workspace and -scheme", "one platform per repo"]) {
    assert.ok(ios.includes(needle), `the guide's iOS test command must say ${needle}`);
  }
  assert.ok(ios.includes("or `xcode-verdict.js` exits non-zero"), "the iOS verdict table says exits non-zero");
  assert.ok(!ios.includes("xcode-verdict.js` exit 1"), "no iOS exit 1 wording");
  assert.ok(guide.includes("or `test-verdict.js` exit 1."), "the Android wording is unchanged");
  assert.ok(ios.includes("`skills/rca/SKILL.md`") && !ios.includes("(`rca-template.md`)"), "the symbol reduction lives in the rca skill");
  assert.ok(ios.includes("may be passed unreduced") && ios.includes("`parseIosSymbol`") && ios.includes("300 characters"), "an unreduced Frames symbol is accepted");

  const template = readFixReference("fix-template.md");
  assert.ok(template.includes("testing.testCommand needs -project or -workspace and -scheme"), "the template has the refusal reason");
  assert.ok(template.includes("the full base: `-project` or `-workspace`, `-scheme`, then the settings"), "build-failed points at the base shape");

  const skill = readFixSkill();
  const step5 = fixSection("## Step 5: Check the plan", "## Step 6: Not reproducible");
  assert.ok(step5.includes("testing.testCommand needs -project or -workspace and -scheme"), "step 5 refuses a testCommand with no container or scheme");
  const ownership = "the folder path followed by `/` is a prefix of the file path; longest match wins; a file listed in that folder's `excludedFiles` does not count";
  assert.ok(step5.includes(ownership), "step 5 defines folder ownership");
  assert.ok(readFileSync(new URL("regression-validator.md", agentsDir), "utf8").includes(ownership), "the agent defines folder ownership the same way");
  assert.ok(skill.includes("A screen starts its message and its end line ends the run: no intro, recap, bullets or advice."), "the output contract");
  assert.ok(skill.includes("| An intro, recap, bullets or advice around a screen |"), "common mistakes has the screen-wrapping row");
  assert.ok(skill.split("\n").length < 500);

  const config = readFileSync(new URL("../docs/reference/crashpilot-config.md", import.meta.url), "utf8");
  for (const needle of ["replaces the whole base", "-scheme", "-project", "-workspace", "-resultBundlePath", "-only-testing", "-destination", "DemoShop", "SWIFT_ENABLE_EXPLICIT_MODULES=NO", "one platform"]) {
    assert.ok(config.includes(needle), `crashpilot-config.md must say ${needle}`);
  }
  assert.ok(config.startsWith("---\ntype: config\ndoc_kind: reference\n"), "the config doc stays a reference");
  const snapshot = readFileSync(new URL("../docs/reference/fix-snapshot-output.md", import.meta.url), "utf8");
  assert.ok(snapshot.includes("right after each patch edit that changed its file") && !snapshot.includes("applies the patch edits"), "the snapshot doc follows Ruling 28");
});

test("screens print the issue title verbatim and never fence a screen", () => {
  const rulesOf = (text) => {
    const start = text.indexOf("## Rules");
    return text.slice(start, text.indexOf("\n## ", start + 1));
  };
  const fix = rulesOf(readFileSync(new URL("../references/fix-template.md", import.meta.url), "utf8"));
  const rca = rulesOf(readFileSync(new URL("../references/rca-template.md", import.meta.url), "utf8"));
  const literal = fix.split("\n").find((line) => line.startsWith("- Literal, never translated or reworded:"));
  assert.ok(literal, "fix-template.md keeps its literal bullet");
  for (const needle of ["`<issue title>`", "`<subtitle>`"]) assert.ok(literal.includes(needle), `the literal bullet names ${needle}`);
  const title = "`<issue title>` is the issue `title` verbatim, its leading `[<LIBRARY>]` part and letter case included";
  const fence = "The fence around a screen in this template is not part of the screen: print the screen as plain text, and fence only the code and diff blocks inside it. Never fence one screen line or the whole screen.";
  const firstLine = "A screen's first line starts with `<issue title>`: no label, word or other text goes before it, in any language.";
  for (const [name, rules] of [["fix-template.md", fix], ["rca-template.md", rca]]) {
    assert.ok(rules.includes(title), `${name} pins the title`);
    assert.ok(rules.includes(fence), `${name} has the fence rule`);
    assert.ok(rules.includes(firstLine), `${name} puts nothing before the title on the first line`);
  }
  assert.ok(fix.includes("`[DemoShop] CartViewModel.swift - CartViewModel.applyCoupon(expired:)`"), "fix-template.md gives the synthetic title example");
});

const readRepo = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const FRONTMATTER_KEYS = ["type", "doc_kind", "title", "description", "tags"];

function assertReferenceFrontmatter(name, text) {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(text);
  assert.ok(match, `${name} starts with frontmatter`);
  const keys = match[1].split("\n").map((line) => line.split(":")[0]);
  assert.deepEqual(keys, FRONTMATTER_KEYS, `${name} has exactly the WEG frontmatter keys`);
  assert.ok(match[1].includes("doc_kind: reference"), `${name} is a reference doc`);
}

test("xcode-verdict-output.md documents every status and usage line of the script", () => {
  const doc = readRepo("docs/reference/xcode-verdict-output.md");
  assertReferenceFrontmatter("xcode-verdict-output.md", doc);
  const source = readRepo("scripts/lib/xcode-verdict.js");
  const statuses = new Set([...source.matchAll(/status: ([^,}]+)/g)].flatMap((m) => [...m[1].matchAll(/'([a-z-]+)'/g)].map((s) => s[1])));
  assert.deepEqual([...statuses].sort(), ["build-failed", "built", "crash-unreadable", "green", "no-tests", "not-run", "red", "unreadable"]);
  for (const status of statuses) assert.ok(doc.includes(`\`${status}\``), `the doc names status ${status}`);
  const usages = [...readRepo("scripts/xcode-verdict.js").matchAll(/'(?:usage: | {7})(xcode-verdict\.js [^']+)'/g)].map((m) => m[1]);
  assert.equal(usages.length, 3);
  for (const usage of usages) assert.ok(doc.includes(usage), `the doc shows ${usage}`);
  for (const needle of [".crashpilot/xcresult/<safe-id>/run-<n>.xcresult", "`reproduces`", "`errorCount`", "`firstError`", "crashpilot-xcode-verdict:"]) {
    assert.ok(doc.includes(needle), `the doc names ${needle}`);
  }
});

test("ios-destination-output.md documents the output, pick order and exit codes", () => {
  const doc = readRepo("docs/reference/ios-destination-output.md");
  assertReferenceFrontmatter("ios-destination-output.md", doc);
  const source = readRepo("scripts/ios-destination.js");
  for (const message of ["no available iPhone simulator", "could not list simulators with xcrun simctl"]) {
    assert.ok(source.includes(`'${message}'`), `the script still says ${message}`);
    assert.ok(doc.includes(`\`crashpilot-ios-destination: ${message}\``), `the doc quotes ${message}`);
  }
  for (const needle of ["`id=<UDID>`", "| 0 |", "| 1 |", "| 2 |", "booted", "highest", "30 s"]) assert.ok(doc.includes(needle), `the doc names ${needle}`);
});

test("release-boundary-output.md covers the iOS version literals", () => {
  const doc = readRepo("docs/reference/release-boundary-output.md");
  for (const needle of ["MARKETING_VERSION", "CFBundleShortVersionString", "`*.pbxproj`", "`*.xcconfig`", "`*.plist`", "`*project.yml`", "`*Project.swift`", "`Tuist/**`", "previous line"]) {
    assert.ok(doc.includes(needle), `release-boundary-output.md names ${needle}`);
  }
});

test("E final review: the iOS reference docs follow the script behaviour, and the skills keep the title literal", () => {
  const verdict = readRepo("docs/reference/xcode-verdict-output.md");
  for (const needle of [
    "followed by the three usage lines",
    "quotes the option as given",
    "are set only when the status is `red`",
    "`<basename>: <message>`",
    "and the build results do not say failed",
    "`errorCount` above 0",
    "only when the case crashed",
  ]) assert.ok(verdict.includes(needle), `xcode-verdict-output.md says ${needle}`);
  assert.ok(!verdict.includes("`<reason>` is a fixed phrase. It never contains a path or tool output."), "the doc no longer promises one fixed phrase for every usage error");
  const destination = readRepo("docs/reference/ios-destination-output.md");
  for (const needle of ["`.iOS-<major>`", "parses but has no `devices` object"]) assert.ok(destination.includes(needle), `ios-destination-output.md says ${needle}`);
  assert.ok(readRepo("docs/reference/release-boundary-output.md").includes("The keys are not scoped per file type"), "release-boundary-output.md says the keys apply to every version file");
  const fixLiteral = readRepo("skills/fix/SKILL.md").split("\n").find((line) => line.startsWith("- Option labels, `Designing the regression test… the result appears here by itself; no need to type anything.`"));
  assert.ok(fixLiteral.includes("the issue title and subtitle"), "the fix skill's literal list names the issue title and subtitle");
  assert.ok(readRepo("skills/rca/SKILL.md").includes("The Issue section's `title` and `subtitle` stay literal too, because fix prints the title."), "rca Save keeps the issue title and subtitle literal");
  assert.ok(readRepo("references/rca-template.md").includes("The Issue section's `title` and `subtitle` are verbatim too"), "rca-template keeps the saved Issue section title verbatim");
});

test("screens print no step label, and the background line says the result follows", () => {
  const rule = "Never write a step number, step title or other progress label: the steps are for you, not the screen.";
  const rcaLine = "Investigating code and git history… the result appears here by itself; no need to type anything.";
  const fixLine = "Designing the regression test… the result appears here by itself; no need to type anything.";
  const rca = readRepo("skills/rca/SKILL.md");
  const fix = readRepo("skills/fix/SKILL.md");
  const template = readRepo("references/fix-template.md");
  for (const [name, text] of [["rca", rca], ["fix", fix]]) {
    assert.ok(text.includes(rule), `${name} forbids step labels`);
    assert.ok(text.includes("| Printing `Step N` or a step title |"), `${name} lists step labels as a common mistake`);
  }
  assert.ok(rca.includes(`\`${rcaLine}\``), "rca prints the new background line");
  assert.ok(fix.includes(`\`${fixLine}\``), "fix prints the new background line");
  assert.ok(template.includes(`| Background line | ${fixLine} | literal | — |`), "fix-template lists the new background line as literal");
  for (const [name, text] of [["rca", rca], ["fix", fix], ["fix-template", template]]) {
    assert.ok(!/`(Investigating code and git history|Designing the regression test)…`/.test(text), `${name} no longer has the bare background line`);
  }
});

test("evidence hygiene: copied hashes, redacted field names, approval wording", () => {
  assert.ok(readRepo("agents/crash-investigator.md").includes("Copy every commit hash exactly as git printed it; never retype or shorten one by hand."), "the investigator copies hashes verbatim");
  assert.ok(readRepo("references/rca-template.md").includes("Name a redacted field without a trailing colon (the `ipAddress` field), never `key:` followed by prose: save-time redaction masks from the colon to the end of the line."), "rca-template keeps prose out of a key: span");
  const readme = readRepo("README.md");
  assert.ok(!readme.includes("asks you to approve each call"), "README no longer promises an approval prompt for every call");
  assert.ok(readme.includes("Claude Code may ask you to approve each call, unless your permission rules already allow it."), "README says approval depends on permission rules");
});

const KNOWN_LIMITS = [
  "iOS: only Swift traps get a fix. Objective-C exceptions and other crash kinds get the RCA with manual repro notes.",
  "One `testing.testCommand` per project: a repository with both an Android and an iOS app cannot set one per platform yet.",
  "Triage samples at most one event per top issue, so its Confidence is usually Medium at best.",
  "Flutter, React Native and Kotlin Multiplatform are detected but not analysed.",
];

test("README lists triage and the known limits", () => {
  const readme = readRepo("README.md");
  assert.ok(readme.includes("| `/crashpilot:triage [--app <appId>] [--top <n>]` |"), "README has a triage row");
  const limits = readme.slice(readme.indexOf("## Known limits"));
  assert.ok(readme.includes("## Known limits"), "README has a Known limits section");
  for (const bullet of KNOWN_LIMITS) assert.ok(limits.includes(`- ${bullet}`), `Known limits: ${bullet}`);
  assert.ok(!readme.includes("once the repository is public"), "README no longer says the repo is not public");
});

test("triage-score output doc matches the script", () => {
  const doc = readRepo("docs/reference/triage-score-output.md");
  assertReferenceFrontmatter("triage-score-output.md", doc);
  assert.ok(readRepo("docs/reference/index.md").includes("(triage-score-output.md)"), "the reference index links the doc");
  const script = readRepo("scripts/triage-score.js") + readRepo("scripts/lib/triage-score.js");
  const messages = [...script.matchAll(/fail\(stderr, '([^']+)'/g), ...script.matchAll(/new TypeError\('([^']+)'\)/g)].map((m) => m[1]);
  assert.ok(messages.length >= 3, "messages were read from the script");
  for (const message of messages) assert.ok(doc.includes(message), `doc quotes ${message}`);
  for (const needle of ["usage: triage-score.js <input.json>", "could not score the input", "id must be a string", "impactedUsers must be a non-negative number"]) {
    assert.ok(script.includes(needle) && doc.includes(needle), `doc and script share ${needle}`);
  }
  for (const needle of ["crashpilot-triage-score:", "`available`", "`unavailable`", "`P0`", "`P3`", "`blastRadius.acceleration`", "`blastRadius.criticalFlow`", "`confidence.level`", "| 0 |", "| 1 |", "| 2 |"]) {
    assert.ok(doc.includes(needle), `doc says ${needle}`);
  }
});

test("the reference index and README point at the iOS docs", () => {
  const index = readRepo("docs/reference/index.md");
  for (const file of ["xcode-verdict-output.md", "ios-destination-output.md"]) assert.ok(index.includes(`(${file})`), `index links ${file}`);
  const readme = readRepo("README.md");
  assert.ok(readme.includes("(docs/reference/crashpilot-config.md"), "README links the config doc");
  assert.ok(readme.includes("slice 4 done"), "README status says slice 4 is done");
});
