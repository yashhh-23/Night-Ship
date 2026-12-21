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

export async function fetchLiveChecks(opts: FetchChecksOptions): Promise<ReportChecks> {
  const projectKey = opts.sonarProjectKey ?? 'yashhh-23_Night-Ship';
  const main = await fetchSonarMainCheck(projectKey);
  const sonarBoundState = evaluateGateState(main.state, main.sha, opts.expectedSha);

  return {
    main,
    sonar: {
      state: sonarBoundState,
      sha: main.sha,
      url: main.url,
    },
    ci: {
      state: 'unknown',
      sha: null,
      url: opts.repoSlug ? `https://github.com/${opts.repoSlug}/actions` : null,
    },
    preview: {
      state: 'unavailable',
      sha: null,
      url: null,
    },
  };
}
