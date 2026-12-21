import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultCatalog, evaluateScenario } from '../../src/replay/verifier.ts';

test('Y2 legacy V1 detects controlled candidate regression (HTTP 200, 1 vs 12)', () => {
  const legacy = defaultCatalog(23).find((s) => s.scan === 'legacy');
  const result = evaluateScenario(legacy, false);
  assert.equal(result.baseline.outcome, 'pass');
  assert.equal(result.baseline.units, 12);
  assert.equal(result.candidate.http, 200);
  assert.equal(result.candidate.units, 1);
  assert.equal(result.candidate.outcome, 'fail');
  assert.equal(result.finding, 'regression');
  assert.equal(result.decision, 'hold');
});

test('Y2 current V2 client stays clean', () => {
  const current = defaultCatalog(23).find((s) => s.scan === 'current');
  const result = evaluateScenario(current, false);
  assert.equal(result.baseline.outcome, 'pass');
  assert.equal(result.candidate.outcome, 'pass');
  assert.equal(result.finding, 'clean');
  assert.equal(result.decision, 'clear');
});

test('Y2 retry after lost ack commits exactly once', () => {
  const retry = defaultCatalog(23).find((s) => s.scan === 'retry');
  const result = evaluateScenario(retry, false);
  assert.equal(result.baseline.attempts, 2);
  assert.equal(result.baseline.effects, 1);
  assert.equal(result.baseline.units, 15);
  assert.equal(result.candidate.effects, 1);
  assert.equal(result.finding, 'clean');
});

test('Y2 patched build preserves legacy V1 while keeping original red row', () => {
  const legacy = defaultCatalog(23).find((s) => s.scan === 'legacy');
  const result = evaluateScenario(legacy, true);
  assert.equal(result.candidate.outcome, 'fail');
  assert.equal(result.candidate.units, 1);
  assert.equal(result.patch.outcome, 'pass');
  assert.equal(result.patch.units, 12);
  assert.equal(result.finding, 'regression');
  assert.equal(result.decision, 'hold');
});

test('Y2 conflict payload detected as regression against strict baseline', () => {
  const conflict = defaultCatalog(23).find((s) => s.scan === 'conflict');
  const result = evaluateScenario(conflict, true);
  assert.equal(result.baseline.outcome, 'pass');
  assert.equal(result.baseline.effects, 0);
  assert.equal(result.candidate.outcome, 'fail');
  assert.equal(result.patch.outcome, 'pass');
  assert.equal(result.patch.effects, 0);
});
