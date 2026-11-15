import { readCapped } from './read-capped.js';

const CONFIG_FILE = '.crashpilot.json';
const PREFIX = `${CONFIG_FILE}:`;
const TESTING_KEYS = ['framework', 'mockingLibrary', 'testCommand', 'testDirectory'];
const APPS_KEYS = ['android', 'ios'];
const TOP_LEVEL_KEYS = ['defaultFlavor', 'criticalFlows', 'testing', 'apps'];

const isString = (value) => typeof value === 'string';
const isPlainObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const isStringArray = (value) => Array.isArray(value) && value.every(isString);

function warnUnknownKeys(object, known, parent, warnings) {
  for (const key of Object.keys(object)) {
    if (known.includes(key)) continue;
    const path = parent ? `${parent}.${key}` : key;
    warnings.push(`${PREFIX} unknown key "${path}"`);
  }
}

function pickTyped(object, key, parent, check, typeName, warnings) {
  if (!(key in object)) return undefined;
  if (check(object[key])) return object[key];
  const path = parent ? `${parent}.${key}` : key;
  warnings.push(`${PREFIX} "${path}" must be ${typeName}`);
  return undefined;
}

function pickStringMap(object, keys, parent, warnings) {
  warnUnknownKeys(object, keys, parent, warnings);
  const picked = {};
  for (const key of keys) {
    const value = pickTyped(object, key, parent, isString, 'a string', warnings);
    if (value !== undefined) picked[key] = value;
  }
  return picked;
}

function pickObject(object, key, keys, warnings) {
  const value = pickTyped(object, key, '', isPlainObject, 'an object', warnings);
  return value === undefined ? undefined : pickStringMap(value, keys, key, warnings);
}

function validateConfig(raw, warnings) {
  warnUnknownKeys(raw, TOP_LEVEL_KEYS, '', warnings);
  const candidates = {
    defaultFlavor: pickTyped(raw, 'defaultFlavor', '', isString, 'a string', warnings),
    criticalFlows: pickTyped(raw, 'criticalFlows', '', isStringArray, 'an array of strings', warnings),
    testing: pickObject(raw, 'testing', TESTING_KEYS, warnings),
    apps: pickObject(raw, 'apps', APPS_KEYS, warnings),
  };
  return Object.fromEntries(Object.entries(candidates).filter(([, value]) => value !== undefined));
}

function parseJson(text) {
  try {
    return { value: JSON.parse(text) };
  } catch (error) {
    return { error: error.message };
  }
}

/** Loads and validates `<root>/.crashpilot.json`; never throws. */
export function loadConfig(root) {
  const text = readCapped(root, CONFIG_FILE);
  if (text === null) return { config: null, warnings: [] };
  const parsed = parseJson(text);
  if (parsed.error) return { config: null, warnings: [`${PREFIX} invalid JSON (${parsed.error})`] };
  if (!isPlainObject(parsed.value)) {
    return { config: null, warnings: [`${PREFIX} "(root)" must be an object`] };
  }
  const warnings = [];
  const config = validateConfig(parsed.value, warnings);
  return { config, warnings };
}
