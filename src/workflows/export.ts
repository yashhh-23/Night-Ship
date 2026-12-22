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
  const actions = ledger.listActions(shiftId);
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

  const checks = opts.checks ?? {
    main: { state: 'unknown', sha: null, url: null },
    sonar: { state: 'unknown', sha: null, url: null },
    ci: { state: 'unknown', sha: null, url: null },
    preview: { state: 'unavailable', sha: null, url: null },
  };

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
    checks,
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

  const refFixturePassCount = cases.filter((c) => c.patch?.outcome === 'pass').length;
  const plannedRepairs = actions.filter((a) => a.state === 'planned').length;
  const tirionAppliedPatches = allEvents.filter((e) => e.kind === 'repair.tirion_applied').length;
  const verifiedSources = allEvents.filter((e) => e.kind === 'repair.verified').length;
  const prOpened = allEvents.filter((e) => e.kind === 'repair.pr_opened').length;
  const deferredActions = allEvents.filter((e) => e.kind === 'agent.handoff' && e.detail.includes('action=defer')).length;
  const omegaRuns = allEvents.filter((e) => e.kind === 'agent.handoff' && e.detail.includes('engine=omega-core')).length;
  const failedEvents = allEvents.filter((e) => e.kind === 'agent.failed').length;

  const summaryLines = [
    `# Night-Ship Morning Report — \`${shift.id}\``,
    '',
    `- **Mode:** \`${shift.mode}\` | **Status:** \`${shift.status}\` | **Qualifying:** \`${qualifying}\``,
    `- **Elapsed:** ${shift.elapsedSeconds}s | **Interventions:** ${shift.operatorInterventions}`,
    `- **Cases:** ${cases.length} total (${regressions} regressions, ${clean} clean)`,
    `- **Candidate SHA:** \`${shift.candidateSha}\``,
    '',
    '## Checks',
    '',
    `- **main (Repo Main Branch):** \`${checks.main.state}\` (\`${checks.main.sha ?? 'none'}\`) — ${checks.main.url ?? 'N/A'}`,
    `- **sonar (PR Analysis exact SHA):** \`${checks.sonar.state}\` (\`${checks.sonar.sha ?? 'none'}\`) — ${checks.sonar.url ?? 'N/A'}`,
    `- **ci (GitHub Actions exact SHA):** \`${checks.ci.state}\` (\`${checks.ci.sha ?? 'none'}\`) — ${checks.ci.url ?? 'N/A'}`,
    `- **preview (Ephemeral Probe):** \`${checks.preview.state}\``,
    '',
    '## Repair & Evidence Status',
    '',
    `- Reference fixture pass count (built-in \`mode: 'patched'\`, NOT a generated repair): **${refFixturePassCount}**`,
    `- Proposed/planned repairs (actions with \`state === 'planned'\`): **${plannedRepairs}**`,
    `- Actual Tirion-generated patches (\`repair.tirion_applied\` events): **${tirionAppliedPatches}**`,
    `- Verified changed source (\`repair.verified\` events): **${verifiedSources}**`,
    `- Open PRs (\`repair.pr_opened\` events): **${prOpened}**`,
    `- Deferred actions (\`agent.handoff\` with \`action=defer\` — zero automated edits): **${deferredActions}**`,
    `- Authentic Omega execution events (\`agent.handoff\` with \`engine=omega-core\`): **${omegaRuns}**`,
    `- Agent failure count (\`agent.failed\` events): **${failedEvents}**`,
    '',
    '## Cases',
    '',
    ...cases.map((c) => `- **${c.id}** (\`${c.scan}\`): \`${c.finding}\` → \`${c.decision}\` — ${c.reason}`),
    '',
  ];
  atomicWrite(join(opts.outDir, 'summary.md'), summaryLines.join('\n'));

  return parsed.value;
}
