import { posix } from 'node:path';
import { readCapped } from './read-capped.js';

const CONFIG_NAME = 'google-services.json';
// `<module>/src/<variant>/<file>`, or `src/<variant>/<file>` for a single-module project at the root.
const VARIANT_PATTERN = /^(?:(.*)\/)?src\/([^/]+)\/[^/]+$/;
const BUILD_FILE_NAMES = ['build.gradle', 'build.gradle.kts'];

function isConfigFile(file) {
  return file === CONFIG_NAME || file.endsWith(`/${CONFIG_NAME}`);
}

function hasBuildFile(dir, fileSet) {
  const prefix = dir === '.' ? '' : `${dir}/`;
  return BUILD_FILE_NAMES.some((name) => fileSet.has(`${prefix}${name}`));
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
  return a.configPath.localeCompare(b.configPath) || a.packageName.localeCompare(b.packageName);
}

export function discoverAndroidApps(root, files) {
  const apps = [];
  const warnings = [];
  const fileSet = new Set(files);
  for (const configPath of files.filter(isConfigFile)) {
    const location = { ...locateModule(configPath, fileSet), configPath };
    try {
      const found = readClients(root, configPath).map((c) => toApp(c, location)).filter(Boolean);
      if (found.length === 0) warnings.push(`${configPath}: no client with app id and package name`);
      apps.push(...found);
    } catch (error) {
      warnings.push(`${configPath}: ${error.message}`);
    }
  }
  return { apps: apps.sort(compareApps), warnings };
}
