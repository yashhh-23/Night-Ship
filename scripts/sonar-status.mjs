/**
 * Non-secret SonarQube Cloud status & issue fetcher for Night-Ship.
 * Usage: npm run sonar:status
 * Reads SONAR_TOKEN from process.env or local .env (never prints token values).
 */
import { existsSync, readFileSync } from 'node:fs';

const PROJECT_KEY = process.env.SONAR_PROJECT_KEY || 'yashhh-23_Night-Ship';
const BASE_URL = 'https://sonarcloud.io';

function safeText(value) {
  return String(value ?? '').replaceAll(/[\r\n\t]/g, ' ');
}

function loadToken() {
  if (process.env.SONAR_TOKEN) return process.env.SONAR_TOKEN.trim();
  if (!existsSync('.env')) return '';
  const lines = readFileSync('.env', 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('SONAR_TOKEN')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    if (key !== 'SONAR_TOKEN') continue;
    const rawVal = trimmed.slice(eqIdx + 1).trim();
    if (rawVal) return rawVal.replaceAll(/^['"]|['"]$/g, '');
  }
  return '';
}

const token = loadToken();
const headers = token ? { Authorization: `Bearer ${token}` } : {};

async function fetchJson(path) {
  const res = await fetch(`${BASE_URL}${path}`, { headers });
  if (!res.ok) {
    throw new Error(`SonarCloud HTTP ${res.status} on ${safeText(path)}`);
  }
  return res.json();
}

async function main() {
  const gate = await fetchJson(`/api/qualitygates/project_status?projectKey=${encodeURIComponent(PROJECT_KEY)}`);
  const status = safeText(gate.projectStatus?.status ?? 'UNKNOWN');
  console.log(`=== SonarQube Cloud: ${safeText(PROJECT_KEY)} ===`);
  console.log(`Quality Gate: ${status}`);

  const conditions = gate.projectStatus?.conditions ?? [];
  for (const c of conditions) {
    if (c.status !== 'OK') {
      console.log(`  [FAIL] ${safeText(c.metricKey)}: actual=${safeText(c.actualValue)} threshold=${safeText(c.errorThreshold)}`);
    }
  }

  const analyses = await fetchJson(`/api/project_analyses/search?project=${encodeURIComponent(PROJECT_KEY)}&ps=3`);
  const latest = analyses.analyses?.[0];
  if (latest) {
    console.log(`Latest Analysis: ${safeText(latest.date)} (revision: ${safeText(latest.revision ?? 'n/a')})`);
  }

  const issues = await fetchJson(`/api/issues/search?componentKeys=${encodeURIComponent(PROJECT_KEY)}&resolved=false&ps=20`);
  const list = issues.issues ?? [];
  console.log(`\nOpen Issues: ${Number(issues.total ?? list.length)}`);
  for (const iss of list) {
    const file = safeText(iss.component).replace(`${PROJECT_KEY}:`, '');
    console.log(`  [${safeText(iss.severity)}/${safeText(iss.type)}] ${safeText(iss.rule)} — ${file}:${safeText(iss.line ?? '?')}`);
    console.log(`    ${safeText(iss.message)}`);
  }
}

main().catch((err) => {
  console.error(`[sonar:status] ${safeText(err.message)}`);
  process.exit(1);
});
