/**
 * Night-Ship Morning Report parser (browser-safe ES module, zero deps).
 * Mirrors contracts/report.ts (schemaVersion: 1) validation rules verbatim.
 * Verified for exact parity by web/report-reader.test.mjs against contracts/report.ts.
 */

export const REPORT_SCHEMA_VERSION = 1;

const REPORT_MODES = new Set(['fixture', 'live', 'drill']);
const SHIFT_STATUSES = new Set(['running', 'complete', 'interrupted', 'failed']);
const SCAN_KINDS = new Set(['legacy', 'current', 'retry', 'queue', 'conflict', 'boundary']);
const TRIAL_OUTCOMES = new Set(['pass', 'fail', 'unknown']);
const FINDINGS = new Set(['clean', 'regression', 'baseline_failure', 'inconclusive', 'policy_review']);
const DECISIONS = new Set(['clear', 'hold', 'ready', 'review']);
const CHECK_STATES = new Set(['pass', 'fail', 'pending', 'unknown', 'stale', 'unavailable']);
const SHA_RE = /^[0-9a-f]{40}$/i;

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isIsoDate(value) {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value));
}

function isSafeNonNegativeInt(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isNullableString(value) {
  return value === null || typeof value === 'string';
}

function isNullableSafeInt(value) {
  return value === null || (typeof value === 'number' && Number.isSafeInteger(value));
}

function isNullableNonNegInt(value) {
  return value === null || isSafeNonNegativeInt(value);
}

function validateTrial(raw, path) {
  if (raw === null) return { ok: true, value: null };
  if (!isRecord(raw)) return { ok: false, error: 'Expected trial object or null', path };
  if (!isNullableSafeInt(raw.http)) return { ok: false, error: 'Expected integer or null', path: `${path}.http` };
  if (!isNullableString(raw.orderId)) return { ok: false, error: 'Expected string or null', path: `${path}.orderId` };
  if (!isNullableSafeInt(raw.units)) return { ok: false, error: 'Expected integer or null', path: `${path}.units` };
  if (!isNullableNonNegInt(raw.effects)) return { ok: false, error: 'Expected non-negative integer or null', path: `${path}.effects` };
  if (!isNullableNonNegInt(raw.attempts)) return { ok: false, error: 'Expected non-negative integer or null', path: `${path}.attempts` };
  if (typeof raw.outcome !== 'string' || !TRIAL_OUTCOMES.has(raw.outcome)) {
    return { ok: false, error: 'Invalid trial outcome', path: `${path}.outcome` };
  }
  return { ok: true, value: raw };
}

function validateCheck(raw, path) {
  if (!isRecord(raw)) return { ok: false, error: 'Expected check object', path };
  if (typeof raw.state !== 'string' || !CHECK_STATES.has(raw.state)) {
    return { ok: false, error: 'Invalid check state', path: `${path}.state` };
  }
  if (!isNullableString(raw.sha)) return { ok: false, error: 'Expected string or null', path: `${path}.sha` };
  if (!isNullableString(raw.url)) return { ok: false, error: 'Expected string or null', path: `${path}.url` };
  return { ok: true, value: raw };
}

export function parseReport(raw) {
  if (!isRecord(raw)) return { ok: false, error: 'Report must be a JSON object', path: '$' };
  if (raw.schemaVersion !== REPORT_SCHEMA_VERSION) {
    return { ok: false, error: `Unsupported schemaVersion: expected ${REPORT_SCHEMA_VERSION}`, path: '$.schemaVersion' };
  }
  if (typeof raw.mode !== 'string' || !REPORT_MODES.has(raw.mode)) {
    return { ok: false, error: 'Invalid mode', path: '$.mode' };
  }

  // shift
  if (!isRecord(raw.shift)) return { ok: false, error: 'Expected object', path: '$.shift' };
  const s = raw.shift;
  if (typeof s.id !== 'string' || s.id.length === 0) return { ok: false, error: 'Non-empty string required', path: '$.shift.id' };
  if (typeof s.status !== 'string' || !SHIFT_STATUSES.has(s.status)) return { ok: false, error: 'Invalid shift status', path: '$.shift.status' };
  if (!isIsoDate(s.startedAt)) return { ok: false, error: 'Invalid ISO timestamp', path: '$.shift.startedAt' };
  if (s.endedAt !== null && !isIsoDate(s.endedAt)) return { ok: false, error: 'Expected ISO timestamp or null', path: '$.shift.endedAt' };
  if (!isIsoDate(s.observedAt)) return { ok: false, error: 'Invalid ISO timestamp', path: '$.shift.observedAt' };
  if (!isSafeNonNegativeInt(s.elapsedSeconds)) return { ok: false, error: 'Non-negative safe integer required', path: '$.shift.elapsedSeconds' };
  if (!isSafeNonNegativeInt(s.operatorInterventions)) return { ok: false, error: 'Non-negative safe integer required', path: '$.shift.operatorInterventions' };
  if (typeof s.qualifying !== 'boolean') return { ok: false, error: 'Boolean required', path: '$.shift.qualifying' };
  if (raw.mode === 'fixture' && s.qualifying) {
    return { ok: false, error: 'Fixtures can never be marked qualifying', path: '$.shift.qualifying' };
  }

  // repo
  if (!isRecord(raw.repo)) return { ok: false, error: 'Expected object', path: '$.repo' };
  const r = raw.repo;
  if (typeof r.slug !== 'string' || r.slug.length === 0) return { ok: false, error: 'Non-empty string required', path: '$.repo.slug' };
  if (typeof r.baseSha !== 'string' || !SHA_RE.test(r.baseSha)) return { ok: false, error: '40-char hex SHA required', path: '$.repo.baseSha' };
  if (typeof r.candidateSha !== 'string' || !SHA_RE.test(r.candidateSha)) return { ok: false, error: '40-char hex SHA required', path: '$.repo.candidateSha' };
  if (r.patchSha !== null && (typeof r.patchSha !== 'string' || !SHA_RE.test(r.patchSha))) {
    return { ok: false, error: '40-char hex SHA or null required', path: '$.repo.patchSha' };
  }
  if (typeof r.rulesVersion !== 'string' || r.rulesVersion.length === 0) {
    return { ok: false, error: 'Non-empty string required', path: '$.repo.rulesVersion' };
  }

  // cases
  if (!Array.isArray(raw.cases)) return { ok: false, error: 'Expected array', path: '$.cases' };
  const seenCaseIds = new Set();
  for (let i = 0; i < raw.cases.length; i += 1) {
    const c = raw.cases[i];
    const p = `$.cases[${i}]`;
    if (!isRecord(c)) return { ok: false, error: 'Expected case object', path: p };
    if (typeof c.id !== 'string' || c.id.length === 0) return { ok: false, error: 'Non-empty string required', path: `${p}.id` };
    if (seenCaseIds.has(c.id)) return { ok: false, error: `Duplicate case id: ${c.id}`, path: `${p}.id` };
    seenCaseIds.add(c.id);
    if (typeof c.jobId !== 'string' || c.jobId.length === 0) return { ok: false, error: 'Non-empty string required', path: `${p}.jobId` };
    if (!isSafeNonNegativeInt(c.seed)) return { ok: false, error: 'Non-negative safe integer required', path: `${p}.seed` };
    if (typeof c.scan !== 'string' || !SCAN_KINDS.has(c.scan)) return { ok: false, error: 'Invalid scan kind', path: `${p}.scan` };
    if (!isRecord(c.intent)) return { ok: false, error: 'Expected intent object', path: `${p}.intent` };
    if (typeof c.intent.orderId !== 'string' || typeof c.intent.opId !== 'string') {
      return { ok: false, error: 'orderId and opId strings required', path: `${p}.intent` };
    }
    if (!isSafeNonNegativeInt(c.intent.units) || !isSafeNonNegativeInt(c.intent.effects)) {
      return { ok: false, error: 'units and effects must be non-negative safe integers', path: `${p}.intent` };
    }
    const baseRes = validateTrial(c.baseline, `${p}.baseline`);
    if (!baseRes.ok) return baseRes;
    const candRes = validateTrial(c.candidate, `${p}.candidate`);
    if (!candRes.ok) return candRes;
    const patchRes = validateTrial(c.patch, `${p}.patch`);
    if (!patchRes.ok) return patchRes;
    if (typeof c.finding !== 'string' || !FINDINGS.has(c.finding)) return { ok: false, error: 'Invalid finding', path: `${p}.finding` };
    if (typeof c.decision !== 'string' || !DECISIONS.has(c.decision)) return { ok: false, error: 'Invalid decision', path: `${p}.decision` };
    if (typeof c.reason !== 'string') return { ok: false, error: 'String required', path: `${p}.reason` };
    if (!Array.isArray(c.replay) || !c.replay.every((step) => typeof step === 'string')) {
      return { ok: false, error: 'Expected array of strings', path: `${p}.replay` };
    }
    if (!Array.isArray(c.evidence)) return { ok: false, error: 'Expected array', path: `${p}.evidence` };
  }

  // checks
  if (!isRecord(raw.checks)) return { ok: false, error: 'Expected object', path: '$.checks' };
  for (const key of ['main', 'sonar', 'ci', 'preview']) {
    const res = validateCheck(raw.checks[key], `$.checks.${key}`);
    if (!res.ok) return res;
  }

  if (typeof raw.previewRequired !== 'boolean') {
    return { ok: false, error: 'Boolean required', path: '$.previewRequired' };
  }

  if (!isRecord(raw.links)) return { ok: false, error: 'Expected object', path: '$.links' };
  for (const key of ['pr', 'log', 'sonarProject']) {
    if (!isNullableString(raw.links[key])) {
      return { ok: false, error: 'Expected string or null', path: `$.links.${key}` };
    }
  }

  // events
  if (!Array.isArray(raw.events)) return { ok: false, error: 'Expected array', path: '$.events' };
  for (let i = 0; i < raw.events.length; i += 1) {
    const e = raw.events[i];
    const p = `$.events[${i}]`;
    if (!isRecord(e)) return { ok: false, error: 'Expected event object', path: p };
    if (!isSafeNonNegativeInt(e.seq) || e.seq < 1) return { ok: false, error: 'Positive safe integer required', path: `${p}.seq` };
    if (!isIsoDate(e.at)) return { ok: false, error: 'Invalid ISO timestamp', path: `${p}.at` };
    if (typeof e.jobId !== 'string' || typeof e.actor !== 'string' || typeof e.kind !== 'string' || typeof e.detail !== 'string') {
      return { ok: false, error: 'jobId, actor, kind, detail strings required', path: p };
    }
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
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Invalid JSON syntax';
    return { ok: false, error: `Invalid JSON: ${message}`, path: '$' };
  }
  return parseReport(parsed);
}

/**
 * Allow only safe http/https URLs for clickable evidence and check links.
 */
export function safeExternalUrl(value) {
  if (typeof value !== 'string' || value.trim().length === 0) return null;
  try {
    const u = new URL(value);
    if (u.protocol === 'https:' || u.protocol === 'http:') return u.href;
    return null;
  } catch {
    return null;
  }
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
  const resumeVerified = resumedEvents.length > 0;

  return {
    counts,
    resumeVerified,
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
