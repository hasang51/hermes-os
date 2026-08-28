# Acceptance

The acceptance criterion, and how each clause is proved.

| Clause | Proof | Where |
|---|---|---|
| A browser action launches REAL Hermes | Launch → bridge `POST /v1/runs` → driver executes | `golden-flow.spec.ts` |
| ≥3 real events appear | Timeline shows ≥3 events incl. `run.started`, `tool.call` | `golden-flow.spec.ts` |
| Sensitive action cannot execute while pending | **The artifact file does not exist on disk** while pending | `enforcement.test.ts`, `golden-flow.spec.ts` |
| Approve resumes it | Approve → run completes | both suites |
| Real artifact/result appears | Artifact with real byte count + sha256 | both suites |
| Mission completes | Status `completed`, proof rendered | both suites |
| Refresh preserves history | Reload → events, proof, status intact | `golden-flow.spec.ts` |

## Beyond the minimum

- Reject → no artifact, `metricAchieved: false`
- Budget ceiling refuses even a human approval
- Policy auto-release: medium risk under `manual_high_risk` never asks a human
- Failure path with a real error, then retry as attempt 2
- Control-plane restart mid-approval keeps the mission blocked

## Running it

```bash
npm run typecheck && npm test     # 18 unit, 6 integration, 12 conformance
npm run build && npm run e2e      # 5 Playwright specs
```

Last run: unit + integration + conformance green; Playwright 5/5 green on three
consecutive runs (13.9s, 14.6s, 13.9s).

## Verifying a real bridge

```bash
HERMES_BRIDGE_URL=https://hermes.your-vps HERMES_BRIDGE_TOKEN=… npm run conformance
```

12 checks. Health, auth, event ordering, the gate holding, approve/reject and
cancel. A bridge that passes is safe to point the control plane at.
