/**
 * Atomic, sanitized report exporter for Night-Ship (`runs/<shiftId>/`).
 * Validates output against `contracts/report.ts` before replacing files.
 */
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseReport, type NightShipReport, type ReportChecks, type ReportLinks } from '../../contracts/report.ts';
import type { ShiftLedger } from './ledger.ts';

function atomicWrite(path: string, content: string): void {
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, content, 'utf8');
  renameSync(tmp, path);
}

export interface ExportOptions {
  outDir: string;
  checks?: ReportChecks;
  links?: ReportLinks;
  maxExcerptEvents?: number;
}

export function exportShiftReport(ledger: ShiftLedger, shiftId: string, opts: ExportOptions): NightShipReport {
  const shift = ledger.getShift(shiftId);
  if (!shift) throw new Error(`Shift not found in ledger: ${shiftId}`);

  const cases = ledger.listCases(shiftId);
  const allEvents = ledger.listEvents(shiftId);
  const maxExcerpt = opts.maxExcerptEvents ?? 50;
  const eventsTruncated = allEvents.length > maxExcerpt;
  const events = eventsTruncated ? allEvents.slice(-maxExcerpt) : allEvents;

  const qualifying =
    shift.mode === 'live' &&
    shift.status === 'complete' &&
    shift.operatorInterventions === 0 &&
    shift.elapsedSeconds >= 21_600 &&
    cases.length > 0;

  const report: NightShipReport = {
    schemaVersion: 1,
    mode: shift.mode,
    shift: {
      id: shift.id,
      status: shift.status,
      startedAt: shift.startedAt,
      endedAt: shift.endedAt,
      observedAt: shift.observedAt,
      elapsedSeconds: shift.elapsedSeconds,
      operatorInterventions: shift.operatorInterventions,
      qualifying,
    },
    repo: {
      slug: shift.repoSlug,
      baseSha: shift.baseSha,
      candidateSha: shift.candidateSha,
      patchSha: shift.patchSha,
      rulesVersion: shift.rulesVersion,
    },
    cases,
    checks: opts.checks ?? {
      main: { state: 'unknown', sha: null, url: null },
      sonar: { state: 'pending', sha: null, url: null },
      ci: { state: 'pending', sha: null, url: null },
      preview: { state: 'unavailable', sha: null, url: null },
    },
    previewRequired: shift.previewRequired,
    links: opts.links ?? { pr: null, log: null, sonarProject: null },
    events,
    eventsTruncated,
    totalEventCount: allEvents.length,
  };

  const parsed = parseReport(report);
  if (!parsed.ok) {
    throw new Error(`Export validation failed at ${parsed.path}: ${parsed.error}`);
  }

  mkdirSync(opts.outDir, { recursive: true });
  atomicWrite(join(opts.outDir, 'report.json'), `${JSON.stringify(parsed.value, null, 2)}\n`);
  atomicWrite(join(opts.outDir, 'events.jsonl'), `${allEvents.map((e) => JSON.stringify(e)).join('\n')}\n`);

  const regressions = cases.filter((c) => c.finding === 'regression').length;
  const clean = cases.filter((c) => c.finding === 'clean').length;
  const summaryLines = [
    `# Night-Ship Morning Report — \`${shift.id}\``,
    '',
    `- **Mode:** \`${shift.mode}\` | **Status:** \`${shift.status}\` | **Qualifying:** \`${qualifying}\``,
    `- **Elapsed:** ${shift.elapsedSeconds}s | **Interventions:** ${shift.operatorInterventions}`,
    `- **Cases:** ${cases.length} total (${regressions} regressions, ${clean} clean)`,
    `- **Candidate SHA:** \`${shift.candidateSha}\``,
    '',
    '## Cases',
    '',
    ...cases.map((c) => `- **${c.id}** (\`${c.scan}\`): \`${c.finding}\` → \`${c.decision}\` — ${c.reason}`),
    '',
  ];
  atomicWrite(join(opts.outDir, 'summary.md'), summaryLines.join('\n'));

  return parsed.value;
}
