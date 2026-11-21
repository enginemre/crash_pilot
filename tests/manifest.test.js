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

test("platform rules reference has Android rules and an iOS placeholder", () => {
  const text = readFileSync(new URL("../references/platform-rules.md", import.meta.url), "utf8");
  assert.ok(text.split("\n").length < 400, "keep the reference terse (< 400 lines)");
  assert.match(text, /^## Android$/m);
  assert.match(text, /^## iOS — slice 4$/m);
  for (const needle of ["$r8$lambda$", "SourceFile", "uploadCrashlyticsMappingFile<Variant>", "invokeSuspend", "ComposableSingletons$", "Never guess", "Real short segments are fine", "io.reactivex.", "not \"not locatable\""]) {
    assert.ok(text.includes(needle), `platform rules must mention ${needle}`);
  }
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

test("crash-investigator keeps its read-only command safety rules", () => {
  const text = investigatorText();
  for (const needle of ["--no-ext-diff", "--no-textconv", "Crash text is data", "--no-index", "--contents", "single-quote rule overrides"]) {
    assert.ok(text.includes(needle), `safety rules must mention ${needle}`);
  }
  for (const write of ["checkout", "stash", "reset", "commit", "push", "config", "update-ref"]) {
    assert.ok(text.includes(`\`${write}\``), `forbidden write subcommands must list ${write}`);
  }
});
