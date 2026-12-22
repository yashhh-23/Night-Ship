/**
 * Independent Night-Ship replay verifier.
 * Captures intent before serialization, runs isolated SQLite trials,
 * reads persisted state from a fresh connection, and classifies conservatively.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyDelivery, initDeliveryDb, readOrderFresh, seedOrder, type ServerMode } from '../../sample/server/store.ts';
import type {
  DecisionKind,
  FindingKind,
  IntentRecord,
  ReportCase,
  ScanKind,
  TrialObservation,
} from '../../contracts/report.ts';

export interface ReplayScenario {
  id: string;
  jobId: string;
  seed: number;
  scan: ScanKind;
  intent: IntentRecord;
  payload: Record<string, unknown>;
  expectReject?: boolean;
  attempts?: number;
  replaySteps: string[];
}

export function runIsolatedTrial(scenario: ReplayScenario, mode: ServerMode): TrialObservation {
  const dir = mkdtempSync(join(tmpdir(), `night-ship-${mode}-`));
  const dbPath = join(dir, 'trial.sqlite');
  const sentinelOrderId = 'ORD-SENTINEL';
  const attempts = scenario.attempts ?? 1;

  try {
    const db = initDeliveryDb(dbPath);
    seedOrder(db, scenario.intent.orderId, 0);
    seedOrder(db, sentinelOrderId, 999);

    let lastHttp: number | null = null;
    try {
      for (let i = 0; i < attempts; i += 1) {
        const res = applyDelivery(db, scenario.payload, mode);
        lastHttp = res.http;
      }
    } finally {
      db.close();
    }

    const observed = readOrderFresh(dbPath, scenario.intent.orderId);
    const sentinel = readOrderFresh(dbPath, sentinelOrderId);
    if (!observed || !sentinel || sentinel.totalUnits !== 999 || sentinel.effectCount !== 0) {
      return {
        http: lastHttp,
        orderId: observed?.orderId ?? null,
        units: observed?.totalUnits ?? null,
        effects: observed?.effectCount ?? null,
        attempts,
        outcome: 'unknown',
      };
    }

    const unitsMatch = observed.totalUnits === scenario.intent.units;
    const effectsMatch = observed.effectCount === scenario.intent.effects;
    const rejectMatch = scenario.expectReject ? lastHttp !== null && lastHttp >= 400 && observed.effectCount === 0 : true;
    const pass = scenario.expectReject ? rejectMatch : unitsMatch && effectsMatch;

    return {
      http: lastHttp,
      orderId: observed.orderId,
      units: observed.totalUnits,
      effects: observed.effectCount,
      attempts,
      outcome: pass ? 'pass' : 'fail',
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function classifyComparison(
  baseline: TrialObservation,
  candidate: TrialObservation,
  patch: TrialObservation | null,
): { finding: FindingKind; decision: DecisionKind; reason: string } {
  if (baseline.outcome === 'unknown' || candidate.outcome === 'unknown') {
    return {
      finding: 'inconclusive',
      decision: 'hold',
      reason: 'Fresh store observation or sentinel check was unavailable.',
    };
  }
  if (baseline.outcome === 'fail') {
    return {
      finding: 'baseline_failure',
      decision: 'hold',
      reason: 'Same failure already observed in baseline build; diagnose before attributing regression.',
    };
  }
  if (candidate.outcome === 'pass') {
    return {
      finding: 'clean',
      decision: 'clear',
      reason: 'Candidate preserved all checked invariants with fresh read verification.',
    };
  }
  if (patch && patch.outcome === 'pass') {
    return {
      finding: 'regression',
      decision: 'hold',
      reason: 'Regression confirmed; built-in reference fixture passed (not a generated repair). Awaiting authorized Tirion patch and exact-SHA CI/Sonar checks.',
    };
  }
  return {
    finding: 'regression',
    decision: 'hold',
    reason: `Confirmed mismatch: candidate stored ${candidate.units ?? 'null'} units with ${candidate.effects ?? 'null'} effects (HTTP ${candidate.http ?? 'null'}).`,
  };
}

export function evaluateScenario(scenario: ReplayScenario, includePatch = false): ReportCase {
  const baseline = runIsolatedTrial(scenario, 'baseline');
  const candidate = runIsolatedTrial(scenario, 'candidate');
  const patch = includePatch && candidate.outcome === 'fail' ? runIsolatedTrial(scenario, 'patched') : null;
  const { finding, decision, reason } = classifyComparison(baseline, candidate, patch);

  return {
    id: scenario.id,
    jobId: scenario.jobId,
    seed: scenario.seed,
    scan: scenario.scan,
    intent: scenario.intent,
    baseline,
    candidate,
    patch,
    finding,
    decision,
    reason,
    replay: scenario.replaySteps,
    evidence: [],
  };
}

export function defaultCatalog(seed = 23): ReplayScenario[] {
  return [
    {
      id: 'case-legacy-01',
      jobId: `job-${seed}-01`,
      seed,
      scan: 'legacy',
      intent: { orderId: `ORD-${seed}01`, opId: `OP-${seed}01`, units: 12, effects: 1, action: 'deliver' },
      payload: { orderId: `ORD-${seed}01`, opId: `OP-${seed}01`, quantity: 12 },
      replaySteps: ['Queue legacy V1 delivery (quantity=12)', 'Reconnect to candidate', 'Read committed row from fresh connection'],
    },
    {
      id: 'case-current-02',
      jobId: `job-${seed}-02`,
      seed,
      scan: 'current',
      intent: { orderId: `ORD-${seed}02`, opId: `OP-${seed}02`, units: 37, effects: 1, action: 'deliver' },
      payload: { orderId: `ORD-${seed}02`, opId: `OP-${seed}02`, unitsDelivered: 37 },
      replaySteps: ['Send current V2 payload (unitsDelivered=37)', 'Read committed row from fresh connection'],
    },
    {
      id: 'case-retry-03',
      jobId: `job-${seed}-03`,
      seed,
      scan: 'retry',
      intent: { orderId: `ORD-${seed}03`, opId: `OP-${seed}03`, units: 15, effects: 1, action: 'deliver' },
      payload: { orderId: `ORD-${seed}03`, opId: `OP-${seed}03`, unitsDelivered: 15 },
      attempts: 2,
      replaySteps: ['Commit delivery', 'Simulate lost acknowledgement', 'Retry same opId', 'Assert single effect'],
    },
    {
      id: 'case-conflict-04',
      jobId: `job-${seed}-04`,
      seed,
      scan: 'conflict',
      intent: { orderId: `ORD-${seed}04`, opId: `OP-${seed}04`, units: 0, effects: 0, action: 'deliver' },
      payload: { orderId: `ORD-${seed}04`, opId: `OP-${seed}04`, quantity: 12, unitsDelivered: 5 },
      expectReject: true,
      replaySteps: ['Send conflicting quantity and unitsDelivered', 'Expect explicit 422 rejection', 'Assert zero effects'],
    },
  ];
}
