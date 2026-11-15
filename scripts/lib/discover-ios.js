import { posix } from 'node:path';
import { readCappedBuffer } from './read-capped.js';
import { compareText } from './files.js';

const PLIST_NAME = /^GoogleService-Info(?:[-_]([A-Za-z0-9._-]+))?\.plist$/;
const BINARY_PLIST_MAGIC = 'bplist00';
const BINARY_PLIST_REASON = 'binary plist not supported; convert with `plutil -convert xml1`';
const WORKSPACE_FILE = 'contents.xcworkspacedata';
const PROJECT_FILE = 'project.pbxproj';

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const NAMED_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const ENTITY = /&(?:#x([0-9a-fA-F]+)|#(\d+)|(amp|lt|gt|quot|apos));/g;
const CDATA_SECTION = /<!\[CDATA\[([\s\S]*?)\]\]>/;

function isStorableCode(code) {
  return code > 0 && !(code >= 0xd800 && code <= 0xdfff);
}

/** Decodes the five XML entities and numeric references; null when a reference is NUL or a lone surrogate. */
function decodeEntities(text) {
  let valid = true;
  const decoded = text.replace(ENTITY, (whole, hex, dec, name) => {
    if (name) return NAMED_ENTITIES[name];
    const code = hex ? parseInt(hex, 16) : parseInt(dec, 10);
    if (code > 0x10ffff) return whole;
    if (isStorableCode(code)) return String.fromCodePoint(code);
    valid = false;
    return whole;
  });
  return valid ? decoded : null;
}

/** Text parts decode entities; the captured parts between them are CDATA and stay raw. */
function decodeStringBody(body) {
  const parts = body.split(CDATA_SECTION);
  const decoded = parts.map((part, index) => (index % 2 === 1 ? part : decodeEntities(part)));
  return decoded.includes(null) ? null : decoded.join('');
}

export function readPlistString(xml, key) {
  const pattern = new RegExp(`<key>${escapeRegExp(key)}</key>\\s*<string>((?:(?!</string>)[\\s\\S])*)</string>`);
  const match = pattern.exec(xml);
  return match ? decodeStringBody(match[1].trim()) : null;
}

/** Returns { configPath, dir, suffix } for a Firebase plist path, or null for any other file. */
function parsePlistPath(configPath) {
  const match = PLIST_NAME.exec(posix.basename(configPath));
  if (!match) return null;
  return { configPath, dir: posix.dirname(configPath), suffix: match[1] ?? null };
}

/** Plist text, or `{ error }` when the file is unreadable or in the unsupported binary format. */
function readPlistText(root, configPath) {
  const buffer = readCappedBuffer(root, configPath);
  if (buffer === null) return { error: 'unreadable' };
  if (buffer.subarray(0, BINARY_PLIST_MAGIC.length).toString('latin1') === BINARY_PLIST_MAGIC) {
    return { error: BINARY_PLIST_REASON };
  }
  return { text: decodeText(buffer) };
}

function decodeText(buffer) {
  if (buffer[0] === 0xff && buffer[1] === 0xfe) return new TextDecoder('utf-16le').decode(buffer.subarray(2));
  if (buffer[0] === 0xfe && buffer[1] === 0xff) return new TextDecoder('utf-16be').decode(buffer.subarray(2));
  if (buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) return buffer.toString('utf8', 3);
  return buffer.toString('utf8');
}

/** `{ appId, bundleId }`, or `{ error }` when the plist cannot supply both. */
function readIdentity(root, configPath) {
  const { text, error } = readPlistText(root, configPath);
  if (error) return { error };
  const appId = readPlistString(text, 'GOOGLE_APP_ID');
  const bundleId = readPlistString(text, 'BUNDLE_ID');
  if (!appId || !bundleId) return { error: 'missing GOOGLE_APP_ID or BUNDLE_ID' };
  return { appId, bundleId };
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
    const identity = readIdentity(root, plist.configPath);
    if (identity.error) warnings.push(`${plist.configPath}: ${identity.error}`);
    else readable.push({ ...plist, ...identity });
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

/** `unsuffixedCount` counts readable plists only; a plist at the root has no directory name to use. */
function resolveVariant(plist, readable, unsuffixedCount) {
  if (plist.suffix !== null) return plist.suffix;
  if (readable.some((other) => isSuffixedSibling(plist, other))) return null;
  if (plist.dir === '.') return null;
  return unsuffixedCount > 1 ? posix.basename(plist.dir) : null;
}

function toApp(plist, readable, unsuffixedCount) {
  const { appId, bundleId, configPath } = plist;
  return { platform: 'ios', appId, bundleId, variant: resolveVariant(plist, readable, unsuffixedCount), configPath };
}

export function discoverIosApps(root, files) {
  const plists = files.map(parsePlistPath).filter(Boolean);
  const { readable, warnings } = readPlists(root, plists);
  const unsuffixedCount = readable.filter((plist) => plist.suffix === null).length;
  const apps = [];
  for (const plist of readable) {
    const source = findBuildTimeSource(plist, readable);
    if (source) warnings.push(`${plist.configPath}: same app as ${source.configPath} (likely a build-time copy)`);
    else apps.push(toApp(plist, readable, unsuffixedCount));
  }
  apps.sort((a, b) => compareText(a.configPath, b.configPath));
  return { apps, xcodeProjects: findXcodeProjects(files), warnings };
}
