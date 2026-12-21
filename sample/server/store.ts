/**
 * SQLite-backed delivery store for Night-Ship Y2 replay trials.
 * Uses Node.js built-in `node:sqlite` (Node >= 22.18).
 */
import { DatabaseSync } from 'node:sqlite';

export type ServerMode = 'baseline' | 'candidate' | 'patched';

export interface ServerDeliveryResponse {
  http: number;
  orderId: string;
  opId: string;
  units: number | null;
  effects: number;
  error?: string;
}

export interface OrderSnapshot {
  orderId: string;
  totalUnits: number;
  effectCount: number;
}

const MIN_UNITS = 1;
const MAX_UNITS = 10_000;

export function initDeliveryDb(dbPath: string): DatabaseSync {
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE IF NOT EXISTS orders (
      orderId TEXT PRIMARY KEY,
      totalUnits INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS effects (
      opId TEXT PRIMARY KEY,
      orderId TEXT NOT NULL,
      units INTEGER NOT NULL,
      version TEXT NOT NULL,
      createdAt TEXT NOT NULL
    );
  `);
  return db;
}

export function seedOrder(db: DatabaseSync, orderId: string, initialUnits = 0): void {
  const stmt = db.prepare(
    'INSERT INTO orders (orderId, totalUnits) VALUES (?, ?) ON CONFLICT(orderId) DO UPDATE SET totalUnits = excluded.totalUnits',
  );
  stmt.run(orderId, initialUnits);
}

/**
 * Independent read helper — open a fresh connection to verify persisted state.
 */
export function readOrderFresh(dbPath: string, orderId: string): OrderSnapshot | null {
  const fresh = new DatabaseSync(dbPath);
  try {
    const order = fresh.prepare('SELECT orderId, totalUnits FROM orders WHERE orderId = ?').get(orderId) as
      | { orderId: string; totalUnits: number }
      | undefined;
    if (!order) return null;
    const eff = fresh.prepare('SELECT COUNT(*) AS cnt FROM effects WHERE orderId = ?').get(orderId) as { cnt: number };
    return {
      orderId: order.orderId,
      totalUnits: Number(order.totalUnits),
      effectCount: Number(eff.cnt),
    };
  } finally {
    fresh.close();
  }
}

function isValidUnits(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= MIN_UNITS && value <= MAX_UNITS;
}

function parseUnitsForMode(
  body: Record<string, unknown>,
  mode: ServerMode,
): { ok: true; units: number; version: 'v1' | 'v2' } | { ok: false; error: string } {
  const hasQty = Object.prototype.hasOwnProperty.call(body, 'quantity');
  const hasUnits = Object.prototype.hasOwnProperty.call(body, 'unitsDelivered');

  // Controlled regression fixture ONLY: simulates V2 silently defaulting missing unitsDelivered to 1.
  if (mode === 'candidate') {
    if (hasUnits) {
      if (!isValidUnits(body.unitsDelivered)) return { ok: false, error: 'Invalid unitsDelivered' };
      return { ok: true, units: body.unitsDelivered, version: 'v2' };
    }
    return { ok: true, units: 1, version: 'v2' };
  }

  // Baseline and patched modes: strict V1/V2 support with conflict rejection.
  if (hasQty && hasUnits) {
    if (isValidUnits(body.quantity) && isValidUnits(body.unitsDelivered) && body.quantity === body.unitsDelivered) {
      return { ok: true, units: body.quantity, version: 'v2' };
    }
    return { ok: false, error: 'Conflicting quantity and unitsDelivered fields' };
  }
  if (!hasQty && !hasUnits) {
    return { ok: false, error: 'Missing required quantity or unitsDelivered field' };
  }
  if (hasQty) {
    if (!isValidUnits(body.quantity)) return { ok: false, error: 'Invalid quantity' };
    return { ok: true, units: body.quantity, version: 'v1' };
  }
  if (!isValidUnits(body.unitsDelivered)) return { ok: false, error: 'Invalid unitsDelivered' };
  return { ok: true, units: body.unitsDelivered, version: 'v2' };
}

export function applyDelivery(
  db: DatabaseSync,
  rawBody: unknown,
  mode: ServerMode,
): ServerDeliveryResponse {
  if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    return { http: 422, orderId: '', opId: '', units: null, effects: 0, error: 'Invalid JSON body' };
  }
  const body = rawBody as Record<string, unknown>;
  const orderId = typeof body.orderId === 'string' ? body.orderId.trim() : '';
  const opId = typeof body.opId === 'string' ? body.opId.trim() : '';

  if (!orderId || !opId) {
    return { http: 422, orderId, opId, units: null, effects: 0, error: 'orderId and opId are required' };
  }

  const parsed = parseUnitsForMode(body, mode);
  if (!parsed.ok) {
    return { http: 422, orderId, opId, units: null, effects: 0, error: parsed.error };
  }

  db.exec('BEGIN IMMEDIATE');
  try {
    const orderExists = db.prepare('SELECT totalUnits FROM orders WHERE orderId = ?').get(orderId) as
      | { totalUnits: number }
      | undefined;
    if (!orderExists) {
      db.exec('ROLLBACK');
      return { http: 422, orderId, opId, units: null, effects: 0, error: `Unknown orderId: ${orderId}` };
    }

    const existing = db.prepare('SELECT orderId, units FROM effects WHERE opId = ?').get(opId) as
      | { orderId: string; units: number }
      | undefined;
    if (existing) {
      if (existing.orderId === orderId && Number(existing.units) === parsed.units) {
        db.exec('COMMIT');
        return { http: 200, orderId, opId, units: parsed.units, effects: 1 };
      }
      db.exec('ROLLBACK');
      return { http: 409, orderId, opId, units: null, effects: 0, error: 'Conflict: opId reused with different payload' };
    }

    db.prepare('INSERT INTO effects (opId, orderId, units, version, createdAt) VALUES (?, ?, ?, ?, ?)').run(
      opId,
      orderId,
      parsed.units,
      parsed.version,
      new Date().toISOString(),
    );
    db.prepare('UPDATE orders SET totalUnits = totalUnits + ? WHERE orderId = ?').run(parsed.units, orderId);
    db.exec('COMMIT');

    return { http: 200, orderId, opId, units: parsed.units, effects: 1 };
  } catch (err) {
    db.exec('ROLLBACK');
    return {
      http: 500,
      orderId,
      opId,
      units: null,
      effects: 0,
      error: err instanceof Error ? err.message : 'Database error',
    };
  }
}
