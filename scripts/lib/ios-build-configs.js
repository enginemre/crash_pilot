import { PBX_META, parsePbxproj } from './pbxproj.js';

const SETTING = 'DEBUG_INFORMATION_FORMAT';
const OWNER_COMMENT = /^Build configuration list for (PBXProject|PBXNativeTarget|PBXAggregateTarget|PBXLegacyTarget) "(.*)"$/;
const UNKNOWN_OWNER = { ownerKind: null, ownerName: null };
const OWNER_RANK = { project: 0, target: 1 };
const INHERITED = /^\$(?:\(inherited\)|\{inherited\})$/;

const isDict = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const objectsOfIsa = (objects, isa) => Object.entries(objects).filter(([, obj]) => isDict(obj) && obj.isa === isa);

function parseOwnerComment(comment) {
  const match = OWNER_COMMENT.exec(comment ?? '');
  if (!match) return UNKNOWN_OWNER;
  return { ownerKind: match[1] === 'PBXProject' ? 'project' : 'target', ownerName: match[2] };
}

/** Maps each XCBuildConfiguration id to the project or target whose configuration list contains it. */
function mapConfigOwners(objects) {
  const owners = new Map();
  for (const [id, list] of objectsOfIsa(objects, 'XCConfigurationList')) {
    if (!Array.isArray(list.buildConfigurations)) continue;
    const owner = parseOwnerComment(objects[PBX_META].comments[id]);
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

/** Reads one configuration's own setting; null when its name or value is not a plain string. */
function describeConfig(config) {
  const settings = config.buildSettings;
  if (typeof config.name !== 'string' || !isDict(settings)) return null;
  const raw = settings[SETTING];
  if (raw !== undefined && typeof raw !== 'string') return null;
  const line = raw === undefined ? null : settings[PBX_META].lines[SETTING];
  return { configuration: config.name, ...classifyValue(raw), line };
}

/** Lists the DEBUG_INFORMATION_FORMAT of every build configuration in one pbxproj; null when it cannot be parsed. */
export function listDebugFormatsByConfig(pbxproj, content) {
  const objects = parsePbxproj(content)?.objects;
  if (!isDict(objects)) return null;
  const owners = mapConfigOwners(objects);
  return objectsOfIsa(objects, 'XCBuildConfiguration').flatMap(([id, config]) => {
    const described = describeConfig(config);
    return described ? [{ pbxproj, ...(owners.get(id) ?? UNKNOWN_OWNER), ...described }] : [];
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
