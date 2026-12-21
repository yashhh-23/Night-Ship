/**
 * Supervised Tirion repair adapter for Night-Ship (Y4).
 * Enforces strict writable path allowlists so an automated repair can never
 * modify contracts, tests, workflows, secrets, or quality gates.
 */
import { spawnSync } from 'node:child_process';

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
 * Invokes the installed Tirion CLI without a shell (safe argument array).
 * If Tirion is unavailable on PATH or fails, returns a conservative hold result.
 */
export function runTirionHeadless(req: TirionRepairRequest): TirionRepairResult {
  try {
    const res = spawnSync(
      'tirion',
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
