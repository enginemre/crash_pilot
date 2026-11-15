#!/usr/bin/env node
// Zero-dependency MCP stdio server that serves a synthetic Crashlytics event. No real data.
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const fixturePath = join(
  dirname(fileURLToPath(import.meta.url)),
  '..', 'fixtures', 'redaction', 'crashlytics-event.yaml.txt',
);
const FIXTURE_TEXT = readFileSync(fixturePath, 'utf8');
const METHOD_NOT_FOUND = -32601;
const INTERNAL_ERROR = -32603;

const TOOL = {
  name: 'crashlytics_get_issue',
  description: 'Fake Crashlytics issue lookup used for end-to-end tests.',
  inputSchema: { type: 'object', properties: {} },
};

const handlers = {
  initialize: (params) => ({
    protocolVersion: params?.protocolVersion,
    capabilities: { tools: {} },
    serverInfo: { name: 'fake-crashlytics-mcp', version: '0.0.0' },
  }),
  ping: () => ({}),
  'tools/list': () => ({ tools: [TOOL] }),
  'tools/call': (params) => {
    if (params?.name !== TOOL.name) throw new Error(`Unknown tool: ${params?.name}`);
    return { content: [{ type: 'text', text: FIXTURE_TEXT }] };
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
