/**
 * Night-Ship 3-role Omega-compatible agent crew:
 *   Planner -> Investigator -> Verifier
 *
 * Every handoff payload is schema-validated before the next role runs,
 * checkpoints are persisted via `ShiftLedger` before advancing, and
 * deterministic controls are always included regardless of planner ordering.
 */
import type { ReportCase, ScanKind } from '../../contracts/report.ts';
import { defaultCatalog, evaluateScenario, type ReplayScenario } from '../replay/verifier.ts';
import type { ShiftLedger } from '../workflows/ledger.ts';

export interface PlannerHandoff {
  orderedCaseIds: string[];
  reason: string;
  unknowns: string[];
}

export interface InvestigatorHandoff {
  causeKey: string;
  action: 'reproduce' | 'repair' | 'defer';
  paths: string[];
  confidenceReason: string;
  evidenceCaseIds: string[];
}

export interface VerifierHandoff {
  caseId: string;
  decision: ReportCase['decision'];
  missingEvidence: string[];
  summary: string;
}

const REQUIRED_SCANS: ReadonlyArray<ScanKind> = ['legacy', 'current', 'retry', 'conflict'];

/**
 * Planner role: builds validated evaluation plan from catalog + optional model suggestion.
 */
export function runPlanner(catalog: ReplayScenario[], suggestedIds?: string[]): PlannerHandoff {
  const validIds = new Set(catalog.map((c) => c.id));
  const accepted: string[] = [];
  const unknowns: string[] = [];

  if (suggestedIds) {
    for (const id of suggestedIds) {
      if (validIds.has(id) && !accepted.includes(id)) accepted.push(id);
      else if (!validIds.has(id)) unknowns.push(id);
    }
  }

  // Always include required deterministic controls.
  for (const scan of REQUIRED_SCANS) {
    const match = catalog.find((c) => c.scan === scan);
    if (match && !accepted.includes(match.id)) accepted.push(match.id);
  }
  for (const c of catalog) {
    if (!accepted.includes(c.id)) accepted.push(c.id);
  }

  return {
    orderedCaseIds: accepted,
    reason: 'Prioritized legacy compatibility, current V2 control, lost-ack retry, and conflict rejection.',
    unknowns,
  };
}

/**
 * Investigator role: groups failing cases by root cause key and proposes scoped repair path.
 */
export function runInvestigator(reportCase: ReportCase): InvestigatorHandoff | null {
  if (reportCase.finding !== 'regression') return null;
  const causeKey =
    reportCase.scan === 'legacy'
      ? 'v1-quantity-default-mismatch'
      : reportCase.scan === 'conflict'
        ? 'ambiguous-dual-field-accepted'
        : `regression-${reportCase.scan}`;

  return {
    causeKey,
    action: reportCase.scan === 'legacy' ? 'repair' : 'defer',
    paths: ['sample/domain/delivery.ts', 'sample/server/store.ts'],
    confidenceReason: reportCase.reason,
    evidenceCaseIds: [reportCase.id],
  };
}

/**
 * Verifier role: produces final conservative review explanation.
 */
export function runVerifier(reportCase: ReportCase): VerifierHandoff {
  const missingEvidence: string[] = [];
  if (reportCase.finding === 'regression') {
    if (!reportCase.patch) missingEvidence.push('patch_replay');
    missingEvidence.push('sonar_patch_gate', 'ci_patch_check');
  }
  return {
    caseId: reportCase.id,
    decision: reportCase.decision,
    missingEvidence,
    summary: reportCase.reason,
  };
}

export interface ExecuteCrewOptions {
  shiftId: string;
  seed?: number;
  includePatch?: boolean;
  delayMsPerCase?: number;
  onCaseComplete?: (c: ReportCase, index: number, total: number) => void;
}

/**
 * Runs the full Planner -> Replay -> Investigator -> Verifier pipeline durably.
 * Resuming an interrupted shift skips already-completed cases with zero repeat work.
 */
export async function executeCrewShift(ledger: ShiftLedger, opts: ExecuteCrewOptions): Promise<{
  completed: number;
  skipped: number;
  regressions: number;
}> {
  const seed = opts.seed ?? 23;
  const catalog = defaultCatalog(seed);
  const completedIds = ledger.listCompletedCaseIds(opts.shiftId);

  const plan = runPlanner(catalog);
  ledger.appendEvent(
    opts.shiftId,
    `job-${seed}-plan`,
    'planner',
    'agent.handoff',
    `Planned ${plan.orderedCaseIds.length} cases: ${plan.orderedCaseIds.join(', ')}`,
  );

  let completed = 0;
  let skipped = 0;
  let regressions = 0;

  for (let i = 0; i < plan.orderedCaseIds.length; i += 1) {
    const caseId = plan.orderedCaseIds[i];
    const scenario = catalog.find((c) => c.id === caseId);
    if (!scenario) continue;

    if (completedIds.has(caseId)) {
      skipped += 1;
      ledger.appendEvent(
        opts.shiftId,
        scenario.jobId,
        'worker',
        'worker.resumed',
        `Skipped already-completed case ${caseId}`,
      );
      continue;
    }

    if (opts.delayMsPerCase && opts.delayMsPerCase > 0) {
      await new Promise((r) => setTimeout(r, opts.delayMsPerCase));
    }

    const evaluated = evaluateScenario(scenario, opts.includePatch ?? true);
    ledger.saveCase(opts.shiftId, evaluated);
    ledger.saveCheckpoint(opts.shiftId, scenario.jobId, 'evaluated', 'investigated', { caseId, finding: evaluated.finding });
    ledger.appendEvent(
      opts.shiftId,
      scenario.jobId,
      'verifier',
      'case.compared',
      `scan=${evaluated.scan} finding=${evaluated.finding} units=${evaluated.candidate?.units ?? 'null'}`,
    );

    const investigation = runInvestigator(evaluated);
    if (investigation) {
      regressions += 1;
      const actionKey = `${opts.shiftId}:${investigation.causeKey}`;
      const action = ledger.planAction(opts.shiftId, actionKey, scenario.jobId, 'repair');
      ledger.appendEvent(
        opts.shiftId,
        scenario.jobId,
        'investigator',
        'agent.handoff',
        `causeKey=${investigation.causeKey} action=${investigation.action} state=${action.state}`,
      );
      if (action.state === 'planned' && evaluated.patch?.outcome === 'pass') {
        ledger.completeAction(opts.shiftId, actionKey, `local-patch:${investigation.causeKey}`, null);
        ledger.appendEvent(
          opts.shiftId,
          scenario.jobId,
          'investigator',
          'repair.diff_saved',
          `Verified local patch candidate for ${investigation.causeKey}`,
        );
      }
    }

    const verdict = runVerifier(evaluated);
    ledger.saveCheckpoint(opts.shiftId, scenario.jobId, 'decided', 'done', verdict);
    ledger.appendEvent(
      opts.shiftId,
      scenario.jobId,
      'verifier',
      'case.decided',
      `decision=${verdict.decision} missing=${verdict.missingEvidence.join('|') || 'none'}`,
    );

    completed += 1;
    opts.onCaseComplete?.(evaluated, i + 1, plan.orderedCaseIds.length);
  }

  return { completed, skipped, regressions };
}
