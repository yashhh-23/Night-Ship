/**
 * Supervised Tirion repair adapter for Night-Ship (Y4).
 * Enforces strict writable path allowlists so an automated repair can never
 * modify contracts, tests, workflows, secrets, or quality gates.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';

function readTirionBinFromEnv(): string {
  if (process.env.TIRION_BIN) return process.env.TIRION_BIN.trim();
  if (!existsSync('.env')) return '';
  const lines = readFileSync('.env', 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    if (trimmed.slice(0, eqIdx).trim() !== 'TIRION_BIN') continue;
    const rawVal = trimmed.slice(eqIdx + 1).trim();
    if (rawVal) return rawVal.replaceAll(/^['"]|['"]$/g, '');
  }
  return '';
}

const ALLOWED_REPAIR_PREFIXES = ['sample/domain/', 'sample/server/'];

export function isAllowedRepairPath(relativePath: string): boolean {
  const normalized = relativePath.replace(/\\/g, '/').replace(/^\.\//, '');
  if (normalized.includes('..') || normalized.startsWith('/')) return false;
  if (normalized.endsWith('.test.mjs') || normalized.endsWith('.test.ts')) return false;
  return ALLOWED_REPAIR_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

export function validateRepairPaths(relativePaths: string[]): { allowed: boolean; disallowed: string[] } {
  const disallowed: string[] = [];
  for (const p of relativePaths) {
    if (!isAllowedRepairPath(p)) {
      disallowed.push(p);
    }
  }
  return {
    allowed: disallowed.length === 0,
    disallowed,
  };
}

export interface TirionRepairRequest {
  causeKey?: string;
  taskText?: string;
  executablePath?: string;
  timeoutMs?: number;
  cwd?: string;
  worktreeDir?: string;
  prompt?: string;
  permissionMode?: 'fail-on-ask' | 'auto-approve-ask';
  resultFile?: string;
  model?: string;
}

export interface TirionRepairResult {
  invoked?: boolean;
  ok?: boolean;
  exitCode: number | null;
  summary?: string;
  reason?: string;
  sessionId?: string | null;
  responseId?: string | null;
  servedModel?: string | null;
  outcomeStatus?: string | null;
  stdout?: string;
  stderr?: string;
}

/**
 * Invokes the installed Tirion CLI using an explicit absolute executable path
 * (no bare PATH lookup, shell: false). If unconfigured, returns a conservative hold.
 */
export function runTirionHeadless(req: TirionRepairRequest): TirionRepairResult {
  const worktreeDir = req.worktreeDir ?? req.cwd ?? process.cwd();
  const prompt = req.prompt ?? req.taskText ?? '';
  const bin = req.executablePath ?? readTirionBinFromEnv();
  
  if (!bin || !isAbsolute(bin) || !existsSync(bin)) {
    return {
      invoked: false,
      ok: false,
      exitCode: null,
      summary: 'Tirion executable path not configured.',
      reason: 'Set TIRION_BIN to the absolute path of the installed tirion binary.',
      stdout: '',
      stderr: 'Tirion executable path not configured.',
    };
  }

  let sessionId: string | null = null;
  let responseId: string | null = null;
  let servedModel: string | null = null;
  let outcomeStatus: string | null = null;

  const args = [
    '--prompt',
    prompt,
    '--format',
    'jsonl',
    '--prompt-permission-mode',
    req.permissionMode ?? 'fail-on-ask',
  ];
  if (req.resultFile) {
    args.push('--result-file', req.resultFile);
  }
  if (req.model) {
    args.push('--model', req.model);
  }

  try {
    const res = spawnSync(
      bin,
      args,
      {
        cwd: worktreeDir,
        encoding: 'utf8',
        timeout: req.timeoutMs ?? 120_000,
        shell: false,
      },
    );

    const stdout = res.stdout || '';
    const stderr = res.stderr || '';
    const lines = (stdout + '\n' + stderr).split(/\r?\n/);
    for (const line of lines) {
      if (!line.trim().startsWith('{')) continue;
      try {
        const obj = JSON.parse(line);
        if (obj.type === 'stream_header' && obj.data?.session_id) {
          sessionId = obj.data.session_id;
        }
        if (obj.type === 'completed' && obj.data?.response_id) {
          responseId = obj.data.response_id;
        }
        if (obj.type === 'completed' && obj.data?.effective_model) {
          servedModel = obj.data.effective_model;
        }
        if (obj.type === 'run_outcome' && obj.data?.outcome?.status) {
          outcomeStatus = obj.data.outcome.status;
        }
      } catch {}
    }

    if (res.error) {
      return {
        invoked: false,
        ok: false,
        exitCode: null,
        summary: 'Tirion CLI could not be launched in this environment.',
        reason: res.error.message,
        sessionId,
        responseId,
        servedModel,
        outcomeStatus,
        stdout,
        stderr,
      };
    }
    return {
      invoked: true,
      ok: res.status === 0,
      exitCode: res.status,
      summary: stdout.trim().slice(0, 500) || 'No output returned by Tirion.',
      sessionId,
      responseId,
      servedModel,
      outcomeStatus,
      stdout,
      stderr,
    };
  } catch (err) {
    return {
      invoked: false,
      ok: false,
      exitCode: null,
      summary: 'Tirion invocation failed safely.',
      reason: err instanceof Error ? err.message : String(err),
      stdout: '',
      stderr: err instanceof Error ? err.message : String(err),
    };
  }
}
