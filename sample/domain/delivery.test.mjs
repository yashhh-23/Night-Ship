import test from 'node:test';
import assert from 'node:assert';
import { DeliveryService } from './delivery.ts';

test('A01: opId required and non-empty', () => {
  const service = new DeliveryService();

  // Missing opId
  const res1 = service.deliver({ quantity: 100 });
  assert.strictEqual(res1.success, false);
  assert.strictEqual(service.getEffectsCount(), 0);

  // Empty opId
  const res2 = service.deliver({ opId: '', quantity: 100 });
  assert.strictEqual(res2.success, false);
  assert.strictEqual(service.getEffectsCount(), 0);

  // Whitespace opId
  const res3 = service.deliver({ opId: '   ', quantity: 100 });
  assert.strictEqual(res3.success, false);
  assert.strictEqual(service.getEffectsCount(), 0);
});

test('A02 & A03: V1 quantity and V2 unitsDelivered payload mapping and mutual exclusivity', () => {
  const service = new DeliveryService();

  // Neither quantity nor unitsDelivered
  const resNeither = service.deliver({ opId: 'op-001' });
  assert.strictEqual(resNeither.success, false);
  assert.strictEqual(service.getEffectsCount(), 0);

  // Both quantity and unitsDelivered
  const resBoth = service.deliver({ opId: 'op-001', quantity: 100, unitsDelivered: 100 });
  assert.strictEqual(resBoth.success, false);
  assert.strictEqual(service.getEffectsCount(), 0);

  // Valid V1 payload
  const resV1 = service.deliver({ opId: 'op-v1', quantity: 50 });
  assert.strictEqual(resV1.success, true);
  assert.strictEqual(resV1.version, 'v1');
  assert.strictEqual(resV1.units, 50);
  assert.strictEqual(service.getEffectsCount(), 1);

  // Valid V2 payload
  const resV2 = service.deliver({ opId: 'op-v2', unitsDelivered: 75 });
  assert.strictEqual(resV2.success, true);
  assert.strictEqual(resV2.version, 'v2');
  assert.strictEqual(resV2.units, 75);
  assert.strictEqual(service.getEffectsCount(), 2);
});

test('A04 & A05: validate safe integers 1..10000 range and types', () => {
  const service = new DeliveryService();

  // Below range (0)
  const resZero = service.deliver({ opId: 'op-range-1', quantity: 0 });
  assert.strictEqual(resZero.success, false);
  assert.strictEqual(service.getEffectsCount(), 0);

  // Negative
  const resNeg = service.deliver({ opId: 'op-range-2', quantity: -5 });
  assert.strictEqual(resNeg.success, false);
  assert.strictEqual(service.getEffectsCount(), 0);

  // Above range (10001)
  const resHigh = service.deliver({ opId: 'op-range-3', quantity: 10001 });
  assert.strictEqual(resHigh.success, false);
  assert.strictEqual(service.getEffectsCount(), 0);

  // Non-integer (floating point)
  const resFloat = service.deliver({ opId: 'op-range-4', unitsDelivered: 10.5 });
  assert.strictEqual(resFloat.success, false);
  assert.strictEqual(service.getEffectsCount(), 0);

  // Non-number (string)
  const resStr = service.deliver({ opId: 'op-range-5', quantity: '100' });
  assert.strictEqual(resStr.success, false);
  assert.strictEqual(service.getEffectsCount(), 0);

  // Boundary: 1 (valid)
  const resMin = service.deliver({ opId: 'op-min', quantity: 1 });
  assert.strictEqual(resMin.success, true);
  assert.strictEqual(service.getEffectsCount(), 1);

  // Boundary: 10000 (valid)
  const resMax = service.deliver({ opId: 'op-max', unitsDelivered: 10000 });
  assert.strictEqual(resMax.success, true);
  assert.strictEqual(service.getEffectsCount(), 2);
});

test('A06: reject unknown or extraneous fields with zero side effects', () => {
  const service = new DeliveryService();

  const resExtraneous = service.deliver({ opId: 'op-ext', quantity: 100, extraField: 'bad' });
  assert.strictEqual(resExtraneous.success, false);
  assert.strictEqual(service.getEffectsCount(), 0);
});

test('A07: idempotency per opId (same opId + same data returns prior effect without re-running)', () => {
  const service = new DeliveryService();

  const first = service.deliver({ opId: 'op-idem', quantity: 500 });
  assert.strictEqual(first.success, true);
  const initialEffects = first.effects;
  assert.strictEqual(service.getEffectsCount(), 1);

  // Repeat same opId and data
  const second = service.deliver({ opId: 'op-idem', quantity: 500 });
  assert.strictEqual(second.success, true);
  assert.strictEqual(second.effects, initialEffects);
  // Effects count should not increase
  assert.strictEqual(service.getEffectsCount(), 1);
});

test('A08: different data for existing opId returns conflict', () => {
  const service = new DeliveryService();

  const first = service.deliver({ opId: 'op-conf', quantity: 500 });
  assert.strictEqual(first.success, true);
  assert.strictEqual(service.getEffectsCount(), 1);

  // Same opId, different quantity
  const conflictQty = service.deliver({ opId: 'op-conf', quantity: 600 });
  assert.strictEqual(conflictQty.success, false);
  assert.ok(conflictQty.error?.includes('Conflict'));
  assert.strictEqual(service.getEffectsCount(), 1);

  // Same opId, different version (unitsDelivered vs quantity)
  const conflictVer = service.deliver({ opId: 'op-conf', unitsDelivered: 500 });
  assert.strictEqual(conflictVer.success, false);
  assert.ok(conflictVer.error?.includes('Conflict'));
  assert.strictEqual(service.getEffectsCount(), 1);
});

test('A09: zero side effects on any validation or conflict failure', () => {
  const service = new DeliveryService();
  assert.strictEqual(service.getEffectsCount(), 0);

  service.deliver({ opId: '' }); // invalid
  service.deliver({ opId: 'a', quantity: 0 }); // invalid range
  service.deliver({ opId: 'a', quantity: 200, unitsDelivered: 200 }); // conflicting fields

  assert.strictEqual(service.getEffectsCount(), 0);
});
