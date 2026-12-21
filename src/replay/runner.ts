/**
 * Unified Night-Ship CLI runner:
 *   replay   — run one isolated deterministic Y2 replay suite
 *   drill    — run a pausable crash-recovery drill (prints PID & checkpoints)
 *   resume   — resume an interrupted shift from SQLite checkpoints without repeating work
 *   report   — export sanitized runs/<shiftId>/{report.json,events.jsonl,summary.md}
 *   audit    — audit run continuity, qualification, sequence monotonicity, and secrets
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { executeCrewShift } from '../agents/crew.ts';
import { exportShiftReport } from '../workflows/export.ts';
import { ShiftLedger } from '../workflows/ledger.ts';

const SECRET_PATTERNS = [/ghp_[A-Za-z0-9]{20,}/, /github_pat_[A-Za-z0-9_]{20,}/, /AIza[0-9A-Za-z_-]{20,}/, /gsk_[A-Za-z0-9]{20,}/];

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

function dbPathFor(shiftId: string): string {
  return resolve('.night-ship', 'state', `${shiftId}.sqlite`);
}

function outDirFor(shiftId: string): string {
  return resolve('runs', shiftId);
}

async function main(): Promise<void> {
  const cmd = process.argv[2] ?? 'replay';
  const seed = Number(getArg('--seed', '23'));
  const sha = getHeadSha();

  if (cmd === 'replay' || cmd === 'drill') {
    const isDrill = cmd === 'drill';
    const shiftId = getArg('--shift', isDrill ? `drill-${Date.now()}` : `replay-${seed}-${Date.now()}`)!;
    const delayMs = isDrill ? Number(getArg('--delay-ms', '4000')) : 0;

    const ledger = new ShiftLedger(dbPathFor(shiftId));
    if (!ledger.acquireLease(shiftId)) {
      console.error(`Another active worker holds lease for shift ${shiftId}`);
      process.exit(1);
    }

    const startedAtMs = Date.now();
    const startedAt = new Date(startedAtMs).toISOString();
    ledger.initShift({
      id: shiftId,
      mode: isDrill ? 'drill' : 'fixture',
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
    ledger.appendEvent(shiftId, 'shift', 'worker', 'shift.started', `mode=${isDrill ? 'drill' : 'fixture'} pid=${process.pid} seed=${seed}`);

    console.log(`[Night-Ship] shift=${shiftId} mode=${isDrill ? 'drill' : 'fixture'} pid=${process.pid}`);
    if (isDrill) {
      console.log(`[Night-Ship] To test pull-the-plug recovery, kill PID ${process.pid} mid-run, then execute:`);
      console.log(`             npm run resume -- --shift ${shiftId}`);
    }

    try {
      const res = await executeCrewShift(ledger, {
        shiftId,
        seed,
        includePatch: true,
        delayMsPerCase: delayMs,
        onCaseComplete: (c, idx, total) => {
          console.log(`  [${idx}/${total}] ${c.id} (${c.scan}) -> ${c.finding} / ${c.decision}`);
        },
      });
      const elapsed = Math.floor((Date.now() - startedAtMs) / 1000);
      ledger.updateShiftProgress(shiftId, 'complete', elapsed, new Date().toISOString());
      ledger.appendEvent(shiftId, 'shift', 'worker', 'shift.ended', `completed=${res.completed} skipped=${res.skipped} regressions=${res.regressions}`);
      const report = exportShiftReport(ledger, shiftId, { outDir: outDirFor(shiftId) });
      console.log(`[Night-Ship] Exported ${join('runs', shiftId, 'report.json')} (${report.cases.length} cases, ${res.regressions} regressions)`);
      process.exitCode = res.regressions > 0 ? 2 : 0;
    } finally {
      ledger.releaseLease(shiftId);
      ledger.close();
    }
    return;
  }

  if (cmd === 'resume') {
    const shiftId = getArg('--shift');
    if (!shiftId) {
      console.error('Usage: npm run resume -- --shift <id>');
      process.exit(1);
    }
    const dbFile = dbPathFor(shiftId);
    if (!existsSync(dbFile)) {
      console.error(`No saved state found for shift ${shiftId}: ${dbFile}`);
      process.exit(1);
    }
    const ledger = new ShiftLedger(dbFile);
    if (!ledger.acquireLease(shiftId)) {
      console.error(`Another active worker holds lease for shift ${shiftId}`);
      ledger.close();
      process.exit(1);
    }
    try {
      const shift = ledger.getShift(shiftId);
      if (!shift) throw new Error(`Missing shift header for ${shiftId}`);
      const before = ledger.listCompletedCaseIds(shiftId).size;
      ledger.appendEvent(shiftId, 'shift', 'worker', 'worker.resumed', `pid=${process.pid} priorCompleted=${before}`);
      console.log(`[Night-Ship] Resuming shift=${shiftId} (prior completed cases: ${before})`);

      const res = await executeCrewShift(ledger, {
        shiftId,
        seed,
        includePatch: true,
        onCaseComplete: (c, idx, total) => {
          console.log(`  [resumed ${idx}/${total}] ${c.id} (${c.scan}) -> ${c.finding} / ${c.decision}`);
        },
      });
      const elapsed = Math.max(shift.elapsedSeconds, Math.floor((Date.now() - Date.parse(shift.startedAt)) / 1000));
      ledger.updateShiftProgress(shiftId, 'complete', elapsed, new Date().toISOString());
      ledger.appendEvent(shiftId, 'shift', 'worker', 'shift.ended', `resumed completed=${res.completed} skipped=${res.skipped} regressions=${res.regressions}`);
      exportShiftReport(ledger, shiftId, { outDir: outDirFor(shiftId) });
      console.log(`[Night-Ship] Resume complete: completed=${res.completed}, skipped=${res.skipped}, regressions=${res.regressions}`);
    } finally {
      ledger.releaseLease(shiftId);
      ledger.close();
    }
    return;
  }

  if (cmd === 'report') {
    const shiftId = getArg('--shift');
    if (!shiftId) {
      console.error('Usage: npm run report -- --shift <id>');
      process.exit(1);
    }
    const ledger = new ShiftLedger(dbPathFor(shiftId));
    try {
      const report = exportShiftReport(ledger, shiftId, { outDir: outDirFor(shiftId) });
      console.log(`[Night-Ship] Exported runs/${shiftId}/report.json (${report.cases.length} cases)`);
    } finally {
      ledger.close();
    }
    return;
  }

  if (cmd === 'audit') {
    const shiftId = getArg('--shift');
    if (!shiftId) {
      console.error('Usage: npm run audit -- --shift <id>');
      process.exit(1);
    }
    const dir = outDirFor(shiftId);
    const reportPath = join(dir, 'report.json');
    const logPath = join(dir, 'events.jsonl');
    const reportRaw = readFileSync(reportPath, 'utf8');
    const logRaw = readFileSync(logPath, 'utf8');

    const issues: string[] = [];
    for (const pat of SECRET_PATTERNS) {
      if (pat.test(reportRaw) || pat.test(logRaw)) {
        issues.push(`Potential secret pattern detected: ${pat}`);
      }
    }
    const report = JSON.parse(reportRaw) as { mode: string; shift: { elapsedSeconds: number; operatorInterventions: number; qualifying: boolean }; events: Array<{ seq: number }> };
    let prevSeq = 0;
    for (const ev of report.events) {
      if (ev.seq <= prevSeq) issues.push(`Non-monotonic event seq: ${ev.seq} after ${prevSeq}`);
      prevSeq = ev.seq;
    }
    if (report.mode === 'live' && report.shift.qualifying && report.shift.elapsedSeconds < 21_600) {
      issues.push('Qualifying live shift must have elapsedSeconds >= 21600');
    }
    if (report.mode !== 'live' && report.shift.qualifying) {
      issues.push('Non-live shift cannot be marked qualifying');
    }

    if (issues.length > 0) {
      console.error('[Night-Ship Audit] FAILED:');
      for (const issue of issues) console.error(`  - ${issue}`);
      process.exit(1);
    }
    console.log(`[Night-Ship Audit] PASS (mode=${report.mode}, elapsed=${report.shift.elapsedSeconds}s, qualifying=${report.shift.qualifying})`);
    return;
  }

  console.error(`Unknown command: ${cmd}`);
  process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
