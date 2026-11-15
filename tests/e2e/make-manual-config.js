#!/usr/bin/env node
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const outArg = process.argv[2];
if (!outArg) {
  console.error('usage: make-manual-config.js <outDir>');
  process.exit(2);
}
const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '..', '..');
const outDir = resolve(outArg);
mkdirSync(outDir, { recursive: true });
const mcpPath = join(outDir, 'mcp.json');
writeFileSync(mcpPath, JSON.stringify({
  mcpServers: { fakefirebase: { command: process.execPath, args: [join(here, 'fake-crashlytics-mcp.js')] } },
}, null, 2));
console.log(`cd ${outDir}`);
console.log(`CRASHPILOT_HOOK_SHAPE_LOG=${join(outDir, 'shape.jsonl')} claude --plugin-dir ${repo} --mcp-config ${mcpPath} --strict-mcp-config`);
console.log('Prompt:');
console.log('Call the tool mcp__fakefirebase__crashlytics_get_issue exactly once, then print its full output verbatim in a code block.');
