import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { parseReport as parseContract } from '../contracts/report.ts';
import {
  formatMarkdownSummary,
  parseReport as parseBrowser,
  parseReportJson,
  safeExternalUrl,
  summarizeReport,
} from './parser.js';

function loadJson(relPath) {
  return readFileSync(resolve(relPath), 'utf8');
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

test('parser rejects invalid-missing-sha.json identically to contracts/report.ts', () => {
  const raw = loadJson('contracts/fixtures/invalid-missing-sha.json');
  const data = JSON.parse(raw);
  const contractRes = parseContract(data);
  const browserRes = parseReportJson(raw);
  assert.equal(contractRes.ok, false);
  assert.equal(browserRes.ok, false);
  assert.equal(browserRes.path, contractRes.path);
  assert.equal(browserRes.error, contractRes.error);
});

test('parser rejects malformed JSON with no fallback', () => {
  const res = parseReportJson('{ not valid json');
  assert.equal(res.ok, false);
  assert.equal(res.path, '$');
  assert.match(res.error, /Invalid JSON/);
});

test('parser rejects fixture marked qualifying: true', () => {
  const data = JSON.parse(loadJson('contracts/fixtures/example-fixture.json'));
  data.shift.qualifying = true;
  const contractRes = parseContract(data);
  const browserRes = parseBrowser(data);
  assert.equal(contractRes.ok, false);
  assert.equal(browserRes.ok, false);
  assert.equal(browserRes.path, '$.shift.qualifying');
});

test('parser rejects duplicate case IDs', () => {
  const data = JSON.parse(loadJson('runs/replay-23-sample/report.json'));
  data.cases.push({ ...data.cases[0] });
  const contractRes = parseContract(data);
  const browserRes = parseBrowser(data);
  assert.equal(contractRes.ok, false);
  assert.equal(browserRes.ok, false);
  assert.match(browserRes.error, /Duplicate case id/);
});

test('safeExternalUrl allows only http/https links', () => {
  assert.equal(safeExternalUrl('https://sonarcloud.io/project/overview?id=x'), 'https://sonarcloud.io/project/overview?id=x');
  assert.equal(safeExternalUrl('http://127.0.0.1:4173'), 'http://127.0.0.1:4173/');
  assert.equal(safeExternalUrl('javascript:alert(1)'), null);
  assert.equal(safeExternalUrl('data:text/html,<script>alert(1)</script>'), null);
  assert.equal(safeExternalUrl(null), null);
});

test('formatMarkdownSummary includes checks, SHAs, and crash-resume signal', () => {
  const data = JSON.parse(loadJson('runs/drill-demo-01/report.json'));
  const md = formatMarkdownSummary(data);
  assert.match(md, /# Night-Ship Morning Report — `drill-demo-01`/);
  assert.match(md, /\*\*Crash-resume:\*\* verified \(4 skipped/);
  assert.match(md, /\*\*main:\*\* `unknown`/);
  assert.match(md, /\*\*sonar:\*\* `pending`/);
  assert.match(md, /\*\*ci:\*\* `pending`/);
  assert.match(md, /\*\*preview:\*\* `unavailable`/);
  assert.match(md, /case-legacy-01/);
});
