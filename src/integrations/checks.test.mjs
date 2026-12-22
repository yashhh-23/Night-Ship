import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateGateState,
  summarizeGitHubCheckRuns,
  summarizeSonarPullRequest,
  fetchLiveChecks,
} from './checks.ts';
import { classifyComparison } from '../replay/verifier.ts';
import { isAllowedRepairPath } from './tirion.ts';

test('Y4 stale SHA green check cannot pass newer commit', () => {
  const oldSha = 'a'.repeat(40);
  const newSha = 'b'.repeat(40);
  assert.equal(evaluateGateState('pass', oldSha, newSha), 'stale');
  assert.equal(evaluateGateState('pass', newSha, newSha), 'pass');
  assert.equal(evaluateGateState('fail', oldSha, newSha), 'stale');
  assert.equal(evaluateGateState('pending', null, newSha), 'pending');
});

test('Y4 Tirion repair path allowlist blocks tests, contracts, workflows, and secrets', () => {
  assert.equal(isAllowedRepairPath('sample/domain/delivery.ts'), true);
  assert.equal(isAllowedRepairPath('sample/server/store.ts'), true);
  assert.equal(isAllowedRepairPath('sample/domain/delivery.test.mjs'), false);
  assert.equal(isAllowedRepairPath('contracts/report.ts'), false);
  assert.equal(isAllowedRepairPath('.env'), false);
  assert.equal(isAllowedRepairPath('../outside.ts'), false);
  assert.equal(isAllowedRepairPath('.github/workflows/ci.yml'), false);
});

test('summarizeGitHubCheckRuns handles pass, fail, pending, stale, unknown', () => {
  const sha = '1'.repeat(40);
  const otherSha = '2'.repeat(40);

  // empty -> unknown
  assert.deepEqual(summarizeGitHubCheckRuns([], sha, 'url'), { state: 'unknown', sha: null, url: 'url' });

  // mismatched sha -> stale
  assert.deepEqual(summarizeGitHubCheckRuns([{ head_sha: otherSha, status: 'completed', conclusion: 'success' }], sha, 'url'), {
    state: 'stale',
    sha: otherSha,
    url: 'url',
  });

  // in_progress -> pending
  assert.deepEqual(summarizeGitHubCheckRuns([{ head_sha: sha, status: 'in_progress', conclusion: null }], sha, 'url'), {
    state: 'pending',
    sha,
    url: 'url',
  });

  // failure conclusion -> fail
  assert.deepEqual(summarizeGitHubCheckRuns([{ head_sha: sha, status: 'completed', conclusion: 'failure' }], sha, 'url'), {
    state: 'fail',
    sha,
    url: 'url',
  });

  // success conclusion -> pass
  assert.deepEqual(summarizeGitHubCheckRuns([{ head_sha: sha, status: 'completed', conclusion: 'success' }], sha, 'url'), {
    state: 'pass',
    sha,
    url: 'url',
  });
});

test('summarizeSonarPullRequest handles pass, fail, stale, unknown', () => {
  const sha = '1'.repeat(40);
  const otherSha = '2'.repeat(40);
  const projectUrl = 'https://sonarcloud.io/project';

  // missing pr -> unknown
  assert.deepEqual(summarizeSonarPullRequest([], 42, sha, projectUrl), { state: 'unknown', sha: null, url: projectUrl });
  assert.deepEqual(summarizeSonarPullRequest([{ key: '10' }], 42, sha, projectUrl), { state: 'unknown', sha: null, url: projectUrl });

  // error quality gate -> fail
  assert.deepEqual(
    summarizeSonarPullRequest([{ key: '42', status: { qualityGateStatus: 'ERROR' }, commit: { sha } }], 42, sha, projectUrl),
    { state: 'fail', sha, url: projectUrl },
  );

  // ok quality gate with matching sha -> pass
  assert.deepEqual(
    summarizeSonarPullRequest([{ key: '42', status: { qualityGateStatus: 'OK' }, commit: { sha } }], 42, sha, projectUrl),
    { state: 'pass', sha, url: projectUrl },
  );

  // ok quality gate with older commit sha -> stale
  assert.deepEqual(
    summarizeSonarPullRequest([{ key: '42', status: { qualityGateStatus: 'OK' }, commit: { sha: otherSha } }], 42, sha, projectUrl),
    { state: 'stale', sha: otherSha, url: projectUrl },
  );
});

test('fetchLiveChecks without prNumber keeps sonar unknown and does not copy main', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const urlStr = String(url);
    if (urlStr.includes('qualitygates/project_status')) {
      return new Response(JSON.stringify({ projectStatus: { status: 'OK' } }), { status: 200 });
    }
    if (urlStr.includes('project_analyses/search')) {
      return new Response(JSON.stringify({ analyses: [{ revision: '1'.repeat(40) }] }), { status: 200 });
    }
    return new Response('Not found', { status: 404 });
  };

  try {
    const checks = await fetchLiveChecks({ expectedSha: '1'.repeat(40) });
    assert.equal(checks.main.state, 'pass');
    assert.equal(checks.sonar.state, 'unknown');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('classifyComparison passing reference fixture wording explicitly mentions reference fixture', () => {
  const baseline = { http: 200, orderId: 'ORD-1', units: 12, effects: 1, attempts: 1, outcome: 'pass' };
  const candidate = { http: 200, orderId: 'ORD-1', units: 1, effects: 12, attempts: 1, outcome: 'fail' };
  const patch = { http: 200, orderId: 'ORD-1', units: 12, effects: 1, attempts: 1, outcome: 'pass' };

  const res = classifyComparison(baseline, candidate, patch);
  assert.equal(res.finding, 'regression');
  assert.equal(res.decision, 'hold');
  assert.match(res.reason, /reference fixture passed/);
  assert.match(res.reason, /not a generated repair/);
});
