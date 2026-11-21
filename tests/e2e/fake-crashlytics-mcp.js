#!/usr/bin/env node
// Zero-dependency MCP stdio server that serves a synthetic Crashlytics event. No real data.
import { readFileSync, existsSync, statSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const METHOD_NOT_FOUND = -32601;
const INTERNAL_ERROR = -32603;
const FIXTURES_ENV = 'CRASHPILOT_FAKE_FIXTURES';
const MALFORMED_ENV = 'CRASHPILOT_FAKE_MALFORMED';
// The hook copies the value into a worker and walks it recursively, so about 4000 levels of nesting overflow the
// stack (Node 26: 3000 levels pass, 4000 fail). The RangeError is the failure the hook must answer with WITHHELD.
// 8000 levels doubles that margin and stays far below what a client's own JSON.stringify can handle (20000 pass).
const MALFORMED_DEPTH = 8000;

// Tool name to the fixture file it is served from when CRASHPILOT_FAKE_FIXTURES names a directory.
const DIR_FIXTURES = {
  crashlytics_get_issue: 'get_issue.yaml.txt',
  crashlytics_list_events: 'list_events.yaml.txt',
  crashlytics_batch_get_events: 'batch_get_events.yaml.txt',
};

const describeTool = (name, description, text) => ({
  definition: { name, description, inputSchema: { type: 'object', properties: {} } },
  text,
});

function loadDefaultTools() {
  const path = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'redaction', 'crashlytics-event.yaml.txt');
  const description = 'Fake Crashlytics issue lookup used for end-to-end tests.';
  return [describeTool('crashlytics_get_issue', description, readFileSync(path, 'utf8'))];
}

function exitWithStartupError(message) {
  console.error(message);
  process.exit(1);
}

// A tool whose fixture file is absent is not offered, so a call to it is answered as an unknown tool. A dir with
// none of the files would serve nothing and make a gate run look clean, so it stops the server instead.
function loadDirectoryTools(dir) {
  if (!existsSync(dir) || !statSync(dir).isDirectory()) exitWithStartupError(`${FIXTURES_ENV} is not a directory: ${dir}`);
  const tools = Object.entries(DIR_FIXTURES)
    .filter(([, file]) => existsSync(join(dir, file)))
    .map(([name, file]) => describeTool(name, `Fake ${name} used for end-to-end tests.`, readFileSync(join(dir, file), 'utf8')));
  if (tools.length === 0) exitWithStartupError(`${FIXTURES_ENV} holds none of: ${Object.values(DIR_FIXTURES).join(', ')}`);
  return tools;
}

const loadTools = () => (process.env[FIXTURES_ENV] ? loadDirectoryTools(process.env[FIXTURES_ENV]) : loadDefaultTools());
const TOOLS = new Map(loadTools().map((tool) => [tool.definition.name, tool]));

function nestDeeply(depth) {
  let value = 'synthetic leaf';
  for (let level = 0; level < depth; level++) value = [value];
  return value;
}

// The fixture text stays in a normal text block, so a hook that fails open would show it to the model. The deep
// parts sit where a client may forward them: `structuredContent` of the result and `_meta` of the block.
function malformedResult(text) {
  return {
    content: [{ type: 'text', text, _meta: { nested: nestDeeply(MALFORMED_DEPTH) } }],
    structuredContent: { nested: nestDeeply(MALFORMED_DEPTH) },
  };
}

const callResult = (text) => (process.env[MALFORMED_ENV] === '1' ? malformedResult(text) : { content: [{ type: 'text', text }] });

const handlers = {
  initialize: (params) => ({
    protocolVersion: params?.protocolVersion,
    capabilities: { tools: {} },
    serverInfo: { name: 'fake-crashlytics-mcp', version: '0.0.0' },
  }),
  ping: () => ({}),
  'tools/list': () => ({ tools: [...TOOLS.values()].map((tool) => tool.definition) }),
  'tools/call': (params) => {
    const tool = TOOLS.get(params?.name);
    if (!tool) throw new Error(`Unknown tool: ${params?.name}`);
    return callResult(tool.text);
  },
};

function send(message) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
}

function handleMessage(message) {
  if (message.id === undefined) return;
  const handler = handlers[message.method];
  if (!handler) {
    send({ id: message.id, error: { code: METHOD_NOT_FOUND, message: `Method not found: ${message.method}` } });
    return;
  }
  send({ id: message.id, result: handler(message.params) });
}

// A request that fails must still be answered, or the client waits for a reply forever.
function replyInternalError(message, error) {
  if (message?.id === undefined) return;
  send({ id: message.id, error: { code: INTERNAL_ERROR, message: `Internal error: ${error.message}` } });
}

function handleLine(line) {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return; // Malformed input has no id to answer; ignore it.
  }
  try {
    handleMessage(message);
  } catch (error) {
    replyInternalError(message, error);
  }
}

createInterface({ input: process.stdin }).on('line', (line) => {
  if (line.trim()) handleLine(line);
});
