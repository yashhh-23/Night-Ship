import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { execFileSync } from 'child_process';
import { validateRepairPaths } from './tirion.ts';
import { createDraftRepairPr } from './github.ts';
import { runBoundedRepairPipeline } from './repair-pipeline.ts';
import { ShiftLedger } from '../workflows/ledger.ts';

test('1. Deferred conflict emits zero edits/branches/PRs', async () => {
  const tmpLedgerDir = fs.mkdtempSync(path.join(os.tmpdir(), 'night-ship-ledger-'));
  const ledger = new ShiftLedger(path.join(tmpLedgerDir, 'ledger.sqlite'));

  const res = await runBoundedRepairPipeline({
    ledger,
    shiftId: 's1',
    jobId: 'j1',
    baseSha: 'HEAD',
    investigation: { action: 'investigate', causeKey: 'c1', paths: ['sample/server/store.ts'] },
    repoSlug: 'test/repo',
    sonarProjectKey: 'proj',
  });

  assert.equal(res.status, 'deferred');
  const events = ledger.listEvents('s1');
  assert.equal(events.some(e => e.kind === 'repair.deferred'), true);
});

test('2. Deduplication skips already-completed causeKey:baseSha', async () => {
  const tmpLedgerDir = fs.mkdtempSync(path.join(os.tmpdir(), 'night-ship-ledger-'));
  const ledger = new ShiftLedger(path.join(tmpLedgerDir, 'ledger.sqlite'));
  ledger.planAction('s1', 'c1:HEAD', 'j1', 'repair');
  ledger.completeAction('s1', 'c1:HEAD', '42', 'abc1234');

  const res = await runBoundedRepairPipeline({
    ledger,
    shiftId: 's1',
    jobId: 'j1',
    baseSha: 'HEAD',
    investigation: { action: 'repair', causeKey: 'c1', paths: ['sample/server/store.ts'] },
    repoSlug: 'test/repo',
    sonarProjectKey: 'proj',
  });

  assert.equal(res.status, 'skipped_duplicate');
  assert.equal(res.externalId, '42');
});

test('3. Disallowed modified file (contracts/report.ts) is blocked and rejected', async () => {
  const validation = validateRepairPaths(['contracts/report.ts', 'sample/server/store.ts']);
  assert.equal(validation.allowed, false);
  assert.deepEqual(validation.disallowed, ['contracts/report.ts']);

  const tmpLedgerDir = fs.mkdtempSync(path.join(os.tmpdir(), 'night-ship-ledger-'));
  const ledger = new ShiftLedger(path.join(tmpLedgerDir, 'ledger.sqlite'));

  const res = await runBoundedRepairPipeline({
    ledger,
    shiftId: 's1',
    jobId: 'j1',
    baseSha: 'HEAD',
    investigation: { action: 'repair', causeKey: 'c1', paths: ['contracts/report.ts'] },
    repoSlug: 'test/repo',
    sonarProjectKey: 'proj',
  });

  assert.equal(res.status, 'blocked');
});

test('4. Full isolated worktree flow with mock Tirion patching sample/server/store.ts', async () => {
  const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'night-ship-test-repo-'));
  execFileSync('git', ['init'], { cwd: tmpRepo, shell: false });
  execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: tmpRepo, shell: false });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: tmpRepo, shell: false });

  fs.mkdirSync(path.join(tmpRepo, 'sample', 'server'), { recursive: true });
  fs.mkdirSync(path.join(tmpRepo, 'sample', 'domain'), { recursive: true });

  // Copy real store.ts from current repo
  const realStoreContent = fs.readFileSync(path.join(process.cwd(), 'sample', 'server', 'store.ts'), 'utf8');
  fs.writeFileSync(path.join(tmpRepo, 'sample', 'server', 'store.ts'), realStoreContent, 'utf8');

  fs.writeFileSync(path.join(tmpRepo, 'sample', 'domain', 'delivery.test.mjs'), `
    import test from 'node:test';
    import assert from 'node:assert';
    test('delivery test', () => { assert.ok(true); });
  `, 'utf8');
  fs.writeFileSync(path.join(tmpRepo, 'sample', 'server', 'store.test.mjs'), `
    import test from 'node:test';
    import assert from 'node:assert';
    test('store test', () => { assert.ok(true); });
  `, 'utf8');

  execFileSync('git', ['add', '.'], { cwd: tmpRepo, shell: false });
  execFileSync('git', ['commit', '-m', 'initial commit'], { cwd: tmpRepo, shell: false });
  const baseSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: tmpRepo, shell: false, encoding: 'utf8' }).trim();

  const tmpLedgerDir = fs.mkdtempSync(path.join(os.tmpdir(), 'night-ship-ledger-'));
  const ledger = new ShiftLedger(path.join(tmpLedgerDir, 'ledger.sqlite'));

  const mockTirionRunner = (req) => {
    const storePath = path.join(req.worktreeDir, 'sample', 'server', 'store.ts');
    // Replace candidate mode default quantity 1 with parsed/quantity handling so probe passes
    const patchedContent = realStoreContent.replace(
      "return { ok: true, units: 1, version: 'v2' };",
      "if (hasQty) return { ok: true, units: body.quantity, version: 'v1' };\n    return { ok: true, units: 1, version: 'v2' };"
    );
    fs.writeFileSync(storePath, patchedContent, 'utf8');
    return {
      invoked: true,
      ok: true,
      exitCode: 0,
      sessionId: 'sess-123',
      responseId: 'resp-456',
      servedModel: 'gemini-test',
      outcomeStatus: 'success',
      stdout: '',
      stderr: '',
    };
  };

  const checksFetcher = async ({ expectedSha }) => ({
    ci: { state: 'pass', sha: expectedSha },
    sonar: { state: 'pass', sha: expectedSha },
  });

  const prPublisher = async () => ({ ok: true, pr: { number: 101, url: 'https://github.com/test/repo/pull/101', headSha: 'abc' } });

  const res = await runBoundedRepairPipeline({
    ledger,
    shiftId: 's1',
    jobId: 'j1',
    baseSha,
    investigation: { action: 'repair', causeKey: 'v1-quantity-default-mismatch', paths: ['sample/server/store.ts'] },
    repoSlug: 'test/repo',
    sonarProjectKey: 'proj',
    publishPr: true,
    gitPush: false,
    tirionRunner: mockTirionRunner,
    checksFetcher,
    prPublisher,
    repoCwd: tmpRepo,
  });

  assert.equal(res.beforeState.units, 1);
  assert.equal(res.afterState.units, 12);
  assert.equal(res.afterState.effects, 1);
  assert.equal(res.afterState.sentinelUnits, 999);
  assert.equal(res.regressionTestsPassed, true);
  assert.equal(res.verdict, 'ready_for_human_review');

  try {
    fs.rmSync(tmpRepo, { recursive: true, force: true });
    fs.rmSync(tmpLedgerDir, { recursive: true, force: true });
  } catch {}
});

test('5. Missing GITHUB_TOKEN returns { ok: false, reason } honestly from createDraftRepairPr', async () => {
  const res = await createDraftRepairPr({
    repoSlug: 'test/repo',
    baseBranch: 'main',
    headBranch: 'feat',
    title: 'title',
    body: 'body',
    token: '',
  });

  assert.equal(res.ok, false);
  assert.match(res.reason, /GITHUB_TOKEN/);
});
