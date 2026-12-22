# Night-Ship Morning Report — `drill-recovery-02`

- **Mode:** `drill` | **Status:** `complete` | **Qualifying:** `false`
- **Elapsed:** 19s | **Interventions:** 0
- **Cases:** 4 total (2 regressions, 2 clean)
- **Candidate SHA:** `8f4a89f660051f16c56da9dcdfe31de1493c68d7`

## Checks

- **main (Repo Main Branch):** `unknown` (`none`) — N/A
- **sonar (PR Analysis exact SHA):** `unknown` (`none`) — N/A
- **ci (GitHub Actions exact SHA):** `unknown` (`none`) — N/A
- **preview (Ephemeral Probe):** `unavailable`

## Repair & Evidence Status

- Reference fixture pass count (built-in `mode: 'patched'`, NOT a generated repair): **2**
- Proposed/planned repairs (actions with `state === 'planned'`): **1**
- Actual Tirion-generated patches (`repair.tirion_applied` events): **0**
- Verified changed source (`repair.verified` events): **0**
- Open PRs (`repair.pr_opened` events): **0**
- Deferred actions (`agent.handoff` with `action=defer` — zero automated edits): **1**
- Authentic Omega execution events (`agent.handoff` with `engine=omega-core`): **10**
- Agent failure count (`agent.failed` events): **0**

## Cases

- **case-conflict-04** (`conflict`): `regression` → `hold` — Regression confirmed; built-in reference fixture passed (not a generated repair). Awaiting authorized Tirion patch and exact-SHA CI/Sonar checks.
- **case-current-02** (`current`): `clean` → `clear` — Candidate preserved all checked invariants with fresh read verification.
- **case-legacy-01** (`legacy`): `regression` → `hold` — Regression confirmed; built-in reference fixture passed (not a generated repair). Awaiting authorized Tirion patch and exact-SHA CI/Sonar checks.
- **case-retry-03** (`retry`): `clean` → `clear` — Candidate preserved all checked invariants with fresh read verification.
