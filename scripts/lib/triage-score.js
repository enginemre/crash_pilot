// Deterministic part of /crashpilot:triage: Blast Radius (U, R, T, F) and Confidence are scored separately, never merged
// into one number. The skill gathers the inputs from Crashlytics reports; thresholds below are v0.1.0 starting points.
export const DEFAULT_CRITICAL_FLOWS = Object.freeze(['startup', 'auth', 'checkout']);

const TOP_DECILE = 0.1;
const HIGH_USER_RANK = 0.25;
const MODERATE_USER_RANK = 0.5;
const HIGH_SHARE = 0.01;
const VERSION_JUMP_FACTOR = 2;
const RECENT_HOURS = 6;
const MIN_HOURLY_BUCKETS = 12;
const ACCELERATION_FACTOR = 2;
const MIN_RECENT_VOLUME = 5;
const REGRESSION_SIGNALS = new Set(['SIGNAL_FRESH', 'SIGNAL_REGRESSED']);
const PRIORITY_ORDER = { P0: 0, P1: 1, P2: 2, P3: 3 };

const isCount = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0;

function assertIssue(issue, index) {
  if (typeof issue !== 'object' || issue === null || typeof issue.id !== 'string') throw new TypeError(`issue ${index}: id must be a string`);
  if (!isCount(issue.impactedUsers)) throw new TypeError(`issue ${index}: impactedUsers must be a non-negative number`);
}

function compareVersions(a, b) {
  const pa = String(a).split('.').map(Number);
  const pb = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function hasVersionJump(perVersionUsers, latestVersion) {
  if (typeof perVersionUsers !== 'object' || perVersionUsers === null || !isCount(perVersionUsers[latestVersion])) return false;
  const earlier = Object.keys(perVersionUsers).filter((v) => v !== latestVersion && compareVersions(v, latestVersion) < 0).sort(compareVersions);
  const previous = perVersionUsers[earlier.at(-1)];
  return isCount(previous) && perVersionUsers[latestVersion] >= VERSION_JUMP_FACTOR * Math.max(previous, 1);
}

function isRegression(issue, latestVersion) {
  const signalled = (issue.signals ?? []).some((signal) => REGRESSION_SIGNALS.has(signal));
  return signalled || (latestVersion !== undefined && issue.firstSeenVersion === latestVersion) || hasVersionJump(issue.perVersionUsers, latestVersion);
}

/** Last 6 hours against the average 6-hour block before them; null when there is no usable hourly trend. */
function isAccelerating(hourly) {
  if (!Array.isArray(hourly) || hourly.length < MIN_HOURLY_BUCKETS || !hourly.every(isCount)) return null;
  const recent = hourly.slice(-RECENT_HOURS).reduce((sum, v) => sum + v, 0);
  const earlier = hourly.slice(0, -RECENT_HOURS);
  const baseline = (earlier.reduce((sum, v) => sum + v, 0) / earlier.length) * RECENT_HOURS;
  return recent >= MIN_RECENT_VOLUME && recent >= ACCELERATION_FACTOR * baseline;
}

function matchCriticalFlow(issue, flows) {
  const haystack = [issue.title, issue.blamed?.file, issue.blamed?.symbol, ...(issue.breadcrumbs ?? [])]
    .filter((text) => typeof text === 'string')
    .join('\n')
    .toLowerCase();
  return flows.find((flow) => haystack.includes(flow)) ?? null;
}

function scoreConfidence(evidence = {}) {
  const reasons = [];
  if (evidence.symbolicatedFrame) reasons.push('symbolicated in-app blamed frame');
  if (evidence.localFileFound) reasons.push('local file found');
  if (evidence.consistentEvents) reasons.push('consistent across sampled events');
  const level = reasons.length === 3 ? 'High' : reasons.length === 2 ? 'Medium' : 'Low';
  return { level, reasons };
}

function prioritize({ criticalFlow, topDecile, regression, acceleration, highUsers, moderateUsers }) {
  if (criticalFlow !== null || (topDecile && (regression || acceleration === true))) return 'P0';
  if (highUsers || regression) return 'P1';
  return moderateUsers ? 'P2' : 'P3';
}

function usersShare(issue) {
  return isCount(issue.totalUsers) && issue.totalUsers > 0 ? issue.impactedUsers / issue.totalUsers : null;
}

/** input: { latestVersion, criticalFlows (extra), issues[] } -> { rows[] } sorted P0..P3, then users, then id. */
export function scoreIssues({ latestVersion, criticalFlows = [], issues }) {
  if (!Array.isArray(issues)) throw new TypeError('issues must be an array');
  issues.forEach(assertIssue);
  const flows = [...new Set([...DEFAULT_CRITICAL_FLOWS, ...criticalFlows.map((f) => String(f).toLowerCase())])];
  const ranked = [...issues].sort((a, b) => b.impactedUsers - a.impactedUsers || (a.id < b.id ? -1 : 1));
  const rankOf = new Map(ranked.map((issue, index) => [issue.id, index]));
  const within = (id, fraction) => rankOf.get(id) < Math.max(1, Math.ceil(issues.length * fraction));
  const rows = issues.map((issue) => {
    const share = usersShare(issue);
    const blastRadius = {
      impactedUsers: issue.impactedUsers,
      usersShare: share,
      denominator: share === null ? 'unavailable' : 'available',
      regression: isRegression(issue, latestVersion),
      acceleration: isAccelerating(issue.hourly),
      criticalFlow: matchCriticalFlow(issue, flows),
    };
    const priority = prioritize({
      criticalFlow: blastRadius.criticalFlow,
      topDecile: within(issue.id, TOP_DECILE),
      regression: blastRadius.regression,
      acceleration: blastRadius.acceleration,
      highUsers: (share !== null && share >= HIGH_SHARE) || within(issue.id, HIGH_USER_RANK),
      moderateUsers: within(issue.id, MODERATE_USER_RANK),
    });
    return { id: issue.id, title: issue.title ?? null, priority, blastRadius, confidence: scoreConfidence(issue.confidence) };
  });
  rows.sort((a, b) => PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority] || b.blastRadius.impactedUsers - a.blastRadius.impactedUsers || (a.id < b.id ? -1 : 1));
  return { rows };
}
