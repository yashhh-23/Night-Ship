/**
 * Shared CLI argument and Git HEAD helpers for Night-Ship runners.
 * Reads `.git/HEAD` directly (no subprocess spawn or PATH lookup).
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export function getArg(flag: string, fallback?: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx >= 0 && idx + 1 < process.argv.length) return process.argv[idx + 1];
  return fallback;
}

export function getHeadSha(): string {
  try {
    const head = readFileSync(resolve('.git', 'HEAD'), 'utf8').trim();
    if (/^[0-9a-f]{40}$/i.test(head)) return head;
    if (head.startsWith('ref: ')) {
      const refPath = resolve('.git', head.slice(5).trim());
      if (existsSync(refPath)) {
        const refSha = readFileSync(refPath, 'utf8').trim();
        if (/^[0-9a-f]{40}$/i.test(refSha)) return refSha;
      }
    }
    return '0'.repeat(40);
  } catch {
    return '0'.repeat(40);
  }
}
