import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateGateState } from './checks.ts';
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
