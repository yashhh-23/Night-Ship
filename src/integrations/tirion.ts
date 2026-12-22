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

export interface TirionRepairRequest {
  causeKey: string;
  taskText: string;
  executablePath?: string;
  timeoutMs?: number;
  cwd?: string;
}

export interface TirionRepairResult {
  invoked: boolean;
  exitCode: number | null;
  summary: string;
  reason?: string;
}

/**
 * Invokes the installed Tirion CLI using an explicit absolute executable path
 * (no bare PATH lookup, shell: false). If unconfigured, returns a conservative hold.
 */
export function runTirionHeadless(req: TirionRepairRequest): TirionRepairResult {
  const bin = req.executablePath ?? readTirionBinFromEnv();
  if (!bin || !isAbsolute(bin) || !existsSync(bin)) {
    return {
      invoked: false,
      exitCode: null,
      summary: 'Tirion executable path not configured.',
      reason: 'Set TIRION_BIN to the absolute path of the installed tirion binary.',
    };
  }
  try {
    const res = spawnSync(
      bin,
      ['--prompt', req.taskText, '--format', 'jsonl', '--prompt-permission-mode', 'fail-on-ask'],
      {
        cwd: req.cwd ?? process.cwd(),
        encoding: 'utf8',
        timeout: req.timeoutMs ?? 120_000,
        shell: false,
      },
    );
    if (res.error) {
      return {
        invoked: false,
        exitCode: null,
        summary: 'Tirion CLI could not be launched in this environment.',
        reason: res.error.message,
      };
    }
    return {
      invoked: true,
      exitCode: res.status,
      summary: (res.stdout || res.stderr || '').trim().slice(0, 500) || 'No output returned by Tirion.',
    };
  } catch (err) {
    return {
      invoked: false,
      exitCode: null,
      summary: 'Tirion invocation failed safely.',
      reason: err instanceof Error ? err.message : String(err),
    };
  }
}
