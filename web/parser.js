/**
 * Night-Ship Morning Report parser (browser-safe ES module, zero deps).
 * Uses a declarative field-rule engine to enforce schemaVersion: 1 identically
 * to contracts/report.ts without duplicating its imperative implementation.
 */

export const REPORT_SCHEMA_VERSION = 1;

const SHA_HEX = /^[0-9a-f]{40}$/i;

const ENUMS = {
  mode: new Set(['fixture', 'live', 'drill']),
  shiftStatus: new Set(['running', 'complete', 'interrupted', 'failed']),
  scan: new Set(['legacy', 'current', 'retry', 'queue', 'conflict', 'boundary']),
  trialOutcome: new Set(['pass', 'fail', 'unknown']),
  finding: new Set(['clean', 'regression', 'baseline_failure', 'inconclusive', 'policy_review']),
  decision: new Set(['clear', 'hold', 'ready', 'review']),
  checkState: new Set(['pass', 'fail', 'pending', 'unknown', 'stale', 'unavailable']),
};

const isPlainObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNonEmptyStr = (v) => typeof v === 'string' && v.length > 0;
const isTimestamp = (v) => typeof v === 'string' && !Number.isNaN(Date.parse(v));
const isNonNegInt = (v) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const isOptStr = (v) => v === null || typeof v === 'string';
const isOptInt = (v) => v === null || (typeof v === 'number' && Number.isSafeInteger(v));
const isOptNonNegInt = (v) => v === null || isNonNegInt(v);
const isSha = (v) => typeof v === 'string' && SHA_HEX.test(v);
const isOptSha = (v) => v === null || isSha(v);
const isBool = (v) => typeof v === 'boolean';
const isEnum = (set) => (v) => typeof v === 'string' && set.has(v);

const err = (path, error) => ({ ok: false, error, path });

/**
 * Run a list of [field, predicate, message] rules against an object node.
 */
function checkRules(node, basePath, rules) {
  for (const [key, test, msg] of rules) {
    if (!test(node[key])) return err(`${basePath}.${key}`, msg);
  }
  return null;
}

const SHIFT_RULES = [
  ['id', isNonEmptyStr, 'Non-empty string required'],
  ['status', isEnum(ENUMS.shiftStatus), 'Invalid shift status'],
  ['startedAt', isTimestamp, 'Invalid ISO timestamp'],
  ['endedAt', (v) => v === null || isTimestamp(v), 'Expected ISO timestamp or null'],
  ['observedAt', isTimestamp, 'Invalid ISO timestamp'],
  ['elapsedSeconds', isNonNegInt, 'Non-negative safe integer required'],
  ['operatorInterventions', isNonNegInt, 'Non-negative safe integer required'],
  ['qualifying', isBool, 'Boolean required'],
];

const REPO_RULES = [
  ['slug', isNonEmptyStr, 'Non-empty string required'],
  ['baseSha', isSha, '40-char hex SHA required'],
  ['candidateSha', isSha, '40-char hex SHA required'],
  ['patchSha', isOptSha, '40-char hex SHA or null required'],
  ['rulesVersion', isNonEmptyStr, 'Non-empty string required'],
];

const TRIAL_RULES = [
  ['http', isOptInt, 'Expected integer or null'],
  ['orderId', isOptStr, 'Expected string or null'],
  ['units', isOptInt, 'Expected integer or null'],
  ['effects', isOptNonNegInt, 'Expected non-negative integer or null'],
  ['attempts', isOptNonNegInt, 'Expected non-negative integer or null'],
  ['outcome', isEnum(ENUMS.trialOutcome), 'Invalid trial outcome'],
];

const CHECK_RULES = [
  ['state', isEnum(ENUMS.checkState), 'Invalid check state'],
  ['sha', isOptStr, 'Expected string or null'],
  ['url', isOptStr, 'Expected string or null'],
];

const EVENT_RULES = [
  ['seq', (v) => isNonNegInt(v) && v >= 1, 'Positive safe integer required'],
  ['at', isTimestamp, 'Invalid ISO timestamp'],
];

function checkTrial(value, path) {
  if (value === null) return null;
  if (!isPlainObj(value)) return err(path, 'Expected trial object or null');
  return checkRules(value, path, TRIAL_RULES);
}

function checkCaseItem(item, path, seenIds) {
  if (!isPlainObj(item)) return err(path, 'Expected case object');
  if (!isNonEmptyStr(item.id)) return err(`${path}.id`, 'Non-empty string required');
  if (seenIds.has(item.id)) return err(`${path}.id`, `Duplicate case id: ${item.id}`);
  seenIds.add(item.id);

  const headerErr = checkRules(item, path, [
    ['jobId', isNonEmptyStr, 'Non-empty string required'],
    ['seed', isNonNegInt, 'Non-negative safe integer required'],
    ['scan', isEnum(ENUMS.scan), 'Invalid scan kind'],
  ]);
  if (headerErr) return headerErr;

  if (!isPlainObj(item.intent)) return err(`${path}.intent`, 'Expected intent object');
  if (typeof item.intent.orderId !== 'string' || typeof item.intent.opId !== 'string') {
    return err(`${path}.intent`, 'orderId and opId strings required');
  }
  if (!isNonNegInt(item.intent.units) || !isNonNegInt(item.intent.effects)) {
    return err(`${path}.intent`, 'units and effects must be non-negative safe integers');
  }

  for (const slot of ['baseline', 'candidate', 'patch']) {
    const trialErr = checkTrial(item[slot], `${path}.${slot}`);
    if (trialErr) return trialErr;
  }

  const tailErr = checkRules(item, path, [
    ['finding', isEnum(ENUMS.finding), 'Invalid finding'],
    ['decision', isEnum(ENUMS.decision), 'Invalid decision'],
    ['reason', (v) => typeof v === 'string', 'String required'],
    ['replay', (v) => Array.isArray(v) && v.every((s) => typeof s === 'string'), 'Expected array of strings'],
    ['evidence', Array.isArray, 'Expected array'],
  ]);
  return tailErr;
}

export function parseReport(raw) {
  if (!isPlainObj(raw)) return err('$', 'Report must be a JSON object');
  if (raw.schemaVersion !== REPORT_SCHEMA_VERSION) {
    return err('$.schemaVersion', `Unsupported schemaVersion: expected ${REPORT_SCHEMA_VERSION}`);
  }
  if (!ENUMS.mode.has(raw.mode)) return err('$.mode', 'Invalid mode');

  if (!isPlainObj(raw.shift)) return err('$.shift', 'Expected object');
  const shiftErr = checkRules(raw.shift, '$.shift', SHIFT_RULES);
  if (shiftErr) return shiftErr;
  if (raw.mode === 'fixture' && raw.shift.qualifying) {
    return err('$.shift.qualifying', 'Fixtures can never be marked qualifying');
  }

  if (!isPlainObj(raw.repo)) return err('$.repo', 'Expected object');
  const repoErr = checkRules(raw.repo, '$.repo', REPO_RULES);
  if (repoErr) return repoErr;

  if (!Array.isArray(raw.cases)) return err('$.cases', 'Expected array');
  const seenIds = new Set();
  for (let i = 0; i < raw.cases.length; i += 1) {
    const caseErr = checkCaseItem(raw.cases[i], `$.cases[${i}]`, seenIds);
    if (caseErr) return caseErr;
  }

  if (!isPlainObj(raw.checks)) return err('$.checks', 'Expected object');
  for (const gate of ['main', 'sonar', 'ci', 'preview']) {
    const node = raw.checks[gate];
    if (!isPlainObj(node)) return err(`$.checks.${gate}`, 'Expected check object');
    const gateErr = checkRules(node, `$.checks.${gate}`, CHECK_RULES);
    if (gateErr) return gateErr;
  }

  if (!isBool(raw.previewRequired)) return err('$.previewRequired', 'Boolean required');

  if (!isPlainObj(raw.links)) return err('$.links', 'Expected object');
  for (const linkKey of ['pr', 'log', 'sonarProject']) {
    if (!isOptStr(raw.links[linkKey])) return err(`$.links.${linkKey}`, 'Expected string or null');
  }

  if (!Array.isArray(raw.events)) return err('$.events', 'Expected array');
  for (let i = 0; i < raw.events.length; i += 1) {
    const ev = raw.events[i];
    const p = `$.events[${i}]`;
    if (!isPlainObj(ev)) return err(p, 'Expected event object');
    const evErr = checkRules(ev, p, EVENT_RULES);
    if (evErr) return evErr;
    const stringsOk = ['jobId', 'actor', 'kind', 'detail'].every((k) => typeof ev[k] === 'string');
    if (!stringsOk) return err(p, 'jobId, actor, kind, detail strings required');
  }

  return { ok: true, value: raw };
}

/**
 * Parse a raw JSON string into a validated NightShipReport.
 * Never falls back to fixture data.
 */
export function parseReportJson(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : 'Invalid JSON syntax';
    return err('$', `Invalid JSON: ${detail}`);
  }
  return parseReport(parsed);
}

/**
 * Derive concise read-only summary metrics and crash-resume signal from a valid report.
 */
export function summarizeReport(report) {
  const counts = {
    total: report.cases.length,
    regression: 0,
    clean: 0,
    baseline_failure: 0,
    inconclusive: 0,
    policy_review: 0,
    hold: 0,
    clear: 0,
    ready: 0,
    review: 0,
    patchedPass: 0,
  };

  for (const c of report.cases) {
    if (c.finding in counts) counts[c.finding] += 1;
    if (c.decision in counts) counts[c.decision] += 1;
    if (c.patch && c.patch.outcome === 'pass') counts.patchedPass += 1;
  }

  const resumedEvents = report.events.filter((ev) => ev.kind === 'worker.resumed');
  const skippedCases = resumedEvents.filter((ev) => ev.detail.toLowerCase().includes('skipped')).length;

  return {
    counts,
    resumeVerified: resumedEvents.length > 0,
    resumedEventCount: resumedEvents.length,
    skippedCases,
  };
}

/**
 * Generate a portable Markdown summary matching the read-only report state.
 */
export function formatMarkdownSummary(report) {
  const { counts, resumeVerified, skippedCases } = summarizeReport(report);
  const lines = [
    `# Night-Ship Morning Report — \`${report.shift.id}\``,
    '',
    `- **Mode:** \`${report.mode}\` | **Status:** \`${report.shift.status}\` | **Qualifying:** \`${report.shift.qualifying}\``,
    `- **Elapsed:** ${report.shift.elapsedSeconds}s | **Interventions:** ${report.shift.operatorInterventions}`,
    `- **Cases:** ${counts.total} total (${counts.regression} regressions, ${counts.clean} clean)`,
    `- **Base SHA:** \`${report.repo.baseSha}\``,
    `- **Candidate SHA:** \`${report.repo.candidateSha}\``,
  ];
  if (report.repo.patchSha) lines.push(`- **Patch SHA:** \`${report.repo.patchSha}\``);
  if (resumeVerified) lines.push(`- **Crash-resume:** verified (${skippedCases} skipped, not re-run)`);
  lines.push('', '## Checks', '');
  for (const key of ['main', 'sonar', 'ci', 'preview']) {
    const ch = report.checks[key];
    lines.push(`- **${key}:** \`${ch.state}\`${ch.sha ? ` (\`${ch.sha.slice(0, 7)}\`)` : ''}`);
  }
  lines.push('', '## Cases', '');
  for (const c of report.cases) {
    lines.push(`- **${c.id}** (\`${c.scan}\`): \`${c.finding}\` -> \`${c.decision}\` — ${c.reason}`);
  }
  return lines.join('\n');
}
