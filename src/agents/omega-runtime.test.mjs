import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ShiftLedger } from '../workflows/ledger.ts';
import {
  createNightShipOmega,
  buildPlannerWorkflow,
  buildCaseWorkflow,
  extractOmegaReceipt,
  validatePlannerHandoff,
  validateInvestigatorHandoff,
  validateVerifierHandoff,
  OmegaConfigurationError,
  OmegaExecutionError,
  OmegaHandoffError,
} from './omega-runtime.ts';
import { executeCrewShift } from './crew.ts';
import { defaultCatalog, evaluateScenario } from '../replay/verifier.ts';

test('1. Each required role genuinely executes through Omega with authentic workflowRunId, traceId, distinct runtimeRunId, and checkpoint JSON file', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'night-ship-omega-test-'));
  process.env.OMEGA_HOME = tmp;
  try {
    const dbPath = join(tmp, 'shift.db');
    const checkpointFile = join(tmp, 'omega-runs.json');
    const ledger = new ShiftLedger(dbPath);

    const omega = createNightShipOmega({ checkpointFile });
    const catalog = defaultCatalog(23);

    const plannerWorkflow = buildPlannerWorkflow(omega.agents, omega.tools);
    const planRun = await omega.app.runWorkflow(
      plannerWorkflow,
      { seed: 23, catalog },
      { threadId: 'test-planner', checkpointer: omega.checkpointer }
    );

    const planReceipt = extractOmegaReceipt(planRun, 'planner_agent', 'planner', {
      providerMode: omega.providerMode,
      modelId: omega.modelId,
      workflowId: plannerWorkflow.id,
    });

    assert.equal(planReceipt.engine, 'omega-core');
    assert.equal(planReceipt.agentId, 'planner');
    assert.equal(planReceipt.status, 'succeeded');
    assert.ok(typeof planReceipt.workflowRunId === 'string' && planReceipt.workflowRunId.length > 0);
    assert.ok(typeof planReceipt.traceId === 'string' && planReceipt.traceId.length > 0);
    assert.ok(typeof planReceipt.runtimeRunId === 'string' && planReceipt.runtimeRunId.length > 0);

    const caseWorkflow = buildCaseWorkflow(omega.agents, omega.tools);
    const scenario = catalog[0];
    const caseRun = await omega.app.runWorkflow(
      caseWorkflow,
      { scenario, includePatch: true },
      { threadId: 'test-case', checkpointer: omega.checkpointer }
    );

    const invReceipt = extractOmegaReceipt(caseRun, 'investigator_agent', 'investigator', {
      providerMode: omega.providerMode,
      modelId: omega.modelId,
      workflowId: caseWorkflow.id,
    });
    const verReceipt = extractOmegaReceipt(caseRun, 'verifier_agent', 'verifier', {
      providerMode: omega.providerMode,
      modelId: omega.modelId,
      workflowId: caseWorkflow.id,
    });

    assert.equal(invReceipt.agentId, 'investigator');
    assert.equal(verReceipt.agentId, 'verifier');
    assert.notEqual(invReceipt.runtimeRunId, verReceipt.runtimeRunId);

    const fileContent = readFileSync(checkpointFile, 'utf8');
    assert.ok(fileContent.length > 0);
    ledger.close();
  } finally {
    try {
      rmSync(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    } catch {}
  }
});

test('2. Omega failure (custom ModelProvider whose generate throws) fails workflow and records agent.failed with zero successful handoffs', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'night-ship-fail-'));
  try {
    const dbPath = join(tmp, 'shift.db');
    const ledger = new ShiftLedger(dbPath);
    const shiftId = 'fail-shift';

    const failingProvider = {
      id: 'failing',
      async generate() {
        throw new Error('LLM connection refused');
      },
    };

    let errorCaught = null;
    let omegaCheckpointPath = join(tmp, 'omega-fail.json');
    try {
      await executeCrewShift(ledger, {
        shiftId,
        provider: failingProvider,
        omegaCheckpointPath,
      });
    } catch (err) {
      errorCaught = err;
    }

    assert.ok(errorCaught);
    const events = ledger.listEvents(shiftId);
    assert.ok(events.some((e) => e.kind === 'agent.failed'));
    assert.ok(!events.some((e) => e.kind === 'agent.handoff'));

    const omega = createNightShipOmega({ provider: failingProvider, checkpointFile: omegaCheckpointPath });
    const plannerWorkflow = buildPlannerWorkflow(omega.agents, omega.tools);
    const planRun = await omega.app.runWorkflow(
      plannerWorkflow,
      { seed: 23, catalog: defaultCatalog(23) },
      { threadId: 'fail-thread' }
    );
    assert.throws(() => {
      extractOmegaReceipt(planRun, 'planner_agent', 'planner', {
        providerMode: omega.providerMode,
        modelId: omega.modelId,
        workflowId: plannerWorkflow.id,
      });
    }, OmegaExecutionError);

    ledger.close();
  } finally {
    try {
      rmSync(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    } catch {}
  }
});

test('3. Failed or malformed handoff throws OmegaHandoffError', () => {
  assert.throws(() => validatePlannerHandoff({ orderedCaseIds: 'not-an-array', reason: '', unknowns: [] }), OmegaHandoffError);
  assert.throws(() => validateInvestigatorHandoff({ causeKey: '', action: 'invalid', paths: [], confidenceReason: '', evidenceCaseIds: [] }), OmegaHandoffError);
  assert.throws(() => validateVerifierHandoff({ caseId: '', decision: 'unknown', missingEvidence: [], summary: '' }), OmegaHandoffError);

  const validPlanner = validatePlannerHandoff({ orderedCaseIds: ['c1'], reason: 'ok', unknowns: [] });
  assert.deepEqual(validPlanner.orderedCaseIds, ['c1']);
});

test('4. Interrupted workflow resumes without repeating completed work', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'night-ship-resume-'));
  process.env.OMEGA_HOME = join(tmp, 'omega-home');
  try {
    const dbPath = join(tmp, 'shift.db');
    const ledger = new ShiftLedger(dbPath);
    const shiftId = 'shift-resume-test';

    ledger.initShift({
      id: shiftId,
      mode: 'drill',
      status: 'running',
      startedAt: new Date().toISOString(),
      endedAt: null,
      observedAt: new Date().toISOString(),
      elapsedSeconds: 0,
      operatorInterventions: 0,
      baseSha: 'a'.repeat(40),
      candidateSha: 'a'.repeat(40),
      patchSha: null,
      repoSlug: 'test/repo',
      rulesVersion: '1',
      previewRequired: false,
    });
    const evaluated = { ...evaluateScenario(defaultCatalog(23)[0], true), id: 'b1-case-legacy-01', jobId: 'job-23-01-b1' };
    ledger.saveCase(shiftId, evaluated);
    ledger.saveCheckpoint(shiftId, 'job-23-01-b1', 'decided', 'done', { caseId: 'b1-case-legacy-01' });

    assert.equal(ledger.listCompletedCaseIds(shiftId).size, 1);

    const res2 = await executeCrewShift(ledger, {
      shiftId,
      batchIndex: 1,
      seed: 23,
      omegaCheckpointPath: join(tmp, 'omega.json'),
    });

    assert.equal(res2.completed, 3);
    assert.equal(res2.skipped, 1);
    const cases2 = ledger.listCases(shiftId);
    assert.equal(cases2.length, 4);
    const uniqueIds = new Set(cases2.map((c) => c.id));
    assert.equal(uniqueIds.size, 4);
    assert.equal(res2.omegaWorkflowRunIds.length, 4);

    ledger.close();
  } finally {
    try {
      rmSync(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    } catch {}
  }
});

test('5. Three consecutive batches perform distinct work with 12 unique cases total', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'night-ship-batches-'));
  process.env.OMEGA_HOME = tmp;
  try {
    const dbPath = join(tmp, 'shift.db');
    const ledger = new ShiftLedger(dbPath);
    const shiftId = 'shift-batches';

    const runIds = new Set();
    const orderIds = new Set();
    const opIds = new Set();

    for (let b = 1; b <= 3; b += 1) {
      const res = await executeCrewShift(ledger, {
        shiftId,
        batchIndex: b,
        seed: 100 + b,
        omegaCheckpointPath: join(tmp, `omega-b${b}.json`),
      });
      assert.equal(res.completed, 4);
      for (const id of res.omegaWorkflowRunIds) {
        runIds.add(id);
      }
    }

    const cases = ledger.listCases(shiftId);
    assert.equal(cases.length, 12);
    for (const c of cases) {
      if (c.intent?.orderId) orderIds.add(c.intent.orderId);
      if (c.intent?.opId) opIds.add(c.intent.opId);
    }
    assert.equal(runIds.size, 15); // 3 planners + 12 cases

    const resRepeat3 = await executeCrewShift(ledger, {
      shiftId,
      batchIndex: 3,
      seed: 103,
      omegaCheckpointPath: join(tmp, 'omega-b3.json'),
    });
    assert.equal(resRepeat3.completed, 0);
    assert.equal(resRepeat3.skipped, 4);
    assert.equal(ledger.listCases(shiftId).length, 12);

    ledger.close();
  } finally {
    try {
      rmSync(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    } catch {}
  }
});

test('6. Missing credentials for groq and gemini throw OmegaConfigurationError', () => {
  assert.throws(() => {
    createNightShipOmega({ providerMode: 'groq', env: {} });
  }, OmegaConfigurationError);

  assert.throws(() => {
    createNightShipOmega({ providerMode: 'gemini', env: {} });
  }, OmegaConfigurationError);
});
