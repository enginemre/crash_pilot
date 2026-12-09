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
// JSON.stringify overflows at 8000 levels on Node 20 to 24, so the reply carries a placeholder string and send()
// swaps in this JSON text, written out directly.
const DEEP_PLACEHOLDER = 'crashpilot-fake-deep-nesting';
const DEEP_JSON = `${'['.repeat(MALFORMED_DEPTH)}"synthetic leaf"${']'.repeat(MALFORMED_DEPTH)}`;

// Tool name to the fixture file it is served from when CRASHPILOT_FAKE_FIXTURES names a directory.
const DIR_FIXTURES = {
  crashlytics_get_issue: 'get_issue.yaml.txt',
  crashlytics_list_events: 'list_events.yaml.txt',
  crashlytics_batch_get_events: 'batch_get_events.yaml.txt',
};

const OVERSIZE_ENV = 'CRASHPILOT_FAKE_OVERSIZE';
// A real list_events reply of about 85,000 characters already overflowed Claude Code's MCP output cap, so this
// is well past it and forces the spill-to-file path.
const OVERSIZE_MIN_CHARS = 150_000;
const OVERSIZE_TOOL = 'crashlytics_list_events';

const STRING = { type: 'string' };
const objectSchema = (properties, required) => ({ type: 'object', properties, required, additionalProperties: false });
const closedObject = (properties) => ({ type: 'object', properties, additionalProperties: false });

// The input schemas the real Firebase MCP server advertises. An empty schema let a model send `{}` or a string
// where an integer belongs without any run ever noticing, so the fake enforces these too.
const SCHEMAS = {
  crashlytics_get_issue: objectSchema({ appId: STRING, issueId: STRING }, ['appId', 'issueId']),
  crashlytics_list_events: objectSchema({
    appId: STRING,
    filter: closedObject({ issueId: STRING, issueVariantId: STRING, intervalStartTime: STRING, intervalEndTime: STRING }),
    pageSize: { type: 'integer' },
    filterExpression: STRING,
  }, ['appId', 'filter']),
  crashlytics_batch_get_events: objectSchema({ appId: STRING, names: { type: 'array', items: STRING } }, ['appId', 'names']),
};

const describeTool = (name, description, text) => ({
  definition: { name, description, inputSchema: SCHEMAS[name] },
  text,
});

// Field names come from the model, so only a plain identifier is echoed back; the value never is.
const SAFE_FIELD = /^[A-Za-z_][A-Za-z0-9_]{0,39}$/;
const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const hasType = {
  string: (value) => typeof value === 'string',
  integer: Number.isInteger,
  object: isPlainObject,
  array: Array.isArray,
};

function joinPath(path, key) {
  if (!path) return key;
  return `${path}.${key}`;
}

function firstUndeclaredField(schema, value, path) {
  const key = Object.keys(value).find((name) => !Object.hasOwn(schema.properties, name));
  return key === undefined ? undefined : `${joinPath(path, SAFE_FIELD.test(key) ? key : 'an unknown field')} is not allowed`;
}

function firstObjectProblem(schema, value, path) {
  for (const [key, propertySchema] of Object.entries(schema.properties)) {
    const at = joinPath(path, key);
    if (value[key] === undefined) {
      if (schema.required?.includes(key)) return `${at} is required`;
      continue;
    }
    const problem = firstProblem(propertySchema, value[key], at);
    if (problem) return problem;
  }
  return schema.additionalProperties === false ? firstUndeclaredField(schema, value, path) : undefined;
}

function firstItemProblem(schema, items, path) {
  for (let index = 0; index < items.length; index++) {
    const problem = firstProblem(schema.items, items[index], `${path}[${index}]`);
    if (problem) return problem;
  }
  return undefined;
}

// Returns the first mismatch in a fixed vocabulary, or undefined when the value fits. Zero dependencies on purpose.
function firstProblem(schema, value, path) {
  if (!hasType[schema.type](value)) return `${path} must be ${schema.type}`;
  if (schema.type === 'object') return firstObjectProblem(schema, value, path === 'arguments' ? '' : path);
  if (schema.type === 'array' && schema.items) return firstItemProblem(schema, value, path);
  return undefined;
}

function validateArguments(toolName, args) {
  return firstProblem(SCHEMAS[toolName], args ?? {}, 'arguments');
}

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

// Oversize needs the list_events fixture, so a run without a fixtures dir would silently serve a normal reply.
function assertOversizeHasFixtures() {
  if (process.env[OVERSIZE_ENV] === '1' && !process.env[FIXTURES_ENV]) exitWithStartupError(`${OVERSIZE_ENV} needs ${FIXTURES_ENV}`);
}

function loadTools() {
  assertOversizeHasFixtures();
  return process.env[FIXTURES_ENV] ? loadDirectoryTools(process.env[FIXTURES_ENV]) : loadDefaultTools();
}
const TOOLS = new Map(loadTools().map((tool) => [tool.definition.name, tool]));

// The fixture text stays in a normal text block, so a hook that fails open would show it to the model. The deep
// parts sit where a client may forward them: `structuredContent` of the result and `_meta` of the block.
function malformedResult(text) {
  return {
    content: [{ type: 'text', text, _meta: { nested: DEEP_PLACEHOLDER } }],
    structuredContent: { nested: DEEP_PLACEHOLDER },
  };
}

const callResult = (text) => (process.env[MALFORMED_ENV] === '1' ? malformedResult(text) : { content: [{ type: 'text', text }] });

// A client rejects a call it can see is wrong; the fake answers the same way so a model that sends bad types
// learns it in the transcript. The reply never repeats the offending value.
const invalidArgumentsResult = (problem) => ({ isError: true, content: [{ type: 'text', text: `Invalid arguments: ${problem}` }] });

function repeatUntilOversize(text) {
  let repeated = text;
  for (let copy = 2; repeated.length < OVERSIZE_MIN_CHARS; copy++) repeated += `\n# copy ${copy}\n${text}`;
  return repeated;
}

const servedText = (tool) => (process.env[OVERSIZE_ENV] === '1' && tool.definition.name === OVERSIZE_TOOL ? repeatUntilOversize(tool.text) : tool.text);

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
    const problem = validateArguments(params.name, params.arguments);
    return problem ? invalidArgumentsResult(problem) : callResult(servedText(tool));
  },
};

function send(message) {
  const json = JSON.stringify({ jsonrpc: '2.0', ...message }).replaceAll(`"${DEEP_PLACEHOLDER}"`, DEEP_JSON);
  process.stdout.write(`${json}\n`);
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
