/**
 * Authoritative SonarQube Cloud & GitHub check reader for Night-Ship (Y4).
 * Reads tokens from process.env or local `.env` without ever printing secret values.
 */
import { existsSync, readFileSync } from 'node:fs';
import type { CheckResult, CheckState, ReportChecks } from '../../contracts/report.ts';

function readEnvVar(name: string): string {
  if (process.env[name]) return process.env[name]!.trim();
  if (!existsSync('.env')) return '';
  const lines = readFileSync('.env', 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    if (trimmed.slice(0, eqIdx).trim() !== name) continue;
    const rawVal = trimmed.slice(eqIdx + 1).trim();
    if (rawVal) return rawVal.replaceAll(/^['"]|['"]$/g, '');
  }
  return '';
}

export interface FetchChecksOptions {
  repoSlug?: string;
  sonarProjectKey?: string;
  expectedSha: string;
  prNumber?: number;
}

function bindShaState(rawState: CheckState, actualSha: string | null, expectedSha: string): CheckState {
  if (rawState === 'pass' || rawState === 'fail') {
    if (!actualSha || actualSha.toLowerCase() !== expectedSha.toLowerCase()) {
      return 'stale';
    }
  }
  return rawState;
}

/**
 * Pure check-binding helper (unit-testable offline).
 * Never lets a green check from an older commit mark a newer commit ready.
 */
export function evaluateGateState(
  rawState: CheckState,
  actualSha: string | null,
  expectedSha: string,
): CheckResult['state'] {
  return bindShaState(rawState, actualSha, expectedSha);
}

export async function fetchSonarMainCheck(projectKey = 'yashhh-23_Night-Ship'): Promise<CheckResult> {
  const token = readEnvVar('SONAR_TOKEN');
  const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
  const projectUrl = `https://sonarcloud.io/project/overview?id=${encodeURIComponent(projectKey)}`;

  try {
    const [gateRes, analysisRes] = await Promise.all([
      fetch(`https://sonarcloud.io/api/qualitygates/project_status?projectKey=${encodeURIComponent(projectKey)}`, { headers }),
      fetch(`https://sonarcloud.io/api/project_analyses/search?project=${encodeURIComponent(projectKey)}&ps=1`, { headers }),
    ]);
    if (!gateRes.ok) {
      return { state: 'unknown', sha: null, url: projectUrl };
    }
    const gateData = (await gateRes.json()) as { projectStatus?: { status?: string } };
    const status = gateData.projectStatus?.status;
    let sha: string | null = null;
    if (analysisRes.ok) {
      const aData = (await analysisRes.json()) as { analyses?: Array<{ revision?: string }> };
      sha = aData.analyses?.[0]?.revision ?? null;
    }
    const state: CheckState = status === 'OK' ? 'pass' : status === 'ERROR' ? 'fail' : 'pending';
    return { state, sha, url: projectUrl };
  } catch {
    return { state: 'unavailable', sha: null, url: projectUrl };
  }
}

export function summarizeGitHubCheckRuns(
  checkRuns: Array<{ name?: string; status?: string; conclusion?: string | null; head_sha?: string; html_url?: string | null }>,
  expectedSha: string,
  fallbackUrl: string | null,
): CheckResult {
  if (!checkRuns || checkRuns.length === 0) {
    return { state: 'unknown', sha: null, url: fallbackUrl };
  }
  const matching = checkRuns.filter(
    (run) => run.head_sha && run.head_sha.toLowerCase() === expectedSha.toLowerCase(),
  );
  if (matching.length === 0) {
    const firstSha = checkRuns[0]?.head_sha ?? null;
    return { state: 'stale', sha: firstSha, url: fallbackUrl };
  }
  const firstMatchUrl = matching[0]?.html_url ?? fallbackUrl;
  for (const run of matching) {
    if (run.status !== 'completed') {
      return { state: 'pending', sha: expectedSha, url: run.html_url ?? firstMatchUrl };
    }
    const conclusion = run.conclusion;
    if (conclusion !== 'success' && conclusion !== 'neutral' && conclusion !== 'skipped') {
      return { state: 'fail', sha: expectedSha, url: run.html_url ?? firstMatchUrl };
    }
  }
  return { state: 'pass', sha: expectedSha, url: firstMatchUrl };
}

export function summarizeSonarPullRequest(
  pullRequests: Array<{ key?: string; status?: { qualityGateStatus?: string }; commit?: { sha?: string }; url?: string }>,
  prNumber: number | string,
  expectedSha: string,
  projectUrl: string,
): CheckResult {
  if (!pullRequests || pullRequests.length === 0) {
    return { state: 'unknown', sha: null, url: projectUrl };
  }
  const target = pullRequests.find((pr) => String(pr.key) === String(prNumber));
  if (!target) {
    return { state: 'unknown', sha: null, url: projectUrl };
  }
  const rawQG = target.status?.qualityGateStatus;
  const rawState: CheckState = rawQG === 'OK' ? 'pass' : rawQG === 'ERROR' ? 'fail' : 'pending';
  const prSha = target.commit?.sha ?? null;
  const boundState = evaluateGateState(rawState, prSha, expectedSha);
  const url = target.url ?? projectUrl;
  return { state: boundState, sha: prSha, url };
}

export async function fetchSonarPrCheck(
  projectKey: string,
  prNumber: number | string | undefined,
  expectedSha: string,
): Promise<CheckResult> {
  const projectUrl = `https://sonarcloud.io/project/overview?id=${encodeURIComponent(projectKey)}`;
  if (!prNumber) {
    return { state: 'unknown', sha: null, url: projectUrl };
  }
  const token = readEnvVar('SONAR_TOKEN');
  const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
  const url = `https://sonarcloud.io/api/project_pull_requests/list?project=${encodeURIComponent(projectKey)}`;

  try {
    const res = await fetch(url, { headers });
    if (!res.ok) {
      return { state: 'unknown', sha: null, url: projectUrl };
    }
    const data = (await res.json()) as { pullRequests?: Array<{ key?: string; status?: { qualityGateStatus?: string }; commit?: { sha?: string }; url?: string }> };
    return summarizeSonarPullRequest(data.pullRequests ?? [], prNumber, expectedSha, projectUrl);
  } catch {
    return { state: 'unavailable', sha: null, url: projectUrl };
  }
}

export async function fetchGitHubActionsCheck(repoSlug: string, expectedSha: string): Promise<CheckResult> {
  const actionsUrl = `https://github.com/${repoSlug}/actions`;
  const isValidSlug = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repoSlug);
  const isValidSha = /^[a-fA-F0-9]{40}$/.test(expectedSha);
  if (!isValidSlug || !isValidSha) {
    return { state: 'unknown', sha: null, url: null };
  }
  const token = readEnvVar('GITHUB_TOKEN');
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'Night-Ship',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
  const url = `https://api.github.com/repos/${repoSlug}/commits/${expectedSha}/check-runs`;

  try {
    const res = await fetch(url, { headers });
    if (!res.ok) {
      return { state: 'unknown', sha: null, url: actionsUrl };
    }
    const data = (await res.json()) as { check_runs?: Array<{ name?: string; status?: string; conclusion?: string | null; head_sha?: string; html_url?: string | null }> };
    return summarizeGitHubCheckRuns(data.check_runs ?? [], expectedSha, actionsUrl);
  } catch {
    return { state: 'unavailable', sha: null, url: actionsUrl };
  }
}

export async function fetchLiveChecks(opts: FetchChecksOptions): Promise<ReportChecks> {
  const projectKey = opts.sonarProjectKey ?? 'yashhh-23_Night-Ship';
  const main = await fetchSonarMainCheck(projectKey);
  const sonar = opts.prNumber !== undefined
    ? await fetchSonarPrCheck(projectKey, opts.prNumber, opts.expectedSha)
    : { state: 'unknown' as CheckState, sha: null, url: `https://sonarcloud.io/project/overview?id=${encodeURIComponent(projectKey)}` };

  const ci = opts.repoSlug
    ? await fetchGitHubActionsCheck(opts.repoSlug, opts.expectedSha)
    : { state: 'unknown' as CheckState, sha: null, url: null };

  return {
    main,
    sonar,
    ci,
    preview: {
      state: 'unavailable',
      sha: null,
      url: null,
    },
  };
}
