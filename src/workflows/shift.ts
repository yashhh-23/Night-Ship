/**
 * Unattended Night-Ship shift runner (Y6):
 *   npm run shift -- --minutes 390 --interval-seconds 600 --shift night-01
 *
 * Runs real periodic replay batches with fresh seeds, Planner -> Investigator -> Verifier
 * handoffs, live SonarQube Cloud gate observations, durable SQLite checkpoints, and
 * atomic report export after every batch.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { executeCrewShift } from '../agents/crew.ts';
import { fetchLiveChecks } from '../integrations/checks.ts';
import { exportShiftReport } from './export.ts';
import { ShiftLedger } from './ledger.ts';

function getArg(flag: string, fallback?: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx >= 0 && idx + 1 < process.argv.length) return process.argv[idx + 1];
  return fallback;
}

function getHeadSha(): string {
  try {
    const head = readFileSync(resolve('.git', 'HEAD'), 'utf8').trim();
    if (/^[0-9a-f]{40}$/i.test(head)) return head;
    if (head.startsWith('ref: ')) {
      const refPath = resolve('.git', head.slice(5).trim());
      if (existsSync(refPath)) {
        const refSha = readFileSync(refPath, 'utf8').trim();
        if (/^[0-9a-f]{40}$/i.test(refSha)) return refSha;
      }
    }
    return '0'.repeat(40);
  } catch {
    return '0'.repeat(40);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function main(): Promise<void> {
  const minutes = Number(getArg('--minutes', '390'));
  const intervalSeconds = Number(getArg('--interval-seconds', '600'));
  const shiftId = getArg('--shift', `night-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${Date.now()}`)!;
  const maxSeconds = Math.max(0, Math.floor(minutes * 60));
  const sha = getHeadSha();

  const dbPath = resolve('.night-ship', 'state', `${shiftId}.sqlite`);
  const outDir = resolve('runs', shiftId);
  const ledger = new ShiftLedger(dbPath);

  if (!ledger.acquireLease(shiftId)) {
    console.error(`[Night-Ship Shift] Lease already held for ${shiftId}`);
    ledger.close();
    process.exit(1);
  }

  const startMs = Date.now();
  const startedAt = new Date(startMs).toISOString();
  ledger.initShift({
    id: shiftId,
    mode: 'live',
    status: 'running',
    startedAt,
    endedAt: null,
    observedAt: startedAt,
    elapsedSeconds: 0,
    operatorInterventions: 0,
    baseSha: sha,
    candidateSha: sha,
    patchSha: null,
    repoSlug: 'yashhh-23/Night-Ship',
    rulesVersion: 'delivery-v1',
    previewRequired: false,
  });
  ledger.appendEvent(shiftId, 'shift', 'worker', 'shift.started', `mode=live targetMinutes=${minutes} intervalSeconds=${intervalSeconds} pid=${process.pid}`);

  console.log(`[Night-Ship Shift] Started shift=${shiftId} target=${minutes}m interval=${intervalSeconds}s pid=${process.pid}`);
  console.log(`[Night-Ship Shift] Live output: runs/${shiftId}/report.json`);

  let batch = 0;
  try {
    while (true) {
      batch += 1;
      const seed = 100 + batch;
      const elapsedBefore = Math.floor((Date.now() - startMs) / 1000);

      ledger.appendEvent(shiftId, `batch-${batch}`, 'planner', 'agent.handoff', `Starting batch ${batch} with seed=${seed}`);
      const res = await executeCrewShift(ledger, { shiftId, seed, includePatch: true });
      const checks = await fetchLiveChecks({
        repoSlug: 'yashhh-23/Night-Ship',
        sonarProjectKey: 'yashhh-23_Night-Ship',
        expectedSha: sha,
      });
      ledger.appendEvent(
        shiftId,
        `batch-${batch}`,
        'verifier',
        'gate.observed',
        `sonar_main=${checks.main.state} sha=${checks.main.sha ?? 'null'}`,
      );

      const elapsedAfter = Math.floor((Date.now() - startMs) / 1000);
      const isDone = elapsedAfter >= maxSeconds;
      ledger.updateShiftProgress(shiftId, isDone ? 'complete' : 'running', elapsedAfter, isDone ? new Date().toISOString() : null);

      exportShiftReport(ledger, shiftId, {
        outDir,
        checks,
        links: {
          pr: null,
          log: `https://github.com/yashhh-23/Night-Ship/blob/main/runs/${shiftId}/events.jsonl`,
          sonarProject: 'https://sonarcloud.io/project/overview?id=yashhh-23_Night-Ship',
        },
      });

      console.log(
        `[Night-Ship Shift] batch=${batch} elapsed=${elapsedAfter}s/${maxSeconds}s completed=${res.completed} regressions=${res.regressions} sonar=${checks.main.state}`,
      );

      if (isDone) break;
      const remainingMs = Math.max(0, maxSeconds * 1000 - (Date.now() - startMs));
      const sleepMs = Math.min(intervalSeconds * 1000, remainingMs);
      if (sleepMs <= 0) break;
      await sleep(sleepMs);
      void elapsedBefore;
    }

    ledger.appendEvent(shiftId, 'shift', 'worker', 'shift.ended', `Completed ${batch} batches`);
    console.log(`[Night-Ship Shift] Complete! Audit with: npm run audit -- --shift ${shiftId}`);
  } finally {
    ledger.releaseLease(shiftId);
    ledger.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
