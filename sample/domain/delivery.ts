/**
 * Night-Ship Delivery Domain Module (Sample)
 * Supports V1 (quantity) and V2 (unitsDelivered) payloads,
 * validates safe integers 1..10000, rejects missing/invalid/conflicting fields with zero side effects,
 * and enforces idempotency per opId.
 */

export type DeliveryPayloadV1 = {
  opId: string;
  quantity: number;
  unitsDelivered?: never;
  [key: string]: unknown;
};

export type DeliveryPayloadV2 = {
  opId: string;
  unitsDelivered: number;
  quantity?: never;
  [key: string]: unknown;
};

export type DeliveryPayload = DeliveryPayloadV1 | DeliveryPayloadV2 | Record<string, unknown>;

export interface DeliveryResult {
  success: boolean;
  opId: string;
  units: number;
  version: 'v1' | 'v2';
  effects: number;
  error?: string;
}

export interface DeliveryRecord {
  opId: string;
  units: number;
  version: 'v1' | 'v2';
  effects: number;
  payload: Record<string, unknown>;
}

export class DeliveryService {
  private store = new Map<string, DeliveryRecord>();
  private totalEffectsCount = 0;

  /**
   * Resets internal store (useful for test isolation).
   */
  public reset(): void {
    this.store.clear();
    this.totalEffectsCount = 0;
  }

  /**
   * Executes or replays a delivery operation.
   * Invariants:
   * - A01: opId required, non-empty string.
   * - A02: Exactly one of quantity (V1) or unitsDelivered (V2) must be present.
   * - A03: If both or neither present, reject with zero side effects.
   * - A04: Units must be a safe integer between 1 and 10000 inclusive.
   * - A05: Invalid types or out-of-range values rejected with zero side effects.
   * - A06: Unknown or extraneous fields rejected (or validated strictly) with zero side effects.
   * - A07: Idempotency per opId (same opId + same normalized data returns prior effect without re-running).
   * - A08: Different data for existing opId returns conflict error with zero side effects.
   * - A09: Zero side effects on any validation or conflict failure.
   */
  public deliver(input: unknown): DeliveryResult {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      return {
        success: false,
        opId: '',
        units: 0,
        version: 'v1',
        effects: 0,
        error: 'Invalid input: expected non-null object'
      };
    }

    const obj = input as Record<string, unknown>;

    // A01: opId check
    const opId = obj.opId;
    if (typeof opId !== 'string' || opId.trim() === '') {
      return {
        success: false,
        opId: typeof opId === 'string' ? opId : '',
        units: 0,
        version: 'v1',
        effects: 0,
        error: 'Invalid or missing opId'
      };
    }

    // Check for extraneous / unknown fields or unexpected shapes (A06)
    // Allowed keys for V1: opId, quantity
    // Allowed keys for V2: opId, unitsDelivered
    const keys = Object.keys(obj);
    const hasQuantity = Object.prototype.hasOwnProperty.call(obj, 'quantity');
    const hasUnitsDelivered = Object.prototype.hasOwnProperty.call(obj, 'unitsDelivered');

    // A03: both or neither present
    if ((hasQuantity && hasUnitsDelivered) || (!hasQuantity && !hasUnitsDelivered)) {
      return {
        success: false,
        opId,
        units: 0,
        version: 'v1',
        effects: 0,
        error: 'Payload must specify exactly one of quantity (V1) or unitsDelivered (V2)'
      };
    }

    // Validate allowed keys strictly (A06)
    for (const k of keys) {
      if (k !== 'opId' && k !== 'quantity' && k !== 'unitsDelivered') {
        return {
          success: false,
          opId,
          units: 0,
          version: 'v1',
          effects: 0,
          error: `Extraneous or unknown field: ${k}`
        };
      }
    }

    let rawUnits: unknown;
    let version: 'v1' | 'v2';

    if (hasQuantity) {
      rawUnits = obj.quantity;
      version = 'v1';
    } else {
      rawUnits = obj.unitsDelivered;
      version = 'v2';
    }

    // A04 & A05: Safe integer between 1 and 10000
    if (
      typeof rawUnits !== 'number' ||
      !Number.isSafeInteger(rawUnits) ||
      rawUnits < 1 ||
      rawUnits > 10000
    ) {
      return {
        success: false,
        opId,
        units: 0,
        version,
        effects: 0,
        error: 'Units must be a safe integer between 1 and 10000'
      };
    }

    const units = rawUnits;

    // Check idempotency store (A07, A08)
    const existing = this.store.get(opId);
    if (existing) {
      // Check if data is identical (same units and same version)
      if (existing.units === units && existing.version === version) {
        return {
          success: true,
          opId,
          units,
          version,
          effects: existing.effects
        };
      } else {
        // A08: Conflict
        return {
          success: false,
          opId,
          units: 0,
          version,
          effects: 0,
          error: 'Conflict: opId already used with different delivery data'
        };
      }
    }

    // Perform effect (A09: side effect occurs only on success)
    this.totalEffectsCount += 1;
    const effects = this.totalEffectsCount;

    const record: DeliveryRecord = {
      opId,
      units,
      version,
      effects,
      payload: { ...obj }
    };

    this.store.set(opId, record);

    return {
      success: true,
      opId,
      units,
      version,
      effects
    };
  }

  public getEffectsCount(): number {
    return this.totalEffectsCount;
  }
}

export const defaultDeliveryService = new DeliveryService();
