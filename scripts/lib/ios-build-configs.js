import { posix } from 'node:path';
import { PBX_META, parsePbxproj, unescapePbxString } from './pbxproj.js';

const SETTING = 'DEBUG_INFORMATION_FORMAT';
const OWNER_COMMENT = /^Build configuration list for (PBXProject|PBXNativeTarget|PBXAggregateTarget|PBXLegacyTarget) "(.*)"$/;
const OWNER_KINDS = { PBXProject: 'project', PBXNativeTarget: 'target', PBXAggregateTarget: 'target', PBXLegacyTarget: 'target' };
const UNKNOWN_OWNER = { ownerKind: null, ownerName: null, productType: null };
const OWNER_RANK = { project: 0, target: 1 };
const INHERITED = /^\$(?:\(inherited\)|\{inherited\})$/;

/** Own-property lookup, so an `isa` such as `constructor` is not an owner kind. */
function ownerKindOf(isa) {
  return typeof isa === 'string' && Object.hasOwn(OWNER_KINDS, isa) ? OWNER_KINDS[isa] : undefined;
}

const isDict = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const objectsOfIsa = (objects, isa) => Object.entries(objects).filter(([, obj]) => isDict(obj) && obj.isa === isa);
const stringOrNull = (value) => (typeof value === 'string' ? value : null);

/** Owner named by a configuration list's comment; null when the comment is missing or has another shape. */
function parseOwnerComment(comment) {
  const match = OWNER_COMMENT.exec(comment ?? '');
  return match ? { ownerKind: ownerKindOf(match[1]), ownerName: unescapePbxString(match[2]) } : null;
}

/** A project's name is the name of its `.xcodeproj` container, which Xcode also writes into the list comment. */
function projectNameFromPath(pbxproj) {
  return posix.basename(posix.dirname(pbxproj)).replace(/\.xcodeproj$/, '') || null;
}

/** Maps each configuration list id to the project or target whose `buildConfigurationList` names it. */
function mapListOwners(objects) {
  const owners = new Map();
  for (const [, obj] of Object.entries(objects)) {
    const ownerKind = isDict(obj) ? ownerKindOf(obj.isa) : undefined;
    if (!ownerKind || typeof obj.buildConfigurationList !== 'string') continue;
    owners.set(obj.buildConfigurationList, { ownerKind, ownerName: stringOrNull(obj.name), productType: stringOrNull(obj.productType) });
  }
  return owners;
}

/** Structural owner first; the list's comment fills a missing name or names an owner that is not in the file. */
function resolveOwner(structural, comment, pbxproj) {
  const fromComment = parseOwnerComment(comment);
  if (!structural && !fromComment) return UNKNOWN_OWNER;
  const { ownerKind, ownerName, productType = null } = structural ?? fromComment;
  const projectName = ownerKind === 'project' ? projectNameFromPath(pbxproj) : null;
  return { ownerKind, ownerName: ownerName ?? fromComment?.ownerName ?? projectName, productType };
}

/** Maps each listed XCBuildConfiguration id to its owner; configurations in no list are absent. */
function mapConfigOwners(objects, pbxproj) {
  const listOwners = mapListOwners(objects);
  const owners = new Map();
  for (const [id, list] of objectsOfIsa(objects, 'XCConfigurationList')) {
    if (!Array.isArray(list.buildConfigurations)) continue;
    const owner = resolveOwner(listOwners.get(id), objects[PBX_META].comments[id], pbxproj);
    for (const configId of list.buildConfigurations) owners.set(configId, owner);
  }
  return owners;
}

/** `$(inherited)` means not set here; any other build-setting reference cannot be resolved from the pbxproj. */
function classifyValue(raw) {
  if (raw === undefined || INHERITED.test(raw)) return { value: null, unresolved: null };
  if (raw.includes('$')) return { value: null, unresolved: raw };
  return { value: raw, unresolved: null };
}

/** The xcconfig a configuration is based on (its file reference's name or path), or null when it has none. */
function describeBaseConfiguration(config, objects) {
  const ref = config.baseConfigurationReference;
  if (typeof ref !== 'string') return null;
  const file = objects[ref];
  return (isDict(file) ? stringOrNull(file.name) ?? stringOrNull(file.path) : null) ?? ref;
}

/** Reads one configuration's own setting; null when its name or value is not a plain string. */
function describeConfig(config, objects) {
  const settings = config.buildSettings;
  if (typeof config.name !== 'string' || !isDict(settings)) return null;
  const raw = settings[SETTING];
  if (raw !== undefined && typeof raw !== 'string') return null;
  const line = raw === undefined ? null : settings[PBX_META].lines[SETTING];
  return { configuration: config.name, baseConfiguration: describeBaseConfiguration(config, objects), ...classifyValue(raw), line };
}

/** Lists the DEBUG_INFORMATION_FORMAT of every build configuration in one pbxproj; null when it cannot be parsed. */
export function listDebugFormatsByConfig(pbxproj, content) {
  const objects = parsePbxproj(content)?.objects;
  if (!isDict(objects)) return null;
  const owners = mapConfigOwners(objects, pbxproj);
  return objectsOfIsa(objects, 'XCBuildConfiguration').flatMap(([id, config]) => {
    const described = describeConfig(config, objects);
    if (!described) return [];
    return [{ pbxproj, ...(owners.get(id) ?? UNKNOWN_OWNER), orphan: !owners.has(id), ...described }];
  });
}

function sortKey(entry) {
  return [entry.pbxproj, OWNER_RANK[entry.ownerKind] ?? 2, entry.ownerName === null ? 1 : 0, entry.ownerName ?? '', entry.configuration];
}

/** Orders entries by pbxproj, owner kind (project, target, unknown), owner name, then configuration. */
export function compareConfigEntries(a, b) {
  const keyA = sortKey(a);
  const keyB = sortKey(b);
  const index = keyA.findIndex((part, i) => part !== keyB[i]);
  if (index === -1) return 0;
  return keyA[index] < keyB[index] ? -1 : 1;
}
