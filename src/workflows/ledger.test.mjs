import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ShiftLedger } from './ledger.ts';
import { exportShiftReport } from './export.ts';
import { executeCrewShift } from '../agents/crew.ts';
import { parseReport } from '../../contracts/report.ts';

test('Y3 durable ledger resumes without repeating completed cases', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'night-ship-ledger-'));
  const dbPath = join(dir, 'shift.sqlite');
  const outDir = join(dir, 'out');
  const shiftId = 'test-resume-01';
  const sha = 'a'.repeat(40);

  try {
    const ledger = new ShiftLedger(dbPath);
    assert.equal(ledger.acquireLease(shiftId), true);
    ledger.initShift({
      id: shiftId,
      mode: 'drill',
      status: 'running',
      startedAt: '2026-12-22T14:30:00Z',
      endedAt: null,
      observedAt: '2026-12-22T14:30:00Z',
      elapsedSeconds: 10,
      operatorInterventions: 0,
      baseSha: sha,
      candidateSha: sha,
      patchSha: null,
      repoSlug: 'yashhh-23/Night-Ship',
      rulesVersion: 'delivery-v1',
      previewRequired: false,
    });

    const first = await executeCrewShift(ledger, { shiftId, seed: 23, includePatch: true });
    assert.equal(first.completed, 4);
    assert.equal(first.skipped, 0);
    assert.equal(first.regressions >= 1, true);

    // Simulate process restart against same SQLite state
    const second = await executeCrewShift(ledger, { shiftId, seed: 23, includePatch: true });
    assert.equal(second.completed, 0);
    assert.equal(second.skipped, 4);

    // Action reconciliation returns existing completed record
    const action = ledger.planAction(shiftId, `${shiftId}:v1-quantity-default-mismatch`, 'job-23-01', 'repair');
    assert.equal(action.state, 'completed');

    // Atomic export passes shared report contract validator
    ledger.updateShiftProgress(shiftId, 'complete', 42, '2026-12-22T14:30:42Z');
    exportShiftReport(ledger, shiftId, { outDir });
    const exported = JSON.parse(readFileSync(join(outDir, 'report.json'), 'utf8'));
    const parsed = parseReport(exported);
    assert.equal(parsed.ok, true);
    assert.equal(exported.shift.qualifying, false);
    assert.equal(exported.cases.length, 4);

    ledger.releaseLease(shiftId);
    ledger.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
