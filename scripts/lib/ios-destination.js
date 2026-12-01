import { compareText } from './files.js';

const IOS_RUNTIME = /\.iOS-(\d+(?:-\d+)*)$/;

const isDict = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

function runtimeVersion(runtimeId) {
  const match = IOS_RUNTIME.exec(runtimeId);
  return match ? match[1].split('-').map(Number) : null;
}

function compareVersions(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (b[i] ?? 0) - (a[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function iPhonesOf(runtimeId, devices) {
  const version = runtimeVersion(runtimeId);
  if (version === null || !Array.isArray(devices)) return [];
  return devices
    .filter((d) => isDict(d) && d.isAvailable === true && typeof d.udid === 'string' && typeof d.name === 'string' && d.name.startsWith('iPhone'))
    .map((d) => ({ udid: d.udid, name: d.name, booted: d.state === 'Booted', version }));
}

function compareCandidates(a, b) {
  return (
    Number(b.booted) - Number(a.booted) ||
    compareVersions(a.version, b.version) ||
    compareText(a.name, b.name) ||
    compareText(a.udid, b.udid)
  );
}

/**
 * Picks the simulator for `xcodebuild -destination id=<UDID>` from `xcrun simctl list devices available --json`:
 * a booted iPhone first (no boot wait), then the highest iOS runtime, then name and UDID so the pick is stable.
 */
export function pickSimulator(listing) {
  if (!isDict(listing) || !isDict(listing.devices)) return null;
  const candidates = Object.entries(listing.devices).flatMap(([runtimeId, devices]) => iPhonesOf(runtimeId, devices));
  return candidates.sort(compareCandidates)[0] ?? null;
}
