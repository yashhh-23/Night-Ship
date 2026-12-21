/**
 * Non-secret SonarQube Cloud status & issue fetcher for Night-Ship.
 * Usage: npm run sonar:status
 * Reads SONAR_TOKEN from process.env or local .env (never prints token values).
 */
import { existsSync, readFileSync } from 'node:fs';

const PROJECT_KEY = process.env.SONAR_PROJECT_KEY || 'yashhh-23_Night-Ship';
const BASE_URL = 'https://sonarcloud.io';

function loadToken() {
  if (process.env.SONAR_TOKEN) return process.env.SONAR_TOKEN.trim();
  if (!existsSync('.env')) return '';
  const lines = readFileSync('.env', 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const match = /^\s*SONAR_TOKEN\s*=\s*(.+?)\s*$/.exec(line);
    if (match && match[1]) return match[1].replace(/^['"]|['"]$/g, '');
  }
  return '';
}

const token = loadToken();
const headers = token ? { Authorization: `Bearer ${token}` } : {};

async function fetchJson(path) {
  const res = await fetch(`${BASE_URL}${path}`, { headers });
  if (!res.ok) {
    throw new Error(`SonarCloud HTTP ${res.status} on ${path}`);
  }
  return res.json();
}

async function main() {
  const gate = await fetchJson(`/api/qualitygates/project_status?projectKey=${encodeURIComponent(PROJECT_KEY)}`);
  const status = gate.projectStatus?.status ?? 'UNKNOWN';
  console.log(`=== SonarQube Cloud: ${PROJECT_KEY} ===`);
  console.log(`Quality Gate: ${status}`);

  const conditions = gate.projectStatus?.conditions ?? [];
  for (const c of conditions) {
    if (c.status !== 'OK') {
      console.log(`  [FAIL] ${c.metricKey}: actual=${c.actualValue} threshold=${c.errorThreshold}`);
    }
  }

  const analyses = await fetchJson(`/api/project_analyses/search?project=${encodeURIComponent(PROJECT_KEY)}&ps=3`);
  const latest = analyses.analyses?.[0];
  if (latest) {
    console.log(`Latest Analysis: ${latest.date} (revision: ${latest.revision ?? 'n/a'})`);
  }

  const issues = await fetchJson(`/api/issues/search?componentKeys=${encodeURIComponent(PROJECT_KEY)}&resolved=false&ps=20`);
  const list = issues.issues ?? [];
  console.log(`\nOpen Issues: ${issues.total ?? list.length}`);
  for (const iss of list) {
    const file = (iss.component ?? '').replace(`${PROJECT_KEY}:`, '');
    console.log(`  [${iss.severity}/${iss.type}] ${iss.rule} — ${file}:${iss.line ?? '?'}`);
    console.log(`    ${iss.message}`);
  }
}

main().catch((err) => {
  console.error(`[sonar:status] ${err.message}`);
  process.exit(1);
});
