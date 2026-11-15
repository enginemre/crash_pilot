import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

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
