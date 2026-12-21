# Night-Ship

**Release compatibility tester for operations saved by an older app and replayed after deployment.**

Built for the **WeMakeDevs Night Shift Hackathon** (December 2026) using **Tirion** (primary coding agent), **Omega** (collaborating agent runtime), and **SonarQube Cloud**.

> **Status:** Initial Y0/Y1 setup in progress. All example fixtures under `contracts/fixtures/` are illustrative (`mode: "fixture"`, `qualifying: false`).

## Team & Ownership

- **Yash (80%):** Root scripts, lockfile, CI, `contracts/`, `sample/`, `src/` (Omega workflows, replay engine, Tirion repair & GitHub/Sonar integrations), and sanitized `runs/` evidence.
- **Sahil (20%):** `web/` read-only report reader & accessibility tests, README narrative, demo video (≤180 s), and final submission.

## Prerequisites

- **Node.js** `>=22.18.0`
- **npm**
- **Git**
- **Omega CLI** (`@future-agi/omega`)
- **Tirion CLI** (official installer from `tirioncode.com`)

## Quick Start

```powershell
# Verify local environment (no secrets printed)
npm run doctor

# Copy blank env example and add authorized local credentials if running live agents
Copy-Item .env.example .env
```

## Repository Structure

| Path | Owner | Purpose |
|---|---|---|
| `contracts/report.ts` | Yash | Shared schema v1 runtime parser and TypeScript types |
| `contracts/fixtures/` | Yash | Valid and invalid labeled test fixtures for UI & parser tests |
| `scripts/doctor.mjs` | Yash | Non-secret environment and tool readiness check |
| `sample/` | Yash | Synthetic delivery app (`client/`, `server/`, `domain/`) — planned Y2 |
| `src/` | Yash | Omega agents, durable workflows, replay, integrations — planned Y3–Y5 |
| `web/` | Sahil | Read-only local report reader — planned S1 |
| `runs/<shiftId>/` | Yash | Public, reviewed, sanitized run evidence — planned Y6–Y7 |
| `.night-ship/` | Local | Private checkpoints, progress notes, and state (gitignored) |

## License

MIT — see [LICENSE](./LICENSE).
