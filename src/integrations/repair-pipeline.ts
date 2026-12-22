import { execFileSync } from 'child_process';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { pathToFileURL } from 'url';
import { validateRepairPaths, runTirionHeadless } from './tirion.ts';
import { createDraftRepairPr, findOpenRepairPr } from './github.ts';
import { fetchLiveChecks } from './checks.ts';
import { ShiftLedger } from '../workflows/ledger.ts';

const FIXED_GIT_PATHS = [
  'C:\\Program Files\\Git\\cmd\\git.exe',
  'C:\\Program Files (x86)\\Git\\cmd\\git.exe',
  '/usr/bin/git',
  '/usr/local/bin/git',
  '/opt/homebrew/bin/git',
];

function resolveGitBin(): string {
  const configured = process.env.GIT_BIN?.trim();
  if (configured && path.isAbsolute(configured) && fs.existsSync(configured)) {
    return configured;
  }
  for (const candidate of FIXED_GIT_PATHS) {
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error('Git executable not found at a fixed absolute path; set GIT_BIN.');
}

export async function runBoundedRepairPipeline(opts: {
  ledger: any;
  shiftId: string;
  jobId: string;
  baseSha: string;
  investigation: {
    action: string;
    causeKey: string;
    paths: string[];
    [key: string]: any;
  };
  repoSlug?: string;
  sonarProjectKey?: string;
  publishPr?: boolean;
  gitPush?: boolean;
  tirionRunner?: typeof runTirionHeadless;
  checksFetcher?: typeof fetchLiveChecks;
  prPublisher?: typeof createDraftRepairPr;
  repoCwd?: string;
}) {
  const {
    ledger,
    shiftId,
    jobId,
    baseSha,
    investigation,
    repoSlug,
    sonarProjectKey,
    publishPr = false,
    tirionRunner = runTirionHeadless,
    checksFetcher,
    prPublisher = createDraftRepairPr,
    repoCwd = process.cwd(),
  } = opts;

  if (investigation.action !== 'repair') {
    if (ledger && typeof ledger.appendEvent === 'function') {
      ledger.appendEvent(shiftId, jobId, 'repair', 'repair.deferred', JSON.stringify({ reason: `action is ${investigation.action}` }));
    }
    return { status: 'deferred', reason: `Action is not repair: ${investigation.action}` };
  }

  const pathValidation = validateRepairPaths(investigation.paths);
  if (!pathValidation.allowed) {
    if (ledger && typeof ledger.appendEvent === 'function') {
      ledger.appendEvent(shiftId, jobId, 'repair', 'repair.blocked', JSON.stringify({ disallowed: pathValidation.disallowed }));
    }
    return { status: 'blocked', disallowed: pathValidation.disallowed };
  }

  const actionKey = `${investigation.causeKey}:${baseSha}`;
  if (ledger && typeof ledger.planAction === 'function') {
    const planned = ledger.planAction(shiftId, actionKey, jobId, 'repair');
    if (planned && planned.state === 'completed') {
      return {
        status: 'skipped_duplicate',
        actionKey,
        externalId: planned.externalId,
        headSha: planned.headSha,
      };
    }
  }

  const branchName = `night-ship/repair-${investigation.causeKey}-${baseSha.slice(0, 7)}`;
  const gitBin = resolveGitBin();
  const worktreeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'night-ship-worktree-'));
  let worktreeCreated = false;

  try {
    execFileSync(gitBin, ['worktree', 'add', '-B', branchName, worktreeDir, baseSha], {
      cwd: repoCwd,
      shell: false,
      encoding: 'utf8',
    });
    worktreeCreated = true;

    if (ledger && typeof ledger.appendEvent === 'function') {
      ledger.appendEvent(shiftId, jobId, 'repair', 'repair.branch_created', JSON.stringify({ branchName, worktreeDir }));
    }

    const prompt = 'Fix legacy V1 quantity compatibility in sample/server/store.ts so that requests with quantity convert correctly to units and pass domain tests.';
    const tirionRes = tirionRunner({
      worktreeDir,
      prompt,
      permissionMode: 'auto-approve-ask',
    });

    if (!tirionRes.ok) {
      if (ledger && typeof ledger.appendEvent === 'function') {
        ledger.appendEvent(shiftId, jobId, 'repair', 'repair.blocked', JSON.stringify({ reason: 'Tirion invocation failed', stderr: tirionRes.stderr }));
      }
      return { status: 'blocked', reason: 'Tirion invocation failed' };
    }

    const diffFilesOutput = execFileSync(gitBin, ['diff', '--name-only'], { cwd: worktreeDir, shell: false, encoding: 'utf8' });
    const untrackedOutput = execFileSync(gitBin, ['ls-files', '--others', '--exclude-standard'], { cwd: worktreeDir, shell: false, encoding: 'utf8' });
    const changedFiles = Array.from(new Set([
      ...diffFilesOutput.split(/\r?\n/).map(s => s.trim()).filter(Boolean),
      ...untrackedOutput.split(/\r?\n/).map(s => s.trim()).filter(Boolean),
    ]));

    if (changedFiles.length === 0) {
      if (ledger && typeof ledger.appendEvent === 'function') {
        ledger.appendEvent(shiftId, jobId, 'repair', 'repair.no_diff', '{}');
      }
      return { status: 'no_diff' };
    }

    const fileVal = validateRepairPaths(changedFiles);
    if (!fileVal.allowed) {
      if (ledger && typeof ledger.appendEvent === 'function') {
        ledger.appendEvent(shiftId, jobId, 'repair', 'repair.blocked', JSON.stringify({ disallowed: fileVal.disallowed }));
      }
      return { status: 'blocked', disallowed: fileVal.disallowed };
    }

    if (ledger && typeof ledger.appendEvent === 'function') {
      ledger.appendEvent(
        shiftId,
        jobId,
        'repair',
        'repair.tirion_applied',
        JSON.stringify({
          sessionId: tirionRes.sessionId,
          responseId: tirionRes.responseId,
          servedModel: tirionRes.servedModel,
          changedFiles,
        }),
      );
    }

    const runProbe = (targetDir: string) => {
      const storePath = path.join(targetDir, 'sample', 'server', 'store.ts');
      const script = `
        import { mkdtempSync, rmSync } from 'node:fs';
        import { tmpdir } from 'node:os';
        import { join } from 'node:path';
        import { pathToFileURL } from 'node:url';
        const storeUrl = pathToFileURL(process.argv[1]).href;
        const { initDeliveryDb, seedOrder, applyDelivery, readOrderFresh } = await import(storeUrl);
        const dir = mkdtempSync(join(tmpdir(), 'night-ship-probe-'));
        const dbPath = join(dir, 'probe.sqlite');
        try {
          const db = initDeliveryDb(dbPath);
          seedOrder(db, 'ORD-REPAIR-01', 0);
          seedOrder(db, 'ORD-SENTINEL', 999);
          const res = applyDelivery(db, { orderId: 'ORD-REPAIR-01', opId: 'OP-REPAIR-01', quantity: 12 }, 'candidate');
          db.close();
          const order = readOrderFresh(dbPath, 'ORD-REPAIR-01');
          const sentinel = readOrderFresh(dbPath, 'ORD-SENTINEL');
          console.log(JSON.stringify({
            ok: true,
            http: res.http,
            units: order?.totalUnits ?? null,
            effects: order?.effectCount ?? null,
            sentinelUnits: sentinel?.totalUnits ?? null,
          }));
        } catch (err) {
          console.log(JSON.stringify({
            ok: false,
            http: null,
            units: null,
            effects: null,
            sentinelUnits: null,
            error: String(err),
          }));
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      `;
      try {
        const out = execFileSync(process.execPath, ['--input-type=module', '-e', script, storePath], {
          shell: false,
          encoding: 'utf8',
        });
        const lines = out.trim().split(/\r?\n/);
        return JSON.parse(lines[lines.length - 1]);
      } catch (err: any) {
        return { ok: false, http: null, units: null, effects: null, sentinelUnits: null, error: String(err) };
      }
    };

    const beforeState = runProbe(repoCwd);
    const afterState = runProbe(worktreeDir);

    let regressionTestsPassed = false;
    let regressionTestExitCode: number | null = null;
    let regressionTestSummary = '';
    try {
      const resOut = execFileSync(process.execPath, ['--test', 'sample/domain/delivery.test.mjs', 'sample/server/store.test.mjs'], {
        cwd: worktreeDir,
        shell: false,
        encoding: 'utf8',
      });
      regressionTestsPassed = true;
      regressionTestExitCode = 0;
      regressionTestSummary = resOut;
    } catch (err: any) {
      regressionTestsPassed = false;
      regressionTestExitCode = err.status ?? 1;
      regressionTestSummary = err.stdout ?? err.message ?? '';
    }

    const verified = afterState.units === 12 && afterState.effects === 1 && afterState.sentinelUnits === 999 && regressionTestsPassed;

    if (!verified) {
      if (ledger && typeof ledger.appendEvent === 'function') {
        ledger.appendEvent(shiftId, jobId, 'repair', 'repair.verification_failed', JSON.stringify({ afterState, regressionTestsPassed }));
      }
      return {
        beforeState,
        afterState,
        changedFiles,
        regressionTestsPassed,
        regressionTestExitCode,
        regressionTestSummary,
        checks: null,
        verdict: 'verification_failed',
        missingEvidence: ['verification_failed'],
        patchSha: null,
        prNumber: null,
        prUrl: null,
      };
    }

    if (ledger && typeof ledger.appendEvent === 'function') {
      ledger.appendEvent(shiftId, jobId, 'repair', 'repair.verified', JSON.stringify({ afterState }));
    }

    let patchSha: string | undefined;
    let prNumber: number | undefined;
    let prUrl: string | undefined;

    if (publishPr) {
      try {
        execFileSync(gitBin, ['add', ...changedFiles], { cwd: worktreeDir, shell: false });
        execFileSync(gitBin, ['commit', '-m', `fix: repair legacy V1 quantity for ${investigation.causeKey}`], { cwd: worktreeDir, shell: false });
        if (opts.gitPush !== false) {
          execFileSync(gitBin, ['push', '-u', 'origin', branchName], { cwd: worktreeDir, shell: false });
        }
        patchSha = execFileSync(gitBin, ['rev-parse', 'HEAD'], { cwd: worktreeDir, shell: false, encoding: 'utf8' }).trim();

        const prRes = await prPublisher({
          repoSlug,
          baseBranch: 'main',
          headBranch: branchName,
          title: `Repair: ${investigation.causeKey}`,
          body: `Automated repair pipeline fix for ${investigation.causeKey}`,
        });

        if (prRes.ok) {
          prNumber = prRes.prNumber ?? prRes.pr?.number;
          prUrl = prRes.pr?.url ?? `https://github.com/${repoSlug}/pull/${prNumber}`;
          if (ledger && typeof ledger.appendEvent === 'function') {
            ledger.appendEvent(shiftId, jobId, 'repair', 'repair.pr_opened', JSON.stringify({ prNumber, prUrl, patchSha }));
          }
          if (ledger && typeof ledger.completeAction === 'function') {
            ledger.completeAction(shiftId, actionKey, String(prNumber), patchSha);
          }
        } else {
          if (ledger && typeof ledger.appendEvent === 'function') {
            ledger.appendEvent(shiftId, jobId, 'repair', 'repair.pr_blocked', JSON.stringify({ reason: prRes.reason }));
          }
        }
      } catch (err: any) {
        if (ledger && typeof ledger.appendEvent === 'function') {
          ledger.appendEvent(shiftId, jobId, 'repair', 'repair.pr_blocked', JSON.stringify({ reason: err.message }));
        }
      }
    }

    let verdict = 'hold';
    let missingEvidence = ['ci_or_sonar_missing'];
    let checks: any = null;

    if (patchSha && prNumber && checksFetcher) {
      try {
        checks = await checksFetcher({ repoSlug, sonarProjectKey, expectedSha: patchSha, prNumber });
        if (
          afterState.units === 12 &&
          afterState.effects === 1 &&
          regressionTestsPassed &&
          checks?.ci?.state === 'pass' &&
          checks?.sonar?.state === 'pass' &&
          checks?.ci?.sha === patchSha &&
          checks?.sonar?.sha === patchSha
        ) {
          verdict = 'ready_for_human_review';
          missingEvidence = [];
        } else {
          missingEvidence = ['checks_did_not_fully_pass'];
        }
      } catch (err: any) {
        missingEvidence = [err.message];
      }
    } else if (patchSha && prNumber) {
      missingEvidence = ['checksFetcher_not_provided'];
    }

    if (ledger && typeof ledger.appendEvent === 'function') {
      ledger.appendEvent(shiftId, jobId, 'repair', 'repair.verdict', JSON.stringify({ verdict, missingEvidence }));
    }

    return {
      beforeState,
      afterState,
      changedFiles,
      regressionTestsPassed,
      regressionTestExitCode,
      regressionTestSummary,
      checks,
      verdict,
      missingEvidence,
      patchSha: patchSha ?? null,
      prNumber: prNumber ?? null,
      prUrl: prUrl ?? null,
    };

  } finally {
    if (worktreeCreated) {
      try {
        execFileSync(gitBin, ['worktree', 'remove', '--force', worktreeDir], {
          cwd: repoCwd,
          shell: false,
        });
      } catch {}
    }
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  let shiftId = 'default-shift';
  let publishPr = false;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--shift' && args[i + 1]) {
      shiftId = args[i + 1];
      i++;
    } else if (args[i] === '--publish-pr') {
      publishPr = true;
    }
  }

  const dbPath = path.join(process.cwd(), '.night-ship', 'state', `${shiftId}.sqlite`);
  const ledger = new ShiftLedger(dbPath);
  try {
    const investigation = {
      action: 'repair',
      causeKey: 'v1-quantity-default-mismatch',
      paths: ['sample/server/store.ts'],
    };

    const res = await runBoundedRepairPipeline({
      ledger,
      shiftId,
      jobId: 'repair-cli-job',
      baseSha: execFileSync(resolveGitBin(), ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
      investigation,
      repoSlug: 'yashhh-23/Night-Ship',
      sonarProjectKey: 'yashhh-23_Night-Ship',
      checksFetcher: fetchLiveChecks,
      publishPr,
    });
    console.log(JSON.stringify(res, null, 2));
  } catch (err) {
    console.error(err);
    process.exit(1);
  } finally {
    ledger.close();
  }
}
