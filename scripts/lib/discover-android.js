import { posix } from 'node:path';
import { readCapped } from './read-capped.js';
import { GRADLE_BUILD_NAMES, compareText } from './files.js';

const CONFIG_NAME = 'google-services.json';
// `<module>/src/<variant>/<file>`, or `src/<variant>/<file>` for a single-module project at the root.
const VARIANT_PATTERN = /^(?:(.*)\/)?src\/([^/]+)\/[^/]+$/;

function isConfigFile(file) {
  return file === CONFIG_NAME || file.endsWith(`/${CONFIG_NAME}`);
}

function hasBuildFile(dir, fileSet) {
  const prefix = dir === '.' ? '' : `${dir}/`;
  return GRADLE_BUILD_NAMES.some((name) => fileSet.has(`${prefix}${name}`));
}

/** Nearest ancestor of the config (its own dir included) holding a Gradle build file; else the config's dir. */
function nearestGradleModule(configPath, fileSet) {
  const configDir = posix.dirname(configPath);
  for (let dir = configDir; ; dir = posix.dirname(dir)) {
    if (hasBuildFile(dir, fileSet)) return dir;
    if (dir === '.') return configDir;
  }
}

function locateModule(configPath, fileSet) {
  const match = VARIANT_PATTERN.exec(configPath);
  if (match) return { module: match[1] ?? '.', variant: match[2] };
  return { module: nearestGradleModule(configPath, fileSet), variant: null };
}

function readClients(root, configPath) {
  const text = readCapped(root, configPath);
  if (text === null) throw new Error('unreadable');
  const parsed = JSON.parse(text);
  if (!parsed || !Array.isArray(parsed.client)) throw new Error('missing client[] array');
  return parsed.client;
}

function toApp(client, location) {
  const appId = client?.client_info?.mobilesdk_app_id;
  const packageName = client?.client_info?.android_client_info?.package_name;
  if (!appId || !packageName) return null;
  return { platform: 'android', appId, packageName, ...location };
}

function compareApps(a, b) {
  return compareText(a.configPath, b.configPath) || compareText(a.packageName, b.packageName);
}

/** Apps of one config; every dropped client is named when others are valid, else one summary warning. */
function readApps(root, configPath, location) {
  const clients = readClients(root, configPath);
  const apps = clients.map((client) => toApp(client, location)).filter(Boolean);
  if (apps.length === 0) return { apps, warnings: [`${configPath}: no client with app id and package name`] };
  const warnings = clients
    .map((client, index) => (toApp(client, location) ? null : `${configPath}: client[${index}] has no app id or package name`))
    .filter(Boolean);
  return { apps, warnings };
}

export function discoverAndroidApps(root, files) {
  const apps = [];
  const warnings = [];
  const fileSet = new Set(files);
  for (const configPath of files.filter(isConfigFile)) {
    const location = { ...locateModule(configPath, fileSet), configPath };
    try {
      const found = readApps(root, configPath, location);
      warnings.push(...found.warnings);
      apps.push(...found.apps);
    } catch (error) {
      warnings.push(`${configPath}: ${error.message}`);
    }
  }
  return { apps: apps.sort(compareApps), warnings };
}
