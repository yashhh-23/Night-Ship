import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { parseReport as parseContract } from '../contracts/report.ts';
import {
  formatMarkdownSummary,
  parseReport as parseBrowser,
  parseReportJson,
  summarizeReport,
} from './parser.js';
import {
  MAX_REPORT_BYTES,
  deriveChecks,
  deriveCounts,
  deriveMorningDecision,
  evaluateQualification,
  formatDuration,
  formatTimestampPair,
  patchStatusLabel,
  safeApprovedUrl,
} from './deriveView.js';

function loadJson(relPath) {
  return readFileSync(resolve(relPath), 'utf8');
}

function clone(obj) {
  return structuredClone(obj);
}

test('parser matches contracts/report.ts on replay-23-sample', () => {
  const data = JSON.parse(loadJson('runs/replay-23-sample/report.json'));
  const contractRes = parseContract(data);
  const browserRes = parseBrowser(data);
  assert.equal(contractRes.ok, true);
  assert.equal(browserRes.ok, true);
  assert.equal(browserRes.value.cases.length, 4);
  assert.equal(browserRes.value.mode, 'fixture');
  assert.equal(browserRes.value.shift.qualifying, false);
});

test('parser matches contracts/report.ts on drill-demo-01 and detects crash-resume', () => {
  const data = JSON.parse(loadJson('runs/drill-demo-01/report.json'));
  const contractRes = parseContract(data);
  const browserRes = parseBrowser(data);
  assert.equal(contractRes.ok, true);
  assert.equal(browserRes.ok, true);
  const summary = summarizeReport(browserRes.value);
  assert.equal(summary.counts.total, 4);
  assert.equal(summary.counts.regression, 2);
  assert.equal(summary.counts.clean, 2);
  assert.equal(summary.counts.patchedPass, 2);
  assert.equal(summary.resumeVerified, true);
  assert.equal(summary.skippedCases, 4);
});

test('D01: rejects invalid-missing-sha.json identically to contracts/report.ts', () => {
  const raw = loadJson('contracts/fixtures/invalid-missing-sha.json');
  const contractRes = parseContract(JSON.parse(raw));
  const browserRes = parseReportJson(raw);
  assert.equal(contractRes.ok, false);
  assert.equal(browserRes.ok, false);
  assert.equal(browserRes.path, contractRes.path);
  assert.equal(browserRes.error, contractRes.error);
});

test('D01: rejects malformed JSON and unsupported schemaVersion with no fallback', () => {
  const badJson = parseReportJson('{ not valid json');
  assert.equal(badJson.ok, false);
  assert.equal(badJson.path, '$');
  assert.match(badJson.error, /Invalid JSON/);

  const wrongSchema = JSON.parse(loadJson('contracts/fixtures/example-fixture.json'));
  wrongSchema.schemaVersion = 99;
  const schemaRes = parseBrowser(wrongSchema);
  assert.equal(schemaRes.ok, false);
  assert.equal(schemaRes.path, '$.schemaVersion');
  assert.equal(MAX_REPORT_BYTES, 5 * 1024 * 1024);
});

test('D02 & E01: enforces duration boundaries (21599 / 21600 / 23400) and never qualifies fixtures or drills', () => {
  assert.equal(formatDuration(21_599), '5h 59m 59s');
  assert.equal(formatDuration(21_600), '6h 0m 0s');
  assert.equal(formatDuration(23_400), '6h 30m 0s');

  const fixture = JSON.parse(loadJson('contracts/fixtures/example-fixture.json'));
  fixture.shift.elapsedSeconds = 25_000;
  fixture.shift.qualifying = true;
  assert.equal(parseContract(fixture).ok, false);
  assert.equal(parseBrowser(fixture).ok, false);

  const drill = JSON.parse(loadJson('runs/drill-demo-01/report.json'));
  drill.shift.elapsedSeconds = 25_000;
  drill.shift.qualifying = true;
  const drillQual = evaluateQualification(drill);
  assert.equal(drillQual.effectiveQualifying, false);
  assert.equal(drillQual.downgraded, true);

  const shortLive = clone(drill);
  shortLive.mode = 'live';
  shortLive.shift.elapsedSeconds = 21_599;
  shortLive.shift.qualifying = true;
  assert.equal(evaluateQualification(shortLive).effectiveQualifying, false);
  assert.equal(evaluateQualification(shortLive).downgraded, true);

  const goodLive = clone(drill);
  goodLive.mode = 'live';
  goodLive.shift.status = 'complete';
  goodLive.shift.elapsedSeconds = 21_600;
  goodLive.shift.operatorInterventions = 0;
  goodLive.shift.qualifying = true;
  assert.equal(evaluateQualification(goodLive).effectiveQualifying, true);
  assert.equal(evaluateQualification(goodLive).downgraded, false);
});

test('D03: formats timestamps across IST midnight accurately while preserving UTC', () => {
  const start = formatTimestampPair('2026-12-22T14:30:00Z');
  const end = formatTimestampPair('2026-12-22T21:00:00Z');
  assert.match(start.ist, /22 Dec 2026.*20:00:00 IST/);
  assert.match(start.utc, /22 Dec 2026.*14:30:00 UTC/);
  assert.match(end.ist, /23 Dec 2026.*02:30:00 IST/);
  assert.match(end.utc, /22 Dec 2026.*21:00:00 UTC/);
});

test('D04: approved HTTPS host list blocks unsafe, http, private, and unapproved URLs', () => {
  assert.equal(safeApprovedUrl('https://sonarcloud.io/project/overview?id=yashhh-23_Night-Ship').reason, 'ok');
  assert.equal(safeApprovedUrl('https://github.com/yashhh-23/Night-Ship/pull/12').reason, 'ok');
  assert.equal(safeApprovedUrl('https://night-ship-abc.vercel.app/api/probe').reason, 'ok');
  assert.equal(safeApprovedUrl('https://night-ship.netlify.app/.netlify/functions/probe').reason, 'ok');
  assert.equal(safeApprovedUrl('http://github.com/yashhh-23/Night-Ship').reason, 'non-https');
  assert.equal(safeApprovedUrl('javascript:alert(1)').reason, 'non-https');
  assert.equal(safeApprovedUrl('https://127.0.0.1:4173/').reason, 'private-host');
  assert.equal(safeApprovedUrl('https://evil.example/phish').reason, 'unapproved-host');
  assert.equal(safeApprovedUrl(null).reason, 'absent');
});

test('S2 dynamic derivation: changing units from 12 to 37 propagates to Morning Decision headline', () => {
  const data = JSON.parse(loadJson('contracts/fixtures/example-fixture.json'));
  data.cases[0].intent.units = 37;
  data.cases[0].candidate.units = 5;
  const { counts } = deriveCounts(data);
  const checks = deriveChecks(data);
  const decision = deriveMorningDecision(data, checks, counts);
  assert.match(decision.headline, /5 of 37 units/);
});

test('S2 stale-SHA check downgrade: pass from older SHA becomes stale and holds release', () => {
  const data = JSON.parse(loadJson('runs/drill-demo-01/report.json'));
  data.checks.sonar = {
    state: 'pass',
    sha: '1111111111111111111111111111111111111111',
    url: 'https://sonarcloud.io/project/overview?id=yashhh-23_Night-Ship',
  };
  const checks = deriveChecks(data);
  const sonar = checks.find((ch) => ch.key === 'sonar');
  assert.equal(sonar.effectiveState, 'stale');
  const { counts } = deriveCounts(data);
  const decision = deriveMorningDecision(data, checks, counts);
  assert.equal(decision.headline, 'A newer commit exists. Repeat the deployment check.');
});

test('S2 previewRequired hold & null patch wording distinguish awaiting replay vs no patch required', () => {
  const data = JSON.parse(loadJson('contracts/fixtures/example-fixture.json'));
  data.previewRequired = true;
  data.checks.preview = { state: 'unavailable', sha: null, url: null };
  const checks = deriveChecks(data);
  const { counts } = deriveCounts(data);
  const decision = deriveMorningDecision(data, checks, counts);
  assert.match(decision.headline, /Required preview check is not passing/);

  assert.equal(patchStatusLabel({ patch: null, finding: 'regression' }), 'Awaiting replay');
  assert.equal(patchStatusLabel({ patch: null, finding: 'clean' }), 'No patch required');
});

test('parser rejects duplicate case IDs and formatMarkdownSummary includes all checks', () => {
  const data = JSON.parse(loadJson('runs/drill-demo-01/report.json'));
  const dup = clone(data);
  dup.cases.push({ ...dup.cases[0] });
  assert.equal(parseContract(dup).ok, false);
  assert.equal(parseBrowser(dup).ok, false);

  const md = formatMarkdownSummary(data);
  assert.match(md, /# Night-Ship Morning Report — `drill-demo-01`/);
  assert.match(md, /\*\*Crash-resume:\*\* verified \(4 skipped/);
  assert.match(md, /\*\*main:\*\* `unknown`/);
  assert.match(md, /\*\*sonar:\*\* `pending`/);
  assert.match(md, /\*\*ci:\*\* `pending`/);
  assert.match(md, /\*\*preview:\*\* `unavailable`/);
});

test('parser matches contracts/report.ts across invalid shift, repo, trial, check, link, and event fields', () => {
  const base = JSON.parse(loadJson('contracts/fixtures/example-fixture.json'));
  const mutations = [
    (d) => { d.mode = 'bogus'; },
    (d) => { d.shift.status = 'paused'; },
    (d) => { d.shift.startedAt = 'not-a-date'; },
    (d) => { d.shift.endedAt = 'bad'; },
    (d) => { d.shift.elapsedSeconds = -1; },
    (d) => { d.repo.patchSha = '1234'; },
    (d) => { d.cases[0].scan = 'unknown'; },
    (d) => { d.cases[0].intent.units = -5; },
    (d) => { d.cases[0].candidate.outcome = 'maybe'; },
    (d) => { d.cases[0].replay = [123]; },
    (d) => { d.checks.sonar.state = 'green'; },
    (d) => { d.previewRequired = 'yes'; },
    (d) => { d.links.pr = 42; },
    (d) => { d.events[0].seq = 0; },
    (d) => { d.events[0].detail = null; },
  ];

  for (const mutate of mutations) {
    const sample = clone(base);
    mutate(sample);
    const cRes = parseContract(sample);
    const bRes = parseBrowser(sample);
    assert.equal(bRes.ok, false);
    assert.equal(cRes.ok, false);
    assert.equal(bRes.path, cRes.path);
    assert.equal(bRes.error, cRes.error);
  }
});
