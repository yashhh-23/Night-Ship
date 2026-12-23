# Night-Ship

**Catch silent regressions in offline-saved operations before approving a release.**

A courier records **one delivery of `12` units** while offline using payload V1 (`quantity: 12`). Server V2 expects `unitsDelivered`, silently defaults the missing field to **`1` unit**, writes it to SQLite, and still returns **HTTP `200`**. Night-Ship replays saved intent against isolated stores, reads back committed state from a **fresh SQLite connection**, and recommends **`HOLD`** until exact-SHA fixes and checks pass.

> **Controlled synthetic replay.** All failure cases in `sample/` and `runs/` come from deterministic delivery fixtures authored for this repository. Do not extrapolate synthetic case counts to real users or production incidents.

[Evidence](#evidence) · [How it works](#how-it-works) · [Quick start](#quick-start) · [Recovery drill](#crash-resume-drill) · [Technical details](#technical-details) · [Limitations](#limitations) · [Attribution](#attribution-and-ownership)

---

## Evidence

Results below are read directly from the committed run artifacts and verified with `npm run audit` on **Node.js `v24.18.0`**.

| Artifact | Result | Primary evidence |
|---|---|---|
| **Qualifying shift `night-02`** | `live` · `complete` · **`6h 30m 5s`** (`23405s`) · `qualifying: true` · `0` interventions | [report.json](runs/night-02/report.json) · [events.jsonl](runs/night-02/events.jsonl) · [summary.md](runs/night-02/summary.md) |
| **Crash-resume drill `drill-recovery-02`** | `drill` · `complete` · `19s` · `qualifying: false` (separate from `night-02`) | [report.json](runs/drill-recovery-02/report.json) · [events.jsonl](runs/drill-recovery-02/events.jsonl) · [summary.md](runs/drill-recovery-02/summary.md) |
| **Morning Report reader** | Zero-dependency, read-only local browser viewer (no backend or uploads) | [web/](web/) · [web/index.html](web/index.html) |
| **CI workflow** | GitHub Actions `Night-Ship CI` (`npm ci --ignore-scripts`, tests, strict audit check) | [Actions](https://github.com/yashhh-23/Night-Ship/actions) · [nightship-ci.yml](.github/workflows/nightship-ci.yml) |
| **Static analysis** | SonarQube Cloud project (`main` gate & PR analysis) | [SonarCloud project](https://sonarcloud.io/project/overview?id=yashhh-23_Night-Ship) |

### Snapshot: `night-02` (recorded `2026-12-22T19:05:29Z` → `2026-12-23T01:35:34Z` UTC / `23 Dec 2026, 00:35` → `07:05 IST`)

- **Candidate SHA:** `5a82640657551c0cc9596eeed4b57f55e2c8fe88` (`patchSha: null`, `rulesVersion: delivery-v1`)
- **Work executed:** **40 batches** (`seed=101`–`140`), **160 checks** (`40` each of `legacy`, `current`, `retry`, `conflict`), **922 events** in [events.jsonl](runs/night-02/events.jsonl) (`report.json` stores a 50-event excerpt with `eventsTruncated: true`, `totalEventCount: 922`)
- **Agent execution:** **360** `engine=omega-core` handoffs (`40` planner + `160` investigator + `160` verifier) plus `40` batch-start planner markers from `src/workflows/shift.ts` (`400` `agent.handoff` events total), **0** `agent.failed` events, **0** recorded operator interventions
- **Findings:** **80 clean** (`clear`: `current`, `retry`) / **80 regressions** (`hold`) across **2 recurring causes**:
  - `v1-quantity-default-mismatch` (`legacy`, 40 checks): HTTP `200`, stored `1` vs intended `12` units
  - `ambiguous-dual-field-accepted` (`conflict`, 40 checks): HTTP `200`, stored `5` units / `1` effect vs expected HTTP `422` / `0` effects
- **Repair status (strictly honest):**
  - **1** planned repair action in SQLite (deduplicated across the 40 `legacy` occurrences by `night-02:v1-quantity-default-mismatch`)
  - **40** `conflict` actions deferred (`action=defer`, zero automated edits permitted)
  - **0** Tirion-generated patches (`repair.tirion_applied`), **0** verified source edits (`repair.verified`), **0** open repair PRs (`repair.pr_opened`)
  - **80** `patch.outcome = "pass"` observations come from the built-in reference fixture (`mode: 'patched'`), **not** from generated repairs
- **Recorded checks on `night-02`:**
  - `gate.observed` across 40 batches: **10 `pass`** (batches `1–3`, `34–40`) and **30 `unavailable`** (batches `4–33`)
  - `checks.main` (SonarQube Cloud `main` at final batch): **`pass`** (`5a82640657551c0cc9596eeed4b57f55e2c8fe88`)
  - `checks.ci` (GitHub Actions exact SHA): **`pass`** ([run 157932036532](https://github.com/yashhh-23/Night-Ship/runs/157932036532))
  - `checks.sonar` (exact-SHA PR analysis): **`unknown`** (`sha: null` — no repair PR existed overnight)
  - `checks.preview` (ephemeral deployed handler probe): **`unavailable`** (`previewRequired: false`)

---

## How It Works

Night-Ship separates **deterministic overnight verification** (Omega v1.9.0 workflows + SQLite checkpoints + read-only reporting) from the **optional authorized Tirion repair path** (isolated Git worktree + strict path allowlist + draft PR).

```mermaid
flowchart TD
    A["Candidate SHA & scenarios"] --> B["Omega planner (echo mode by default)"]
    B --> C["Isolated SQLite replay trials"]
    C --> D["Fresh-connection read & verifier"]
    D --> E{"Regression?"}
    E -->|No| F["Clear (current / retry)"]
    E -->|Yes| G["Omega investigator (causeKey triage)"]
    G --> H["Hold decision & durable checkpoint"]
    G -. "Optional, authorized TIRION_BIN" .-> I["Bounded repair in git worktree"]
    I -. "Exact-SHA CI & PR Sonar gates" .-> H
    F --> J["Sanitized report.json & events.jsonl"]
    H --> J
    J --> K["Read-only Morning Report (web/)"]
```

- **Default overnight runtime (`src/workflows/shift.ts`):** invokes `@future-agi/omega-core` workflows with the built-in deterministic **`echo`** provider (`echoModel('echo')` in [omega-runtime.ts](src/agents/omega-runtime.ts)), producing real `workflowRunId`, `traceId`, `runtimeRunId`, and file-backed checkpoints without requiring LLM API keys. `groq` and `gemini` modes exist in `resolveOmegaProvider` when configured with keys, and throw `OmegaConfigurationError` if selected without credentials.
- **SQLite recovery (`src/workflows/ledger.ts`):** stores shift headers, active PID leases, completed cases, checkpoints, deduplicated repair `actions`, and monotonic event sequences via Node's built-in `node:sqlite`.
- **Optional repair pipeline (`src/integrations/repair-pipeline.ts`):** runs only when explicitly invoked with an absolute `TIRION_BIN` path (`src/integrations/tirion.ts`). Restricts edits to `sample/domain/` and `sample/server/` (excluding `*.test.mjs` / `*.test.ts`), resolves `git` from fixed absolute paths or `GIT_BIN`, re-runs isolated probes and sample tests, and creates draft PRs only when `GITHUB_TOKEN` and `--publish-pr` are supplied.

---

## Quick Start

**Requirements:** Node.js `>= 22.18.0` (**Node 24** used in CI and verified locally on `v24.18.0`), npm, and Git. No API keys, `.env`, Omega CLI, or Tirion CLI are needed to install, test, audit, or open the Morning Report reader.

```powershell
# 1. Install cleanly without running package install scripts
npm ci --ignore-scripts

# 2. Check local runtime readiness (never prints secret values)
npm run doctor

# 3. Run all backend, workflow, Omega, repair, and Morning Report tests (43/43)
npm run verify

# 4. Audit the qualifying overnight shift (strict mode)
npm run audit -- --shift night-02 --require-qualifying

# 5. Audit the separate crash-resume drill (format/continuity pass)
npm run audit -- --shift drill-recovery-02

# 6. Confirm strict qualification rejects the short drill (expected exit 1)
npm run audit -- --shift drill-recovery-02 --require-qualifying
```

Verified outputs from a fresh clone of `main` (`a1dc74d`):
- `npm test`: **31/31 passed** (`sample/`, `ledger`, `checks`, `omega-runtime`, `repair-pipeline`)
- `npm run test:web`: **12/12 passed** (`web/report-reader.test.mjs`)
- `npm run audit -- --shift night-02 --require-qualifying`: **`PASS`** (`mode=live, elapsed=23405s, events=922, qualifying=true, eligibleForSubmission=true`)
- `npm run audit -- --shift drill-recovery-02`: **`PASS`** (`mode=drill, elapsed=19s, events=26, qualifying=false, eligibleForSubmission=false`)
- `npm run audit -- --shift drill-recovery-02 --require-qualifying`: **`FAILED`** as expected (`mode=drill is not live`, `elapsed=19s < 21600s minimum`, `report.shift.qualifying is false`)

### Open the Morning Report Reader

```powershell
node web/serve.mjs
```

Open `http://127.0.0.1:4173` and import (file picker, drag-and-drop, or paste JSON) any report:
- [runs/night-02/report.json](runs/night-02/report.json) — 160 cases, 50-event excerpt (`195,978` bytes, well under the 5 MiB cap), dual IST/UTC timestamps, `HOLD` decision
- [runs/drill-recovery-02/report.json](runs/drill-recovery-02/report.json) — crash-resume drill (4 cases, `qualifying: false`)
- [contracts/fixtures/invalid-missing-sha.json](contracts/fixtures/invalid-missing-sha.json) — negative fixture confirming strict schema rejection with **no fixture fallback**

---

## Crash-Resume Drill

[runs/drill-recovery-02/](runs/drill-recovery-02/) records an authentic crash-and-resume test (`seed=42`, `candidateSha: 8f4a89f660051f16c56da9dcdfe31de1493c68d7`):
- Worker PID `36072` planned 4 cases and completed `case-legacy-01` (`events.jsonl` seq `1–7`).
- After termination, worker PID `34896` resumed from SQLite state (seq `8`), skipped `case-legacy-01` (seq `10`), and completed the remaining `3` cases (`case-current-02`, `case-retry-03`, `case-conflict-04`) with **10** `engine=omega-core` handoffs, **1** planned repair, **1** deferred conflict, and **0** generated patches or PRs.

To reproduce safely **without overwriting historical IDs**, choose a new unique `--shift` name with the same `--seed 42`:

```powershell
# Start a pausable drill (prints its PID and checkpoint progress)
npm run drill -- --shift my-drill-03 --seed 42

# Interrupt mid-run with Ctrl+C after at least one case completes, then resume
npm run resume -- --shift my-drill-03 --seed 42

# Audit continuity and confirm strict mode rejects drill qualification
npm run audit -- --shift my-drill-03
npm run audit -- --shift my-drill-03 --require-qualifying
```

---

## Technical Details

<details>
<summary><strong>CI, stale-SHA checks, Tirion config, historical runs, and repository layout</strong></summary>

### GitHub Actions CI & Stale-SHA Handling

- **[nightship-ci.yml](.github/workflows/nightship-ci.yml)** runs on `pull_request` and `push` to `main` using Node.js `24` and `npm ci --ignore-scripts`, executes `npm test` and `npm run test:web`, and asserts that `npm run audit -- --shift drill-demo-01 --require-qualifying` exits non-zero.
- **Exact-SHA check binding (`src/integrations/checks.ts` & `web/deriveView.js`):**
  - `evaluateGateState` converts `pass`/`fail` results whose commit SHA does not match the active `patchSha ?? candidateSha` into **`stale`**.
  - `fetchLiveChecks` keeps `checks.sonar` (PR check) as `unknown` when no `prNumber` is provided — it never copies `checks.main` into `checks.sonar`.
  - In `web/`, `deriveChecks` independently downgrades mismatched-SHA checks to `stale`, and `evaluateQualification` downgrades contradictory `qualifying: true` reports (never upgrades).

### Check Field Mapping

| Field | Scope |
|---|---|
| `checks.main` | SonarQube Cloud quality gate on `main` (independent of patch checks) |
| `checks.sonar` | SonarQube Cloud quality gate for the active candidate/patch PR |
| `checks.ci` | GitHub Actions check runs for the exact candidate/patch SHA |
| `checks.preview` | Optional deployed handler probe (ephemeral store — separate from local SQLite persistence) |

### Optional Environment & Configuration Notes

- Copy `.env.example` to `.env` only for optional live integrations (`GEMINI_API_KEY`, `GROQ_API_KEY`, `GITHUB_TOKEN`, `SONAR_TOKEN`, `VERCEL_AUTOMATION_BYPASS_SECRET`). Keep real values out of Git.
- **Note on `.env.example`:** `TIRION_BIN` (required as an explicit absolute path by `src/integrations/tirion.ts`) and `GIT_BIN` (optional override for fixed OS `git` paths in `src/integrations/repair-pipeline.ts`) are read by the repair pipeline but are not yet listed in `.env.example`.

### Historical Run Exports (`runs/`)

| Shift ID | Mode | Elapsed | Qualifying | Notes |
|---|---|---|---|---|
| [night-02](runs/night-02/summary.md) | `live` | `23405s` (`6h 30m 5s`) | `true` | Primary Omega-backed shift (360 `engine=omega-core` handoffs, 922 events) |
| [drill-recovery-02](runs/drill-recovery-02/summary.md) | `drill` | `19s` | `false` | Primary Omega-backed crash-resume drill (`seed=42`, 1 skipped, 3 resumed) |
| [night-01](runs/night-01/summary.md) | `live` | `23401s` (`6h 30m 1s`) | `true` | Earlier qualifying shift (`69c82a5`, 40 `engine=omega-core` handoffs, 682 events) |
| [drill-demo-01](runs/drill-demo-01/summary.md) | `drill` | `20s` | `false` | Earlier crash-resume drill used by CI negative-audit assertion (`seed=23`) |
| [replay-23-sample](runs/replay-23-sample/summary.md) | `fixture` | `0s` | `false` | Deterministic single-batch fixture replay |

### Security, Privacy & Read-Only Guarantees

- `web/` validates `report.json` strictly in the browser (5 MiB cap, monotonic read-sequence guard against slow-file races, zero network uploads, zero fixture fallback on invalid JSON).
- All report strings render via `textContent`, and external links require `https:` on an approved host allowlist (`github.com`, `sonarcloud.io`, `*.vercel.app`, `*.netlify.app`, YouTube/Loom).
- `npm run audit` scans exported JSON/JSONL for common token patterns, event sequence monotonicity, valid ISO timestamps, `shift.started` / `shift.ended` boundaries, and qualification invariants.
- Note: `web/parser.js` mirrors [contracts/report.ts](contracts/report.ts) using a declarative rule-table engine verified for exact `ok`/`path`/`error` parity by [web/report-reader.test.mjs](web/report-reader.test.mjs) (keeping `web/` zero-dependency with zero SonarCloud duplication).

### Repository Structure

| Path | Owner | Purpose |
|---|---|---|
| `contracts/report.ts` | Yash | Shared schema v1 runtime parser & TypeScript types (zero deps) |
| `contracts/fixtures/` | Yash | Valid and invalid test fixtures |
| `sample/` | Yash | Synthetic delivery domain (`domain/`) & SQLite store (`server/`) |
| `src/agents/` | Yash | Omega v1.9.0 runtime wrapper & 3-role crew (`Planner → Investigator → Verifier`) |
| `src/replay/` | Yash | Isolated verifier & unified CLI (`replay`, `drill`, `resume`, `report`, `audit`) |
| `src/workflows/` | Yash | Durable SQLite ledger, shift runner, atomic exporter, shared CLI helpers |
| `src/integrations/` | Yash | Sonar/GitHub check reader, Tirion adapter, bounded repair pipeline, draft PR helper |
| `web/` | Sahil | Zero-dep read-only Morning Report reader, `deriveView.js`, `serve.mjs`, parity tests |
| `runs/` | Yash | Sanitized, audited public run exports |
| `scripts/` | Yash | Non-secret `doctor.mjs` & `sonar-status.mjs` helpers |

</details>

---

## Limitations

- **Single synthetic adapter:** Covers one delivery domain (`sample/`) and one operation (`deliver`) between V1 (`quantity`) and V2 (`unitsDelivered`).
- **Deterministic model mode in `night-02`:** `src/workflows/shift.ts` invokes Omega workflows with the built-in `echo` provider; it does not claim live external LLM inference during `night-02`.
- **No overnight generated patches:** `night-02` planned `1` repair, deferred `40` conflicts, and emitted `0` Tirion-generated patches or PRs. Built-in `mode: 'patched'` reference passes are test controls, not generated repairs.
- **No deployed preview probe:** `checks.preview` is `unavailable` (`previewRequired: false`). Any future serverless preview probe tests an ephemeral handler, not persistent SQLite storage.
- **External API gaps overnight:** 30 of 40 `gate.observed` polls during `night-02` (batches `4–33`) recorded `unavailable`; batches `1–3` and `34–40` recorded `pass`.
- **Tooling note:** `npm run typecheck` requires a global or local `tsc` binary, which is not declared in `package.json`.
- **No production writes:** Do not point automated replay or repair pipelines at production repositories or customer data.

---

## Attribution and Ownership

### Tools & Services

- **Omega (`@future-agi/omega-core`, `omega-memory`, `omega-sdk` `^1.9.0`):** Multi-agent workflow runtime executing Planner → Investigator → Verifier handoffs and sync file-backed checkpoints.
- **Tirion:** Primary coding agent used to build `sample/domain/` (`c0d5e1c`) and wired as the optional bounded repair engine (`src/integrations/tirion.ts`).
- **SonarQube Cloud:** Continuous quality gate and security scanning (`S4036`, `S6505`, `S8786`, `S5145`, and duplication checks resolved).
- **Antigravity:** Assisted with Sahil's `web/` Morning Report reader, `deriveView.js` safeguards, parity tests, and `README.md`.
- **ChatGPT & Sarvam:** Used outside the automated runtime for planning, review, or writing support where applicable — neither runs inside the overnight replay worker.

### Team Ownership

- **Yash (80%):** Root scripts, lockfile, CI, `contracts/`, `sample/`, `src/` (Omega runtime, SQLite replay/ledger, check readers, Tirion repair adapter), and sanitized `runs/` exports.
- **Sahil (20%):** `web/` read-only Morning Report reader & tests, `README.md` documentation, demo video preparation, and submission coordination.

## License

MIT — see [LICENSE](LICENSE).
