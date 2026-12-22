import fs from 'fs';
import path from 'path';

function readEnvVar(key: string): string | undefined {
  if (process.env[key]) {
    return process.env[key];
  }
  try {
    const dotEnvPath = path.resolve(process.cwd(), '.env');
    if (fs.existsSync(dotEnvPath)) {
      const content = fs.readFileSync(dotEnvPath, 'utf8');
      for (const line of content.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (trimmed.startsWith('#') || !trimmed.includes('=')) continue;
        const eqIdx = trimmed.indexOf('=');
        const k = trimmed.slice(0, eqIdx).trim();
        let v = trimmed.slice(eqIdx + 1).trim();
        if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith('\'') && v.endsWith('\''))) {
          v = v.slice(1, -1);
        }
        if (k === key) {
          return v;
        }
      }
    }
  } catch {}
  return undefined;
}

export async function findOpenRepairPr(repoSlug: string, headBranch: string, tokenOverride?: string): Promise<{ ok: boolean; prNumber?: number; reason?: string }> {
  const token = tokenOverride !== undefined ? tokenOverride : readEnvVar('GITHUB_TOKEN');
  if (!token) {
    return { ok: false, reason: 'GITHUB_TOKEN is missing' };
  }

  try {
    const res = await fetch(`https://api.github.com/repos/${repoSlug}/pulls?state=open`, {
      headers: {
        'Authorization': `token ${token}`,
        'User-Agent': 'night-ship-repair-pipeline',
        'Accept': 'application/vnd.github.v3+json',
      },
    });

    if (!res.ok) {
      return { ok: false, reason: `GitHub API error: ${res.status} ${res.statusText}` };
    }

    const prs: any[] = await res.json();
    const owner = repoSlug.split('/')[0];
    const found = prs.find(pr => pr.head?.ref === headBranch || pr.head?.label === `${owner}:${headBranch}`);
    if (found) {
      return { ok: true, prNumber: found.number };
    }
    return { ok: true, prNumber: undefined };
  } catch (err: any) {
    return { ok: false, reason: err.message };
  }
}

export async function createDraftRepairPr({
  repoSlug,
  baseBranch,
  headBranch,
  title,
  body,
  token: tokenOverride,
}: {
  repoSlug: string;
  baseBranch: string;
  headBranch: string;
  title: string;
  body: string;
  token?: string;
}): Promise<{ ok: boolean; pr?: { number: number; url: string; headSha: string; existing?: boolean }; prNumber?: number; reason?: string }> {
  const token = tokenOverride !== undefined ? tokenOverride : readEnvVar('GITHUB_TOKEN');
  if (!token) {
    return { ok: false, reason: 'GITHUB_TOKEN is missing' };
  }

  const existing = await findOpenRepairPr(repoSlug, headBranch, token);
  if (!existing.ok) {
    return { ok: false, reason: existing.reason };
  }
  if (existing.prNumber) {
    return {
      ok: true,
      prNumber: existing.prNumber,
      pr: {
        number: existing.prNumber,
        url: `https://github.com/${repoSlug}/pull/${existing.prNumber}`,
        headSha: '',
        existing: true,
      },
    };
  }

  try {
    const res = await fetch(`https://api.github.com/repos/${repoSlug}/pulls`, {
      method: 'POST',
      headers: {
        'Authorization': `token ${token}`,
        'User-Agent': 'night-ship-repair-pipeline',
        'Accept': 'application/vnd.github.v3+json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        title,
        body,
        head: headBranch,
        base: baseBranch,
        draft: true,
      }),
    });

    if (!res.ok) {
      const errText = await res.text();
      return { ok: false, reason: `GitHub API error: ${res.status} ${errText}` };
    }

    const pr = await res.json();
    return {
      ok: true,
      prNumber: pr.number,
      pr: {
        number: pr.number,
        url: pr.html_url,
        headSha: pr.head?.sha ?? '',
      },
    };
  } catch (err: any) {
    return { ok: false, reason: err.message };
  }
}
