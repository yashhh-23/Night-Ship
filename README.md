# Night-Ship

**Release compatibility tester for offline-saved operations replayed after deployment.**

Built for the **WeMakeDevs Night Shift Hackathon** (December 2026) — designed to run overnight shifts that catch silent legacy-payload regressions before morning deploys go sideways, then hand reviewers a calm, verifiable **Morning Report**.

## AI Tools Used

- **Tirion** — primary coding agent used to build the synthetic delivery domain (`sample/domain/`) and bounded repair workflow.
- **Omega** (`@future-agi/omega-*`) — multi-agent runtime orchestrating **Planner → Investigator → Verifier** handoffs across durable SQLite checkpoints.
- **SonarQube Cloud** — continuous quality gate and security scanning (including `S4036` fixes in `src/replay/runner.ts` and the Tirion adapter via explicit `TIRION_BIN`).
- **Antigravity** — used for Sahil's `web/` Morning Report reader, parser parity tests, and README narrative.

## Team & Ownership

- **Yash (80%):** Root scripts, lockfile, CI, `contracts/`, `sample/`, `src/` (Omega workflows, SQLite replay engine, Tirion repair & GitHub/Sonar integrations), and sanitized `runs/` evidence.
- **Sahil (20%):** `web/` read-only Morning Report reader & parser parity tests, `README.md` narrative, ≤3-minute demo video, and final submission + Tirion/Omega feedback forms.

## Prerequisites

- **Node.js** `>=22.18.0` (verified on `v24.18.0`)
- **npm**
- **Git**
- Optional for live agent shifts only: **Omega CLI** (`@future-agi/omega`), **Tirion CLI** (`tirioncode.com`), and local `.env` credentials.

> You do **not** need API keys, `.env`, Omega, or Tirion to install dependencies, run tests, audit exported runs, or open the Morning Report UI.

## Quick Start & Reviewer Replay

```powershell
# 1. Install dependencies
npm install

# 2. Verify local environment (never prints secret values)
npm run doctor

# 3. Run the core test suite (15/15 passing)
npm test

# 4. Run Morning Report parser parity & safety tests (8/8 passing)
node --test web/report-reader.test.mjs

# 5. Audit the sanitized crash-resume drill export
npm run audit -- --shift drill-demo-01
```

### Pull-the-Plug Crash-Resume Drill

```powershell
# Start a slow drill (prints its PID and checkpoint progress)
npm run drill -- --shift my-drill-01

# Interrupt mid-run with Ctrl+C, then resume without repeating completed cases
npm run resume -- --shift my-drill-01

# Audit sequence monotonicity, qualification rules, and secret patterns
npm run audit -- --shift my-drill-01
```

### Open the Morning Report Reader (`web/`)

The **Night-Ship Morning Report** reader is a zero-dependency, read-only, offline-first browser app (`web/`):

```powershell
node web/serve.mjs
```

Then open `http://127.0.0.1:4173` and import (drag-and-drop, file picker, or paste JSON) any exported report:

- `runs/drill-demo-01/report.json` — crash-resume drill (`mode: "drill"`, 4 cases, 2 regressions, `qualifying: false`)
- `runs/replay-23-sample/report.json` — deterministic replay (`mode: "fixture"`, 4 cases, 2 regressions, `qualifying: false`)
- `contracts/fixtures/invalid-missing-sha.json` — negative fixture that verifies strict schema rejection with **no fixture fallback**

## Check Field Mapping

| Field | Meaning |
|---|---|
| `checks.main` | SonarQube Cloud quality gate on `main` (independent of patch checks) |
| `checks.sonar` | SonarQube Cloud check on the current candidate/patch PR |
| `checks.ci` | CI status for the candidate/patch SHA |
| `checks.preview` | Optional deployed preview probe bound to the exact SHA |

## Security & Privacy Guarantees

- All `report.json` parsing happens locally in the browser — **no backend, no uploads, no external requests**.
- Invalid JSON or schema mismatches clear any previously loaded report and surface the exact error and schema path (`role="alert"`) with **zero fixture fallback**.
- Untrusted report strings are rendered via safe DOM text nodes (`textContent`), and external links allow only `http:` / `https:` URLs.
- Fixtures and drills can never be marked `qualifying: true` (enforced by both `contracts/report.ts` and `web/parser.js`).

## Repository Structure

| Path | Owner | Purpose |
|---|---|---|
| `contracts/report.ts` | Yash | Shared schema v1 runtime parser and TypeScript types (zero deps) |
| `contracts/fixtures/` | Yash | Valid and invalid labeled fixtures for parser and UI tests |
| `sample/` | Yash | Synthetic delivery app (`domain/`, `server/`) and tests |
| `src/` | Yash | Omega agents, SQLite durable ledger, replay runner, Sonar/Tirion adapters |
| `runs/<shiftId>/` | Yash | Public, reviewed, sanitized run exports (`report.json`, `events.jsonl`, `summary.md`) |
| `web/` | Sahil | Zero-dep read-only Morning Report reader, preview server, and parity tests |
| `scripts/doctor.mjs` | Yash | Non-secret environment and tool readiness check |
| `.night-ship/` | Local | Private checkpoints and SQLite state (gitignored) |

## License

MIT — see [LICENSE](./LICENSE).
