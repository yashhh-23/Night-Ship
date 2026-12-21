/**
 * Night-Ship shared report contract (schemaVersion: 1).
 * Browser-safe: zero Node-only or external dependencies.
 *
 * Check field mapping:
 * - `checks.main`: SonarQube Cloud quality gate for the repository's `main` branch.
 * - `checks.sonar`: SonarQube Cloud analysis result for the current candidate/patch PR.
 * - `checks.ci`: CI check result for the current candidate/patch SHA.
 * - `checks.preview`: Optional stateless preview probe bound to the exact SHA.
 */

export const REPORT_SCHEMA_VERSION = 1;

export type ReportMode = 'fixture' | 'live' | 'drill';
export type ShiftStatus = 'running' | 'complete' | 'interrupted' | 'failed';
export type ScanKind = 'legacy' | 'current' | 'retry' | 'queue' | 'conflict' | 'boundary';
export type TrialOutcome = 'pass' | 'fail' | 'unknown';
export type FindingKind = 'clean' | 'regression' | 'baseline_failure' | 'inconclusive' | 'policy_review';
export type DecisionKind = 'clear' | 'hold' | 'ready' | 'review';
export type CheckState = 'pass' | 'fail' | 'pending' | 'unknown' | 'stale' | 'unavailable';

export interface ShiftInfo {
  id: string;
  status: ShiftStatus;
  startedAt: string;
  endedAt: string | null;
  observedAt: string;
  elapsedSeconds: number;
  operatorInterventions: number;
  qualifying: boolean;
}

export interface RepoInfo {
  slug: string;
  baseSha: string;
  candidateSha: string;
  patchSha: string | null;
  rulesVersion: string;
}

export interface IntentRecord {
  orderId: string;
  opId: string;
  units: number;
  effects: number;
  /** Optional operation label (e.g. "deliver") for UI display. */
  action?: string;
}

export interface TrialObservation {
  http: number | null;
  orderId: string | null;
  units: number | null;
  effects: number | null;
  attempts: number | null;
  outcome: TrialOutcome;
}

export interface EvidenceLink {
  label: string;
  url: string;
}

export interface ReportCase {
  id: string;
  jobId: string;
  seed: number;
  scan: ScanKind;
  intent: IntentRecord;
  baseline: TrialObservation | null;
  candidate: TrialObservation | null;
  patch: TrialObservation | null;
  finding: FindingKind;
  decision: DecisionKind;
  reason: string;
  replay: string[];
  evidence: EvidenceLink[];
}

export interface CheckResult {
  state: CheckState;
  sha: string | null;
  url: string | null;
}

export interface ReportChecks {
  /** SonarQube Cloud quality gate on `main` (independent of patch checks). */
  main: CheckResult;
  /** SonarQube Cloud result for the current candidate/patch PR. */
  sonar: CheckResult;
  /** CI result for the current candidate/patch SHA. */
  ci: CheckResult;
  /** Optional deployed preview probe bound to the exact SHA. */
  preview: CheckResult;
}

export interface ReportLinks {
  pr: string | null;
  log: string | null;
  sonarProject: string | null;
}

export interface ReportEvent {
  seq: number;
  at: string;
  jobId: string;
  actor: string;
  kind: string;
  detail: string;
}

export interface NightShipReport {
  schemaVersion: 1;
  mode: ReportMode;
  shift: ShiftInfo;
  repo: RepoInfo;
  cases: ReportCase[];
  checks: ReportChecks;
  previewRequired: boolean;
  links: ReportLinks;
  events: ReportEvent[];
  /** Optional indicator when `events` is an excerpt of a larger full log. */
  eventsTruncated?: boolean;
  /** Optional total event count in the full log. */
  totalEventCount?: number;
}

export type ParseResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string; path: string };

const REPORT_MODES = new Set<string>(['fixture', 'live', 'drill']);
const SHIFT_STATUSES = new Set<string>(['running', 'complete', 'interrupted', 'failed']);
const SCAN_KINDS = new Set<string>(['legacy', 'current', 'retry', 'queue', 'conflict', 'boundary']);
const TRIAL_OUTCOMES = new Set<string>(['pass', 'fail', 'unknown']);
const FINDINGS = new Set<string>(['clean', 'regression', 'baseline_failure', 'inconclusive', 'policy_review']);
const DECISIONS = new Set<string>(['clear', 'hold', 'ready', 'review']);
const CHECK_STATES = new Set<string>(['pass', 'fail', 'pending', 'unknown', 'stale', 'unavailable']);
const SHA_RE = /^[0-9a-f]{40}$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isIsoDate(value: unknown): value is string {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value));
}

function isSafeNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

function isNullableSafeInt(value: unknown): value is number | null {
  return value === null || (typeof value === 'number' && Number.isSafeInteger(value));
}

function isNullableNonNegInt(value: unknown): value is number | null {
  return value === null || isSafeNonNegativeInt(value);
}

function validateTrial(raw: unknown, path: string): ParseResult<TrialObservation | null> {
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
  return { ok: true, value: raw as unknown as TrialObservation };
}

function validateCheck(raw: unknown, path: string): ParseResult<CheckResult> {
  if (!isRecord(raw)) return { ok: false, error: 'Expected check object', path };
  if (typeof raw.state !== 'string' || !CHECK_STATES.has(raw.state)) {
    return { ok: false, error: 'Invalid check state', path: `${path}.state` };
  }
  if (!isNullableString(raw.sha)) return { ok: false, error: 'Expected string or null', path: `${path}.sha` };
  if (!isNullableString(raw.url)) return { ok: false, error: 'Expected string or null', path: `${path}.url` };
  return { ok: true, value: raw as unknown as CheckResult };
}

export function parseReport(raw: unknown): ParseResult<NightShipReport> {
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
  const seenCaseIds = new Set<string>();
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
  for (const key of ['main', 'sonar', 'ci', 'preview'] as const) {
    const res = validateCheck(raw.checks[key], `$.checks.${key}`);
    if (!res.ok) return res;
  }

  if (typeof raw.previewRequired !== 'boolean') {
    return { ok: false, error: 'Boolean required', path: '$.previewRequired' };
  }

  if (!isRecord(raw.links)) return { ok: false, error: 'Expected object', path: '$.links' };
  for (const key of ['pr', 'log', 'sonarProject'] as const) {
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

  return { ok: true, value: raw as unknown as NightShipReport };
}
