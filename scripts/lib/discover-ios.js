import { posix } from 'node:path';
import { readCappedBuffer } from './read-capped.js';

const PLIST_NAME = /^GoogleService-Info(?:[-_]([A-Za-z0-9._-]+))?\.plist$/;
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

/** Returns { configPath, dir, suffix } for a Firebase plist path, or null for any other file. */
function parsePlistPath(configPath) {
  const match = PLIST_NAME.exec(posix.basename(configPath));
  if (!match) return null;
  return { configPath, dir: posix.dirname(configPath), suffix: match[1] ?? null };
}

function readPlistText(root, configPath) {
  const buffer = readCappedBuffer(root, configPath);
  if (buffer === null) throw new Error('unreadable');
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

function readPlists(root, plists) {
  const readable = [];
  const warnings = [];
  for (const plist of plists) {
    try {
      readable.push({ ...plist, ...readIdentity(root, plist.configPath) });
    } catch (error) {
      warnings.push(`${plist.configPath}: ${error.message}`);
    }
  }
  return { readable, warnings };
}

function isSuffixedSibling(plist, other) {
  return other.suffix !== null && other.dir === plist.dir;
}

/** The suffixed plist in the same directory that this unsuffixed plist was copied from at build time, if any. */
function findBuildTimeSource(plist, readable) {
  if (plist.suffix !== null) return null;
  return readable.find((other) => (
    isSuffixedSibling(plist, other) && other.appId === plist.appId && other.bundleId === plist.bundleId
  )) ?? null;
}

function resolveVariant(plist, plists) {
  if (plist.suffix !== null) return plist.suffix;
  if (plists.some((other) => isSuffixedSibling(plist, other))) return null;
  const unsuffixedCount = plists.filter((other) => other.suffix === null).length;
  return unsuffixedCount > 1 ? posix.basename(plist.dir) : null;
}

function toApp(plist, plists) {
  const { appId, bundleId, configPath } = plist;
  return { platform: 'ios', appId, bundleId, variant: resolveVariant(plist, plists), configPath };
}

export function discoverIosApps(root, files) {
  const plists = files.map(parsePlistPath).filter(Boolean);
  const { readable, warnings } = readPlists(root, plists);
  const apps = [];
  for (const plist of readable) {
    const source = findBuildTimeSource(plist, readable);
    if (source) warnings.push(`${plist.configPath}: same app as ${source.configPath} (likely a build-time copy)`);
    else apps.push(toApp(plist, plists));
  }
  apps.sort((a, b) => compareText(a.configPath, b.configPath));
  return { apps, xcodeProjects: findXcodeProjects(files), warnings };
}
