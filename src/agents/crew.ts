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
import {
  createNightShipOmega,
  buildPlannerWorkflow,
  buildCaseWorkflow,
  extractOmegaReceipt,
  validatePlannerHandoff,
  validateInvestigatorHandoff,
  validateVerifierHandoff,
  OmegaExecutionError,
  type OmegaProviderMode,
  type OmegaCrewReceipt,
} from './omega-runtime.ts';
import { join, dirname } from 'node:path';

export interface PlannerHandoff {
  orderedCaseIds: string[];
  reason: string;
  unknowns: string[];
}

export function requireToolStepOutput(run: any, nodeId: string): any {
  const steps = run.steps ?? run.run?.steps ?? [];
  const step = steps.find((s: any) => s.nodeId === nodeId || s.id === nodeId);
  if (!step || step.status !== 'succeeded') {
    throw new OmegaExecutionError(`Tool node ${nodeId} did not succeed (status: ${step?.status ?? 'missing'})`);
  }
  if (step.toolResult && step.toolResult.ok === false) {
    throw new OmegaExecutionError(`Tool execution failed for ${nodeId}: ${step.toolResult.error ?? 'unknown'}`);
  }
  const content = step.toolResult && 'content' in step.toolResult
    ? step.toolResult.content
    : (step.output && typeof step.output === 'object' && 'content' in step.output
      ? step.output.content
      : step.output);
  if (content === undefined) {
    throw new OmegaExecutionError(`Tool node ${nodeId} produced undefined content`);
  }
  return content;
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
  batchIndex?: number;
  seed?: number;
  includePatch?: boolean;
  delayMsPerCase?: number;
  onCaseComplete?: (c: ReportCase, index: number, total: number) => void;
  providerMode?: OmegaProviderMode;
  model?: string;
  provider?: any;
  omegaCheckpointPath?: string;
  maxModelCalls?: number;
}

/**
 * Runs the full Planner -> Replay -> Investigator -> Verifier pipeline durably via Omega core.
 */
export async function executeCrewShift(ledger: ShiftLedger, opts: ExecuteCrewOptions): Promise<{
  completed: number;
  skipped: number;
  regressions: number;
  omegaWorkflowRunIds: string[];
  checkpointPath: string;
}> {
  const seed = opts.seed ?? 23;
  const batchIndex = opts.batchIndex ?? 1;
  const catalog = defaultCatalog(seed);
  const completedIds = ledger.listCompletedCaseIds(opts.shiftId);

  const checkpointPath =
    opts.omegaCheckpointPath ?? join(dirname(ledger.dbPath ?? '.night-ship'), 'omega', `${opts.shiftId}-runs.json`);

  const omega = createNightShipOmega({
    providerMode: opts.providerMode,
    model: opts.model,
    provider: opts.provider,
    checkpointFile: checkpointPath,
    maxModelCalls: opts.maxModelCalls,
    toolsHandlers: {
      planCatalog: (input: any, context: any) => runPlanner(catalog, context?.suggestedIds),
      replayCase: (input: { scenario: ReplayScenario; includePatch: boolean }, context: any) => {
        const evaluatedRaw = evaluateScenario(input.scenario, input.includePatch ?? true);
        return evaluatedRaw;
      },
      investigateCase: (evaluated: ReportCase, context: any) => {
        const reportCase = evaluated?.reportCase ?? evaluated;
        const investigation = runInvestigator(reportCase);
        return { reportCase, investigation };
      },
      verifyCase: (input: any, context: any) => {
        const reportCase = input?.reportCase ?? input;
        return runVerifier(reportCase);
      },
    },
  });

  const plannerWorkflow = buildPlannerWorkflow(omega.agents, omega.tools);
  const caseWorkflow = buildCaseWorkflow(omega.agents, omega.tools);

  const omegaWorkflowRunIds: string[] = [];

  // Run planner workflow
  let plan: ReturnType<typeof runPlanner>;
  let planReceipt: OmegaCrewReceipt;
  try {
    const planRun = await omega.app.runWorkflow(
      plannerWorkflow,
      { seed, catalog },
      {
        threadId: `${opts.shiftId}:b${batchIndex}:plan`,
        checkpointer: omega.checkpointer,
      },
    );
    omegaWorkflowRunIds.push(planRun.id);

    const rawPlan = requireToolStepOutput(planRun, 'plan_tool');
    plan = validatePlannerHandoff(rawPlan);

    planReceipt = extractOmegaReceipt(planRun, 'planner_agent', 'planner', {
      providerMode: omega.providerMode,
      modelId: omega.modelId,
      workflowId: plannerWorkflow.id,
    });

    ledger.appendEvent(
      opts.shiftId,
      `job-${seed}-b${batchIndex}-plan`,
      'planner',
      'agent.handoff',
      `engine=omega-core workflowRunId=${planReceipt.workflowRunId} traceId=${planReceipt.traceId} runtimeRunId=${planReceipt.runtimeRunId} checkpoints=${planReceipt.checkpointCount} batch=${batchIndex} seed=${seed} planned=${plan.orderedCaseIds.length}`,
    );
  } catch (err: any) {
    ledger.appendEvent(
      opts.shiftId,
      `job-${seed}-b${batchIndex}-plan`,
      'planner',
      'agent.failed',
      `Planner workflow failed: ${err.message}`,
    );
    throw err;
  }

  let completed = 0;
  let skipped = 0;
  let regressions = 0;

  for (let i = 0; i < plan.orderedCaseIds.length; i += 1) {
    const baseCaseId = plan.orderedCaseIds[i];
    const scenario = catalog.find((c) => c.id === baseCaseId);
    if (!scenario) continue;

    const occurrenceId = opts.batchIndex !== undefined ? `b${batchIndex}-${baseCaseId}` : baseCaseId;
    const jobId = opts.batchIndex !== undefined ? `${scenario.jobId}-b${batchIndex}` : scenario.jobId;
    const priorCheckpoint = ledger.getCheckpoint(opts.shiftId, jobId);

    if (completedIds.has(occurrenceId) && priorCheckpoint?.nextStep === 'done') {
      skipped += 1;
      ledger.appendEvent(
        opts.shiftId,
        jobId,
        'worker',
        'worker.resumed',
        `Skipped already-decided case ${occurrenceId}`,
      );
      continue;
    }

    if (opts.delayMsPerCase && opts.delayMsPerCase > 0) {
      await new Promise((r) => setTimeout(r, opts.delayMsPerCase));
    }

    ledger.appendEvent(
      opts.shiftId,
      jobId,
      'worker',
      'case.started',
      `batch=${batchIndex} case=${occurrenceId} scan=${scenario.scan}`,
    );

    try {
      const caseRun = await omega.app.runWorkflow(
        caseWorkflow,
        { scenario, includePatch: opts.includePatch ?? true },
        {
          threadId: `${opts.shiftId}:${jobId}`,
          checkpointer: omega.checkpointer,
        },
      );
      omegaWorkflowRunIds.push(caseRun.id);

      const rawEval = requireToolStepOutput(caseRun, 'replay_tool');
      const evaluated: ReportCase = { ...rawEval, id: occurrenceId, jobId };

      ledger.saveCase(opts.shiftId, evaluated);

      const rawInvestigatorOut = requireToolStepOutput(caseRun, 'investigator_tool');
      const reportCase = rawInvestigatorOut.reportCase ?? evaluated;
      const rawInvestigation = rawInvestigatorOut.investigation;
      const investigation = rawInvestigation ? validateInvestigatorHandoff(rawInvestigation) : null;

      const investigatorReceipt = extractOmegaReceipt(caseRun, 'investigator_agent', 'investigator', {
        providerMode: omega.providerMode,
        modelId: omega.modelId,
        workflowId: caseWorkflow.id,
      });

      ledger.saveCheckpoint(opts.shiftId, jobId, 'evaluated', 'investigated', {
        caseId: occurrenceId,
        finding: evaluated.finding,
        workflowRunId: caseRun.id,
        traceId: caseRun.traceId,
        runtimeRunId: investigatorReceipt.runtimeRunId,
      });

      ledger.appendEvent(
        opts.shiftId,
        jobId,
        'verifier',
        'case.compared',
        `scan=${evaluated.scan} finding=${evaluated.finding} units=${evaluated.candidate?.units ?? 'null'}`,
      );

      if (investigation && investigation.action === 'reproduce') {
        regressions += 1;
      } else if (investigation && investigation.action === 'repair') {
        regressions += 1;
        const actionKey = `${opts.shiftId}:${investigation.causeKey}`;
        const action = ledger.planAction(opts.shiftId, actionKey, jobId, 'repair');
        ledger.appendEvent(
          opts.shiftId,
          jobId,
          'investigator',
          'agent.handoff',
          `engine=omega-core workflowRunId=${investigatorReceipt.workflowRunId} traceId=${caseRun.traceId} runtimeRunId=${investigatorReceipt.runtimeRunId} causeKey=${investigation.causeKey} action=repair state=${action.state}`,
        );
      } else if (investigation && investigation.action === 'defer') {
        regressions += 1;
        ledger.appendEvent(
          opts.shiftId,
          jobId,
          'investigator',
          'agent.handoff',
          `engine=omega-core workflowRunId=${investigatorReceipt.workflowRunId} traceId=${caseRun.traceId} runtimeRunId=${investigatorReceipt.runtimeRunId} causeKey=${investigation.causeKey} action=defer (no automated edit permitted)`,
        );
      } else {
        ledger.appendEvent(
          opts.shiftId,
          jobId,
          'investigator',
          'agent.handoff',
          `engine=omega-core workflowRunId=${investigatorReceipt.workflowRunId} traceId=${caseRun.traceId} runtimeRunId=${investigatorReceipt.runtimeRunId} action=none`,
        );
      }

      const rawVerifierOut = requireToolStepOutput(caseRun, 'verifier_tool');
      const verdict = validateVerifierHandoff(rawVerifierOut);

      const verifierAgentReceipt = extractOmegaReceipt(caseRun, 'verifier_agent', 'verifier', {
        providerMode: omega.providerMode,
        modelId: omega.modelId,
        workflowId: caseWorkflow.id,
      });

      ledger.appendEvent(
        opts.shiftId,
        jobId,
        'verifier',
        'agent.handoff',
        `engine=omega-core workflowRunId=${verifierAgentReceipt.workflowRunId} traceId=${caseRun.traceId} runtimeRunId=${verifierAgentReceipt.runtimeRunId} decision=${verdict.decision}`,
      );

      ledger.saveCheckpoint(opts.shiftId, jobId, 'decided', 'done', {
        ...verdict,
        workflowRunId: caseRun.id,
        traceId: caseRun.traceId,
        runtimeRunId: verifierAgentReceipt.runtimeRunId,
      });

      ledger.appendEvent(
        opts.shiftId,
        jobId,
        'verifier',
        'case.decided',
        `decision=${verdict.decision} missing=${verdict.missingEvidence.join('|') || 'none'}`,
      );

      completed += 1;
      opts.onCaseComplete?.(evaluated, i + 1, plan.orderedCaseIds.length);
    } catch (err: any) {
      ledger.appendEvent(
        opts.shiftId,
        jobId,
        'agent',
        'agent.failed',
        `Case workflow failed for ${occurrenceId}: ${err.message}`,
      );
      throw err;
    }
  }

  return { completed, skipped, regressions, omegaWorkflowRunIds, checkpointPath };
}
