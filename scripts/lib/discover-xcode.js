import { posix } from 'node:path';
import { MAX_PBXPROJ_BYTES, MAX_READ_BYTES, readCappedBuffer } from './read-capped.js';
import { parsePbxproj } from './pbxproj.js';
import { compareText } from './files.js';

const PRODUCT_TYPES = {
  'com.apple.product-type.application': 'app',
  'com.apple.product-type.bundle.unit-test': 'unit-test',
  'com.apple.product-type.bundle.ui-testing': 'ui-test',
  'com.apple.product-type.framework': 'framework',
  'com.apple.product-type.library.static': 'framework',
  'com.apple.product-type.library.dynamic': 'framework',
};
const SCHEME_DIR = 'xcshareddata/xcschemes';
const TESTABLE = /<TestableReference\b([\s\S]*?)<\/TestableReference>/g;
const FILE_REF = /<FileRef\b[^>]*?\blocation\s*=\s*"([^"]*)"/g;
const SKIPPED = /\bskipped\s*=\s*"YES"/;
const BLUEPRINT_NAME = /\bBlueprintName\s*=\s*"([^"]*)"/;
const CONTAINER = /\bReferencedContainer\s*=\s*"container:([^"]*)"/;

const isDict = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const asArray = (value) => (Array.isArray(value) ? value.filter((item) => typeof item === 'string') : []);

function readText(root, path, maxBytes = MAX_READ_BYTES) {
  const buffer = readCappedBuffer(root, path, maxBytes);
  return buffer === null ? null : buffer.toString('utf8');
}

function excludedFilesFor(objects, group, targetId) {
  return asArray(group.exceptions)
    .map((id) => objects[id])
    .filter((set) => isDict(set) && set.target === targetId)
    .flatMap((set) => asArray(set.membershipExceptions))
    .sort(compareText);
}

function describeTarget(objects, projectDir, [id, target]) {
  const folders = asArray(target.fileSystemSynchronizedGroups)
    .map((groupId) => objects[groupId])
    .filter((group) => isDict(group) && typeof group.path === 'string')
    .map((group) => ({ path: posix.join(projectDir, group.path), excludedFiles: excludedFilesFor(objects, group, id) }));
  return {
    name: String(target.name ?? ''),
    productType: PRODUCT_TYPES[target.productType] ?? 'other',
    sources: folders.length > 0 ? 'synchronized' : 'classic',
    synchronizedFolders: folders,
  };
}

function readTargets(root, projectPath) {
  const text = readText(root, posix.join(projectPath, 'project.pbxproj'), MAX_PBXPROJ_BYTES);
  const objects = text === null ? null : parsePbxproj(text)?.objects;
  if (!isDict(objects)) return null;
  const projectDir = posix.dirname(projectPath) === '.' ? '' : posix.dirname(projectPath);
  return Object.entries(objects)
    .filter(([, object]) => isDict(object) && object.isa === 'PBXNativeTarget')
    .map((entry) => describeTarget(objects, projectDir, entry))
    .sort((a, b) => compareText(a.name, b.name));
}

function readTestables(xml) {
  const testables = [];
  for (const match of xml.matchAll(TESTABLE)) {
    if (SKIPPED.test(match[1].split('>')[0])) continue;
    const target = BLUEPRINT_NAME.exec(match[1])?.[1];
    const project = CONTAINER.exec(match[1])?.[1];
    if (target) testables.push({ target, project: project ?? null });
  }
  return testables;
}

/** Shared schemes only; `xcuserdata` schemes are per-user and never part of the repo's contract. */
function readSchemes(root, files, containerPath) {
  const prefix = `${containerPath}/${SCHEME_DIR}/`;
  return files
    .filter((file) => file.startsWith(prefix) && file.endsWith('.xcscheme') && !file.slice(prefix.length).includes('/'))
    .sort(compareText)
    .map((file) => ({
      name: posix.basename(file, '.xcscheme'),
      testables: readTestables(readText(root, file) ?? ''),
    }));
}

function readWorkspaceProjects(root, workspacePath) {
  const text = readText(root, posix.join(workspacePath, 'contents.xcworkspacedata'));
  if (text === null) return [];
  const dir = posix.dirname(workspacePath);
  return [...text.matchAll(FILE_REF)]
    .map((match) => /^(?:group|container|self):(.*)$/.exec(match[1])?.[1])
    .filter((location) => location?.endsWith('.xcodeproj'))
    .map((location) => posix.normalize(posix.join(dir, location)))
    .filter((path) => !path.startsWith('../') && !path.split('/').includes('Pods'))
    .sort(compareText);
}

// An unparsable pbxproj is already a warning from the build-configuration scan; its targets are just empty here.
function describeContainer(root, files, container) {
  if (container.kind === 'workspace') {
    return { ...container, projects: readWorkspaceProjects(root, container.path), schemes: readSchemes(root, files, container.path) };
  }
  const targets = readTargets(root, container.path) ?? [];
  return { ...container, targets, schemes: readSchemes(root, files, container.path) };
}

/** Xcode targets (product type, synchronized folders and exceptions), shared schemes with their testables, and workspace projects. */
export function discoverXcode(root, files, xcodeProjects) {
  return { containers: xcodeProjects.map((container) => describeContainer(root, files, container)) };
}
