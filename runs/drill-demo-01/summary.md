# Night-Ship Morning Report — `drill-demo-01`

- **Mode:** `drill` | **Status:** `complete` | **Qualifying:** `false`
- **Elapsed:** 20s | **Interventions:** 0
- **Cases:** 4 total (2 regressions, 2 clean)
- **Candidate SHA:** `2b7d826f6c4bfc94394d2e51032cce683cbc991e`

## Cases

- **case-conflict-04** (`conflict`): `regression` → `hold` — Regression confirmed and local patch passed; awaiting external CI/Sonar checks.
- **case-current-02** (`current`): `clean` → `clear` — Candidate preserved all checked invariants with fresh read verification.
- **case-legacy-01** (`legacy`): `regression` → `hold` — Regression confirmed and local patch passed; awaiting external CI/Sonar checks.
- **case-retry-03** (`retry`): `clean` → `clear` — Candidate preserved all checked invariants with fresh read verification.
