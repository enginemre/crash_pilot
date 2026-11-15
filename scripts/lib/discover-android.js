import { readFileSync } from 'node:fs';
import { join, posix } from 'node:path';

const CONFIG_NAME = 'google-services.json';
const VARIANT_PATTERN = /^(.*)\/src\/([^/]+)\/[^/]+$/;

function isConfigFile(file) {
  return file === CONFIG_NAME || file.endsWith(`/${CONFIG_NAME}`);
}

function locateModule(configPath) {
  const match = VARIANT_PATTERN.exec(configPath);
  if (match) return { module: match[1], variant: match[2] };
  return { module: posix.dirname(configPath), variant: null };
}

function readClients(root, configPath) {
  const parsed = JSON.parse(readFileSync(join(root, configPath), 'utf8'));
  if (!parsed || !Array.isArray(parsed.client)) throw new Error('missing client[] array');
  return parsed.client;
}

function toApp(client, configPath) {
  const appId = client?.client_info?.mobilesdk_app_id;
  const packageName = client?.client_info?.android_client_info?.package_name;
  if (!appId || !packageName) return null;
  return { platform: 'android', appId, packageName, ...locateModule(configPath), configPath };
}

function compareApps(a, b) {
  return a.configPath.localeCompare(b.configPath) || a.packageName.localeCompare(b.packageName);
}

export function discoverAndroidApps(root, files) {
  const apps = [];
  const warnings = [];
  for (const configPath of files.filter(isConfigFile)) {
    try {
      const found = readClients(root, configPath).map((c) => toApp(c, configPath)).filter(Boolean);
      if (found.length === 0) warnings.push(`${configPath}: no client with app id and package name`);
      apps.push(...found);
    } catch (error) {
      warnings.push(`${configPath}: ${error.message}`);
    }
  }
  return { apps: apps.sort(compareApps), warnings };
}
