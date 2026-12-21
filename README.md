# Night-Ship

**Release compatibility tester for operations saved by an older app and replayed after deployment.**

Built for the **WeMakeDevs Night Shift Hackathon** (December 2026) — designed to run unattended overnight shifts that catch silent legacy-payload regressions (for example, an offline V1 delivery of `12` units storing `1` unit under server V2 while returning HTTP `200`), then hand reviewers a calm, verifiable **Morning Report**.

> All sample failures in `sample/` and `runs/` come from **controlled, synthetic delivery fixtures** created for this repo. Never extrapolate synthetic case counts to real production customers.

## Architecture

```mermaid
flowchart TD
    A["Trusted repository & candidate SHA"] --> B["Omega planner"]
    B --> C["Local SQLite replay store"]
    B --> D["Optional pinned preview probe"]
    C --> E["Independent verifier comparison"]
    D --> E
    E --> F{"Confirmed regression?"}
    F -->|Yes| G["Omega investigator & Tirion repair"]
    G --> H["Fresh local replay"]
    H --> I["Draft PR & matching checks"]
    I --> J["CI & SonarQube Cloud gates"]
    J --> K["Omega review decision"]
    F -->|No or uncertain| K
    K --> L["Sanitized report.json & events.jsonl"]
    L --> M["Read-only Morning Report reader (web/)"]
```

## AI Tools & Attribution

- **Tirion** — primary coding agent used to build the synthetic delivery domain (`sample/domain/`), bounded repair workflow, and code corrections.
- **Omega** (`@future-agi/omega-*`) — multi-agent runtime orchestrating **Planner → Investigator → Verifier** handoffs across durable SQLite checkpoints.
- **SonarQube Cloud** — continuous quality gate and security scanning (including `S4036` fixes in `src/replay/runner.ts` and the Tirion adapter via explicit `TIRION_BIN`).
- **Antigravity** — used for Sahil's `web/` Morning Report reader, `deriveView.js` safeguards, parity/display test suite, and `README.md` narrative.

### Team & Ownership

- **Yash (80%):** Root scripts, lockfile, CI, `contracts/`, `sample/`, `src/` (Omega workflows, SQLite replay engine, Tirion repair & GitHub/Sonar integrations), and sanitized `runs/` evidence.
- **Sahil (20%):** `web/` read-only Morning Report reader & tests, `README.md` narrative, ≤3-minute demo video, and final submission + Tirion/Omega feedback forms.

## Prerequisites

- **Node.js** `>=22.18.0` (verified on `v24.18.0`)
- **npm** and **Git**
- Optional for live agent shifts only: **Omega CLI** (`@future-agi/omega`), **Tirion CLI** (`tirioncode.com`), and authorized local `.env` credentials (copy from `.env.example`).

> You do **not** need API keys, `.env`, Omega, or Tirion to install dependencies, run tests, audit exported runs, or open the Morning Report UI.

## Quick Start & 5-Minute Reviewer Replay

```powershell
# 1. Install dependencies
npm install

# 2. Verify local environment (never prints secret values)
npm run doctor

# 3. Run the core test suite (15/15 passing)
npm test

# 4. Run Morning Report parser parity & PRD D01–D06/E01 tests (12/12 passing)
node --test web/report-reader.test.mjs

# 5. Audit the sanitized crash-resume drill export
npm run audit -- --shift drill-demo-01
```

### Pull-the-Plug Crash-Resume Drill

```powershell
# Start a slow drill (prints PID and checkpoint progress)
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

Open `http://127.0.0.1:4173` and import (drag-and-drop, file picker, or paste JSON) any exported report:

- `runs/drill-demo-01/report.json` — crash-resume drill (`mode: "drill"`, 4 cases, 2 regressions, `qualifying: false`)
- `runs/replay-23-sample/report.json` — deterministic replay (`mode: "fixture"`, 4 cases, 2 regressions, `qualifying: false`)
- `contracts/fixtures/invalid-missing-sha.json` — negative fixture verifying strict schema rejection with **no fixture fallback**

## Check Field Mapping

| Field | Meaning |
|---|---|
| `checks.main` | SonarQube Cloud quality gate on `main` (independent of patch checks) |
| `checks.sonar` | SonarQube Cloud check on the current candidate/patch PR |
| `checks.ci` | CI status for the candidate/patch SHA |
| `checks.preview` | Optional deployed handler preview probe bound to the exact SHA (ephemeral store — distinct from local SQLite persistence) |

## Security, Privacy & Read-Only Guarantees

- **Local-only parsing:** `report.json` is validated inside your browser (5 MiB cap, race-safe monotonic file-read guard) — **no backend, no uploads, no external requests**.
- **No fixture fallback:** Invalid, empty, corrupt, unsupported, or oversized JSON clears any previously loaded report and displays the exact error and schema path (`role="alert"`).
- **Conservative downgrade only:** Fixtures and drills can never qualify. Contradictory `qualifying: true` flags or green checks tied to a stale SHA are visibly downgraded — never upgraded.
- **Dual timestamps:** Event and snapshot times display explicitly in **IST (`Asia/Kolkata`)** alongside **UTC**, including shifts crossing IST midnight.
- **XSS & link safety:** All report text renders via `textContent`, and external links must match an approved HTTPS host list (`github.com`, `sonarcloud.io`, `*.vercel.app`, `*.netlify.app`, YouTube/Loom).

## Known Limitations & Scope Boundaries

- First adapter covers one synthetic delivery app (`sample/`) and one operation (`deliver`) between V1 (`quantity`) and V2 (`unitsDelivered`).
- Local replay durability uses SQLite; any optional serverless preview probe tests an ephemeral deployed handler, not persistent database survival.
- No production writes, multi-tenancy, native mobile builds, or arbitrary third-party repository execution.
- Qualifying overnight logs (`mode: "live"`, ≥6 consecutive unattended hours with zero interventions) are kept strictly separate from `fixture` and `drill` runs.

## Repository Structure

| Path | Owner | Purpose |
|---|---|---|
| `contracts/report.ts` | Yash | Shared schema v1 runtime parser and TypeScript types (zero deps) |
| `contracts/fixtures/` | Yash | Valid and invalid labeled fixtures for parser and UI tests |
| `sample/` | Yash | Synthetic delivery app (`domain/`, `server/`) and tests |
| `src/` | Yash | Omega agents, SQLite durable ledger, replay runner, Sonar/Tirion adapters |
| `runs/<shiftId>/` | Yash | Public, reviewed, sanitized run exports (`report.json`, `events.jsonl`, `summary.md`) |
| `web/` | Sahil | Zero-dep read-only Morning Report reader, `deriveView.js`, preview server, and tests |
| `scripts/doctor.mjs` | Yash | Non-secret environment and tool readiness check |
| `.night-ship/` | Local | Private checkpoints, progress notes, and SQLite state (gitignored) |

## License

MIT — see [LICENSE](./LICENSE).
