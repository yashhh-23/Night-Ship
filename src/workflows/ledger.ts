/**
 * Durable SQLite state, checkpoint ledger, lease lock, and event stream for Night-Ship.
 * Uses Node.js built-in `node:sqlite` (Node >= 22.18).
 */
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { ReportCase, ReportEvent, ReportMode, ShiftStatus } from '../../contracts/report.ts';

export interface ShiftHeader {
  id: string;
  mode: ReportMode;
  status: ShiftStatus;
  startedAt: string;
  endedAt: string | null;
  observedAt: string;
  elapsedSeconds: number;
  operatorInterventions: number;
  baseSha: string;
  candidateSha: string;
  patchSha: string | null;
  repoSlug: string;
  rulesVersion: string;
  previewRequired: boolean;
}

export interface CheckpointRecord {
  jobId: string;
  step: string;
  nextStep: string;
  stateJson: string;
  savedAt: string;
}

export interface ActionRecord {
  actionKey: string;
  jobId: string;
  kind: string;
  state: 'planned' | 'completed' | 'held';
  externalId: string | null;
  headSha: string | null;
  updatedAt: string;
}

export class ShiftLedger {
  public readonly db: DatabaseSync;
  public readonly dbPath: string;

  constructor(dbPath: string) {
    this.dbPath = dbPath;
    mkdirSync(dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS shifts (
        id TEXT PRIMARY KEY,
        mode TEXT NOT NULL,
        status TEXT NOT NULL,
        startedAt TEXT NOT NULL,
        endedAt TEXT,
        observedAt TEXT NOT NULL,
        elapsedSeconds INTEGER NOT NULL DEFAULT 0,
        operatorInterventions INTEGER NOT NULL DEFAULT 0,
        baseSha TEXT NOT NULL,
        candidateSha TEXT NOT NULL,
        patchSha TEXT,
        repoSlug TEXT NOT NULL,
        rulesVersion TEXT NOT NULL,
        previewRequired INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS leases (
        shiftId TEXT PRIMARY KEY,
        ownerPid INTEGER NOT NULL,
        acquiredAt TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS cases (
        shiftId TEXT NOT NULL,
        caseId TEXT NOT NULL,
        jobId TEXT NOT NULL,
        dataJson TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        PRIMARY KEY (shiftId, caseId)
      );
      CREATE TABLE IF NOT EXISTS checkpoints (
        shiftId TEXT NOT NULL,
        jobId TEXT NOT NULL,
        step TEXT NOT NULL,
        nextStep TEXT NOT NULL,
        stateJson TEXT NOT NULL,
        savedAt TEXT NOT NULL,
        PRIMARY KEY (shiftId, jobId)
      );
      CREATE TABLE IF NOT EXISTS actions (
        shiftId TEXT NOT NULL,
        actionKey TEXT NOT NULL,
        jobId TEXT NOT NULL,
        kind TEXT NOT NULL,
        state TEXT NOT NULL,
        externalId TEXT,
        headSha TEXT,
        updatedAt TEXT NOT NULL,
        PRIMARY KEY (shiftId, actionKey)
      );
      CREATE TABLE IF NOT EXISTS events (
        shiftId TEXT NOT NULL,
        seq INTEGER NOT NULL,
        at TEXT NOT NULL,
        jobId TEXT NOT NULL,
        actor TEXT NOT NULL,
        kind TEXT NOT NULL,
        detail TEXT NOT NULL,
        PRIMARY KEY (shiftId, seq)
      );
    `);
  }

  public initShift(header: ShiftHeader): void {
    this.db
      .prepare(
        `INSERT INTO shifts (id, mode, status, startedAt, endedAt, observedAt, elapsedSeconds, operatorInterventions, baseSha, candidateSha, patchSha, repoSlug, rulesVersion, previewRequired)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO NOTHING`,
      )
      .run(
        header.id,
        header.mode,
        header.status,
        header.startedAt,
        header.endedAt,
        header.observedAt,
        header.elapsedSeconds,
        header.operatorInterventions,
        header.baseSha,
        header.candidateSha,
        header.patchSha,
        header.repoSlug,
        header.rulesVersion,
        header.previewRequired ? 1 : 0,
      );
  }

  public getShift(shiftId: string): ShiftHeader | null {
    const row = this.db.prepare('SELECT * FROM shifts WHERE id = ?').get(shiftId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      id: String(row.id),
      mode: row.mode as ReportMode,
      status: row.status as ShiftStatus,
      startedAt: String(row.startedAt),
      endedAt: row.endedAt === null ? null : String(row.endedAt),
      observedAt: String(row.observedAt),
      elapsedSeconds: Number(row.elapsedSeconds),
      operatorInterventions: Number(row.operatorInterventions),
      baseSha: String(row.baseSha),
      candidateSha: String(row.candidateSha),
      patchSha: row.patchSha === null ? null : String(row.patchSha),
      repoSlug: String(row.repoSlug),
      rulesVersion: String(row.rulesVersion),
      previewRequired: Number(row.previewRequired) === 1,
    };
  }

  public updateShiftProgress(shiftId: string, status: ShiftStatus, elapsedSeconds: number, endedAt: string | null = null): void {
    const now = new Date().toISOString();
    this.db
      .prepare('UPDATE shifts SET status = ?, elapsedSeconds = ?, observedAt = ?, endedAt = ? WHERE id = ?')
      .run(status, Math.max(0, Math.floor(elapsedSeconds)), now, endedAt, shiftId);
  }

  public acquireLease(shiftId: string, ownerPid = process.pid): boolean {
    const existing = this.db.prepare('SELECT ownerPid FROM leases WHERE shiftId = ?').get(shiftId) as
      | { ownerPid: number }
      | undefined;
    if (existing && Number(existing.ownerPid) !== ownerPid) {
      // Check if previous PID is still alive
      try {
        process.kill(Number(existing.ownerPid), 0);
        return false;
      } catch {
        // Previous owner died; reclaim lease safely
      }
    }
    this.db
      .prepare(
        'INSERT INTO leases (shiftId, ownerPid, acquiredAt) VALUES (?, ?, ?) ON CONFLICT(shiftId) DO UPDATE SET ownerPid = excluded.ownerPid, acquiredAt = excluded.acquiredAt',
      )
      .run(shiftId, ownerPid, new Date().toISOString());
    return true;
  }

  public releaseLease(shiftId: string, ownerPid = process.pid): void {
    this.db.prepare('DELETE FROM leases WHERE shiftId = ? AND ownerPid = ?').run(shiftId, ownerPid);
  }

  public saveCase(shiftId: string, reportCase: ReportCase): void {
    this.db
      .prepare(
        `INSERT INTO cases (shiftId, caseId, jobId, dataJson, updatedAt) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(shiftId, caseId) DO UPDATE SET dataJson = excluded.dataJson, updatedAt = excluded.updatedAt`,
      )
      .run(shiftId, reportCase.id, reportCase.jobId, JSON.stringify(reportCase), new Date().toISOString());
  }

  public listCases(shiftId: string): ReportCase[] {
    const rows = this.db.prepare('SELECT dataJson FROM cases WHERE shiftId = ? ORDER BY caseId ASC').all(shiftId) as Array<{
      dataJson: string;
    }>;
    return rows.map((r) => JSON.parse(r.dataJson) as ReportCase);
  }

  public listActions(shiftId: string): ActionRecord[] {
    const rows = this.db
      .prepare('SELECT actionKey, jobId, kind, state, externalId, headSha, updatedAt FROM actions WHERE shiftId = ? ORDER BY actionKey ASC')
      .all(shiftId) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      actionKey: String(row.actionKey),
      jobId: String(row.jobId),
      kind: String(row.kind),
      state: row.state as ActionRecord['state'],
      externalId: row.externalId === null ? null : String(row.externalId),
      headSha: row.headSha === null ? null : String(row.headSha),
      updatedAt: String(row.updatedAt),
    }));
  }

  public saveCheckpoint(shiftId: string, jobId: string, step: string, nextStep: string, state: unknown): void {
    this.db
      .prepare(
        `INSERT INTO checkpoints (shiftId, jobId, step, nextStep, stateJson, savedAt) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(shiftId, jobId) DO UPDATE SET step = excluded.step, nextStep = excluded.nextStep, stateJson = excluded.stateJson, savedAt = excluded.savedAt`,
      )
      .run(shiftId, jobId, step, nextStep, JSON.stringify(state), new Date().toISOString());
  }

  public getCheckpoint(shiftId: string, jobId: string): CheckpointRecord | null {
    const row = this.db
      .prepare('SELECT jobId, step, nextStep, stateJson, savedAt FROM checkpoints WHERE shiftId = ? AND jobId = ?')
      .get(shiftId, jobId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      jobId: String(row.jobId),
      step: String(row.step),
      nextStep: String(row.nextStep),
      stateJson: String(row.stateJson),
      savedAt: String(row.savedAt),
    };
  }

  public listCompletedCaseIds(shiftId: string): Set<string> {
    const rows = this.db.prepare('SELECT caseId FROM cases WHERE shiftId = ?').all(shiftId) as Array<{ caseId: string }>;
    return new Set(rows.map((r) => r.caseId));
  }

  public planAction(shiftId: string, actionKey: string, jobId: string, kind: string): ActionRecord {
    const existing = this.db
      .prepare('SELECT actionKey, jobId, kind, state, externalId, headSha, updatedAt FROM actions WHERE shiftId = ? AND actionKey = ?')
      .get(shiftId, actionKey) as Record<string, unknown> | undefined;
    if (existing) {
      return {
        actionKey: String(existing.actionKey),
        jobId: String(existing.jobId),
        kind: String(existing.kind),
        state: existing.state as ActionRecord['state'],
        externalId: existing.externalId === null ? null : String(existing.externalId),
        headSha: existing.headSha === null ? null : String(existing.headSha),
        updatedAt: String(existing.updatedAt),
      };
    }
    const now = new Date().toISOString();
    this.db
      .prepare(
        'INSERT INTO actions (shiftId, actionKey, jobId, kind, state, externalId, headSha, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(shiftId, actionKey, jobId, kind, 'planned', null, null, now);
    return { actionKey, jobId, kind, state: 'planned', externalId: null, headSha: null, updatedAt: now };
  }

  public completeAction(shiftId: string, actionKey: string, externalId: string, headSha: string | null): void {
    this.db
      .prepare('UPDATE actions SET state = ?, externalId = ?, headSha = ?, updatedAt = ? WHERE shiftId = ? AND actionKey = ?')
      .run('completed', externalId, headSha, new Date().toISOString(), shiftId, actionKey);
  }

  public appendEvent(shiftId: string, jobId: string, actor: string, kind: string, detail: string): ReportEvent {
    const last = this.db.prepare('SELECT COALESCE(MAX(seq), 0) AS maxSeq FROM events WHERE shiftId = ?').get(shiftId) as {
      maxSeq: number;
    };
    const seq = Number(last.maxSeq) + 1;
    const at = new Date().toISOString();
    const safeDetail = detail.slice(0, 500);
    this.db
      .prepare('INSERT INTO events (shiftId, seq, at, jobId, actor, kind, detail) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(shiftId, seq, at, jobId, actor, kind, safeDetail);
    return { seq, at, jobId, actor, kind, detail: safeDetail };
  }

  public listEvents(shiftId: string): ReportEvent[] {
    const rows = this.db
      .prepare('SELECT seq, at, jobId, actor, kind, detail FROM events WHERE shiftId = ? ORDER BY seq ASC')
      .all(shiftId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      seq: Number(r.seq),
      at: String(r.at),
      jobId: String(r.jobId),
      actor: String(r.actor),
      kind: String(r.kind),
      detail: String(r.detail),
    }));
  }

  public close(): void {
    this.db.close();
  }
}
