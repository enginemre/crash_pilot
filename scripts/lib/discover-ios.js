import { readFileSync } from 'node:fs';
import { join, posix } from 'node:path';

const PLIST_NAME = 'GoogleService-Info.plist';
const BINARY_PLIST_MAGIC = 'bplist00';
const BINARY_PLIST_REASON = 'binary plist not supported; convert with `plutil -convert xml1`';
const WORKSPACE_FILE = 'contents.xcworkspacedata';
const PROJECT_FILE = 'project.pbxproj';

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const NAMED_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decodeEntities(text) {
  return text.replace(/&(?:#x([0-9a-fA-F]+)|#(\d+)|(amp|lt|gt|quot|apos));/g, (whole, hex, dec, name) => {
    if (name) return NAMED_ENTITIES[name];
    const code = hex ? parseInt(hex, 16) : parseInt(dec, 10);
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

function unwrapCdata(raw) {
  const match = /^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/.exec(raw);
  return match ? match[1] : decodeEntities(raw);
}

export function readPlistString(xml, key) {
  const pattern = new RegExp(`<key>${escapeRegExp(key)}</key>\\s*<string>((?:(?!</string>)[\\s\\S])*)</string>`);
  const match = pattern.exec(xml);
  return match ? unwrapCdata(match[1]).trim() : null;
}

function isPlist(file) {
  return file === PLIST_NAME || file.endsWith(`/${PLIST_NAME}`);
}

function readPlistText(root, configPath) {
  const buffer = readFileSync(join(root, configPath));
  if (buffer.subarray(0, BINARY_PLIST_MAGIC.length).toString('latin1') === BINARY_PLIST_MAGIC) {
    throw new Error(BINARY_PLIST_REASON);
  }
  return decodeText(buffer);
}

function decodeText(buffer) {
  if (buffer[0] === 0xff && buffer[1] === 0xfe) return new TextDecoder('utf-16le').decode(buffer.subarray(2));
  if (buffer[0] === 0xfe && buffer[1] === 0xff) return new TextDecoder('utf-16be').decode(buffer.subarray(2));
  if (buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) return buffer.toString('utf8', 3);
  return buffer.toString('utf8');
}

function readIdentity(root, configPath) {
  const xml = readPlistText(root, configPath);
  const appId = readPlistString(xml, 'GOOGLE_APP_ID');
  const bundleId = readPlistString(xml, 'BUNDLE_ID');
  if (!appId || !bundleId) throw new Error('missing GOOGLE_APP_ID or BUNDLE_ID');
  return { appId, bundleId };
}

function compareText(a, b) {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

function findXcodeProjects(files) {
  const projects = [];
  for (const file of files) {
    const dir = posix.dirname(file);
    if (posix.basename(file) === PROJECT_FILE && dir.endsWith('.xcodeproj')) {
      projects.push({ kind: 'project', path: dir });
    }
    const nested = file.includes('.xcodeproj/');
    if (posix.basename(file) === WORKSPACE_FILE && dir.endsWith('.xcworkspace') && !nested) {
      projects.push({ kind: 'workspace', path: dir });
    }
  }
  return projects.sort((a, b) => compareText(a.path, b.path));
}

export function discoverIosApps(root, files) {
  const plists = files.filter(isPlist);
  const apps = [];
  const warnings = [];
  for (const configPath of plists) {
    try {
      const variant = plists.length > 1 ? posix.basename(posix.dirname(configPath)) : null;
      apps.push({ platform: 'ios', ...readIdentity(root, configPath), variant, configPath });
    } catch (error) {
      warnings.push(`${configPath}: ${error.message}`);
    }
  }
  apps.sort((a, b) => compareText(a.configPath, b.configPath));
  return { apps, xcodeProjects: findXcodeProjects(files), warnings };
}
