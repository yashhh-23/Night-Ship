/**
 * Pure display-model derivation for Night-Ship Morning Report (browser-safe, zero deps).
 * Enforces PRD §4, §5 (S1/S2), and §7 (D01–D06, E01) invariants:
 * - Never upgrades contradictory data; only downgrades to hold/stale with explicit reason.
 * - Preserves 0 distinctly from null/missing.
 * - Formats timestamps in both IST (Asia/Kolkata) and UTC.
 * - Restricts external links strictly to approved HTTPS hosts.
 */

export const MAX_REPORT_BYTES = 5 * 1024 * 1024; // 5 MiB cap (PRD S2 rule 6)
export const MIN_QUALIFYING_SECONDS = 21_600; // 6 hours (PRD E01)

const APPROVED_EXACT_HOSTS = new Set([
  'github.com',
  'sonarcloud.io',
  'youtu.be',
  'youtube.com',
  'www.youtube.com',
  'loom.com',
  'www.loom.com',
]);

const APPROVED_HOST_SUFFIXES = [
  '.vercel.app',
  '.netlify.app',
];

const IST_FORMATTER = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  year: 'numeric',
  month: 'short',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

const UTC_FORMATTER = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  year: 'numeric',
  month: 'short',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

/**
 * Validate an external URL against the approved HTTPS host list.
 * Rejects http:, javascript:, data:, private/loopback IPs, malformed, and unapproved hosts.
 */
export function safeApprovedUrl(value) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    return { href: null, reason: 'absent' };
  }
  let parsed;
  try {
    parsed = new URL(value.trim());
  } catch {
    return { href: null, reason: 'malformed' };
  }
  if (parsed.protocol !== 'https:') {
    return { href: null, reason: 'non-https' };
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host)
  ) {
    return { href: null, reason: 'private-host' };
  }
  const allowed =
    APPROVED_EXACT_HOSTS.has(host) ||
    APPROVED_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix));
  if (!allowed) {
    return { href: null, reason: 'unapproved-host' };
  }
  return { href: parsed.href, reason: 'ok' };
}

/**
 * Format duration strictly from measured elapsedSeconds (never browser clock).
 * Verifies 21599 -> 5h 59m 59s, 21600 -> 6h 0m 0s, 23400 -> 6h 30m 0s.
 */
export function formatDuration(seconds) {
  const safe = Number.isFinite(seconds) && seconds >= 0 ? Math.floor(seconds) : 0;
  if (safe < 60) return `${safe}s`;
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  if (h > 0) return `${h}h ${m}m ${s}s`;
  return `${m}m ${s}s`;
}

/**
 * Format an ISO-8601 timestamp explicitly in IST (Asia/Kolkata) and UTC.
 */
export function formatTimestampPair(iso) {
  if (!iso) return { ist: '—', utc: '—' };
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return { ist: String(iso), utc: String(iso) };
  return {
    ist: `${IST_FORMATTER.format(date)} IST`,
    utc: `${UTC_FORMATTER.format(date)} UTC`,
  };
}

/**
 * Evaluate qualification conservatively: boolean is necessary, never sufficient.
 * May downgrade contradictory data to not-qualifying, never upgrade.
 */
export function evaluateQualification(report) {
  const reasons = [];
  if (report.mode !== 'live') {
    reasons.push(`mode is "${report.mode}" (only "live" can qualify)`);
  }
  if (report.shift.status !== 'complete') {
    reasons.push(`shift status is "${report.shift.status}"`);
  }
  if (report.shift.elapsedSeconds < MIN_QUALIFYING_SECONDS) {
    reasons.push(`elapsed ${formatDuration(report.shift.elapsedSeconds)} < 6h 0m 0s`);
  }
  if (report.shift.operatorInterventions > 0) {
    reasons.push(`${report.shift.operatorInterventions} operator intervention(s) recorded`);
  }

  const reported = report.shift.qualifying;
  if (reported && reasons.length > 0) {
    return {
      effectiveQualifying: false,
      reportedQualifying: true,
      downgraded: true,
      label: 'downgraded — not qualifying',
      detail: `Reported qualifying by audit, but downgraded: ${reasons.join('; ')}.`,
    };
  }
  if (reported && reasons.length === 0) {
    return {
      effectiveQualifying: true,
      reportedQualifying: true,
      downgraded: false,
      label: 'qualifying (reported by audit)',
      detail: `Audit reported qualifying live shift (${formatDuration(report.shift.elapsedSeconds)}, 0 interventions).`,
    };
  }
  return {
    effectiveQualifying: false,
    reportedQualifying: false,
    downgraded: false,
    label: 'not qualifying (reported by audit)',
    detail: reasons.length > 0 ? reasons.join('; ') : 'Marked not qualifying by audit.',
  };
}

/**
 * Derive effective check states bound to the exact revision SHA.
 * Marks a green/red check from a different SHA as "stale" (never upgrades).
 */
export function deriveChecks(report) {
  const expectedRevisionSha = report.repo.patchSha ?? report.repo.candidateSha;
  const meta = {
    main: {
      label: 'checks.main',
      role: 'SonarQube Cloud quality gate on main (as recorded)',
      scope: 'Repository main branch',
      expectedSha: null,
    },
    sonar: {
      label: 'checks.sonar',
      role: 'SonarQube Cloud check on candidate/patch PR (as recorded)',
      scope: report.repo.patchSha ? 'Bound to patchSha' : 'Bound to candidateSha',
      expectedSha: expectedRevisionSha,
    },
    ci: {
      label: 'checks.ci',
      role: 'CI status for candidate/patch SHA (as recorded)',
      scope: report.repo.patchSha ? 'Bound to patchSha' : 'Bound to candidateSha',
      expectedSha: expectedRevisionSha,
    },
    preview: {
      label: 'checks.preview',
      role: `Deployed handler — ephemeral store (required: ${report.previewRequired})`,
      scope: 'Deployed handler (separate from local persisted record)',
      expectedSha: expectedRevisionSha,
    },
  };

  return ['main', 'sonar', 'ci', 'preview'].map((key) => {
    const raw = report.checks[key];
    const info = meta[key];
    let effectiveState = raw.state;
    let staleNote = null;

    if (
      info.expectedSha &&
      (raw.state === 'pass' || raw.state === 'fail') &&
      (!raw.sha || raw.sha.toLowerCase() !== info.expectedSha.toLowerCase())
    ) {
      effectiveState = 'stale';
      staleNote = 'A newer commit exists. Repeat this check for the active revision.';
    }

    const link = safeApprovedUrl(raw.url);
    return {
      key,
      label: info.label,
      role: info.role,
      scope: info.scope,
      reportedState: raw.state,
      effectiveState,
      staleNote,
      sha: raw.sha,
      expectedSha: info.expectedSha,
      url: link.href,
      urlReason: link.reason,
      required: key === 'preview' ? report.previewRequired : key !== 'main',
    };
  });
}

/**
 * Derive counts cleanly without conflating overlapping subsets (e.g., repaired regressions).
 */
export function deriveCounts(report) {
  const counts = {
    total: report.cases.length,
    clean: 0,
    regression: 0,
    baseline_failure: 0,
    inconclusive: 0,
    policy_review: 0,
    clear: 0,
    hold: 0,
    ready: 0,
    review: 0,
    patchedPass: 0,
    awaitingPatch: 0,
  };

  for (const c of report.cases) {
    if (c.finding in counts) counts[c.finding] += 1;
    if (c.decision in counts) counts[c.decision] += 1;
    if (c.patch && c.patch.outcome === 'pass') counts.patchedPass += 1;
    if (c.finding === 'regression' && !c.patch) counts.awaitingPatch += 1;
  }

  const resumedEvents = report.events.filter((ev) => ev.kind === 'worker.resumed');
  const skippedCases = resumedEvents.filter((ev) => ev.detail.toLowerCase().includes('skipped')).length;
  return {
    counts,
    resumeVerified: resumedEvents.length > 0,
    resumedEventCount: resumedEvents.length,
    skippedCases,
  };
}

/**
 * Return plain-English patch status text for a case without inventing results.
 */
export function patchStatusLabel(c) {
  if (c.patch) {
    return `${c.patch.outcome}`;
  }
  if (c.finding === 'clean') return 'No patch required';
  return 'Awaiting replay';
}

/**
 * Generate the Morning Decision headline + actionable next step strictly from report facts.
 * Never claims "safe for production" or "all customers protected".
 */
export function deriveMorningDecision(report, checks, counts) {
  if (report.shift.status === 'interrupted') {
    const lastEvent = report.events.length > 0 ? report.events[report.events.length - 1] : null;
    return {
      tone: 'warn',
      headline: 'Run interrupted. Last recorded step available below.',
      action: lastEvent
        ? `Last event seq ${lastEvent.seq} (${lastEvent.kind}) by ${lastEvent.actor}. Resume from checkpoint before making a release decision.`
        : 'Resume the worker from its checkpoint before making a release decision.',
    };
  }

  const staleChecks = checks.filter((ch) => ch.effectiveState === 'stale');
  if (staleChecks.length > 0) {
    return {
      tone: 'warn',
      headline: 'A newer commit exists. Repeat the deployment check.',
      action: `Stale check(s) for active SHA: ${staleChecks.map((ch) => ch.label).join(', ')}. Do not release on prior commit results.`,
    };
  }

  if (report.previewRequired) {
    const preview = checks.find((ch) => ch.key === 'preview');
    if (preview && preview.effectiveState !== 'pass') {
      return {
        tone: 'hold',
        headline: 'Required preview check is not passing. Hold for verification.',
        action: `checks.preview is "${preview.effectiveState}" (deployed handler scope). Re-run preview bound to the active SHA.`,
      };
    }
  }

  if (counts.total === 0) {
    return {
      tone: 'neutral',
      headline: 'No replay cases recorded in this snapshot.',
      action: 'Run the replay suite and import the exported report.json.',
    };
  }

  const firstMismatch = report.cases.find(
    (c) =>
      c.finding === 'regression' &&
      c.candidate &&
      typeof c.intent.units === 'number' &&
      typeof c.candidate.units === 'number' &&
      c.candidate.units !== c.intent.units,
  );

  if (counts.regression > 0) {
    const missingRequired = checks.filter(
      (ch) => ch.required && ch.effectiveState !== 'pass',
    );
    if (missingRequired.length === 0 && report.repo.patchSha && counts.awaitingPatch === 0) {
      return {
        tone: 'pass',
        headline: 'Review the compatibility patch. All required checks passed for this revision.',
        action: `${counts.regression} regression(s) found; ${counts.patchedPass} local patch replay(s) passed for ${report.repo.patchSha.slice(0, 7)}.`,
      };
    }
    if (firstMismatch && firstMismatch.scan === 'legacy') {
      return {
        tone: 'hold',
        headline: `Review the delivery quantity. The candidate stored ${firstMismatch.candidate.units} of ${firstMismatch.intent.units} units.`,
        action:
          missingRequired.length > 0
            ? `${counts.regression} regression(s) recorded (${counts.patchedPass} local patch pass). Hold until ${missingRequired.map((ch) => ch.label).join(', ')} pass on the active SHA.`
            : `Inspect ${firstMismatch.id} and confirm the patch PR before approving.`,
      };
    }
    if (firstMismatch && firstMismatch.scan === 'conflict') {
      return {
        tone: 'hold',
        headline: 'Decide how to handle conflicting quantities. The operation was held.',
        action: `Inspect ${firstMismatch.id} and verify rejection policy before approving.`,
      };
    }
    return {
      tone: 'hold',
      headline: `${counts.regression} regression${counts.regression === 1 ? '' : 's'} confirmed and held for checks.`,
      action:
        missingRequired.length > 0
          ? `Awaiting ${missingRequired.map((ch) => ch.label).join(', ')} for the active revision.`
          : 'Inspect each held case below.',
    };
  }

  return {
    tone: 'pass',
    headline: 'No regression found in the completed scenarios.',
    action: `${counts.clean} of ${counts.total} tested case(s) clean for ruleset ${report.repo.rulesVersion}.`,
  };
}

/**
 * Derive a single plain-English sentence for a specific case's evidence strip.
 */
export function deriveCaseStripHeadline(c) {
  if (c.finding === 'regression') {
    if (c.scan === 'conflict') {
      return `Conflicting payload accepted (expected ${c.intent.units} units / ${c.intent.effects} effects; candidate stored ${c.candidate?.units ?? 'null'} units / ${c.candidate?.effects ?? 'null'} effects).`;
    }
    return `Candidate stored ${c.candidate?.units ?? 'null'} of ${c.intent.units} intended units.`;
  }
  if (c.finding === 'clean') {
    return `Preserved ${c.intent.units} units with ${c.candidate?.effects ?? '—'} effect(s).`;
  }
  return c.reason;
}
