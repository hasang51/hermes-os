# Architecture

```
 Browser ──SSE/REST──▶ Hermes OS (Next.js)                   VPS
                        ├─ machine.ts   (pure authority)      ┌──────────────┐
                        ├─ orchestrator (poll + effects) ────▶│ Hermes Bridge│
                        ├─ repo/SQLite  (durable state)  ◀────│  (contract)  │
                        └─ API routes                         │   driver     │
                                                              │     ▼        │
                                                              │  Hermes 24/7 │
                                                              └──────────────┘
```

Three properties do the work:

**The runtime blocks, it does not ask.** Before a side effect the driver calls
`await ch.requestApproval(action)`. That promise resolves only when a decision
arrives on `POST /v1/runs/:id/decisions`. No decision, no execution — this is a
control-flow fact, not a policy the agent chooses to respect.

**The control plane holds the only key.** The decision endpoint is reached from
exactly one place: `orchestrator.dispatch`, acting on an `Effect` produced by
`machine.ts`. The machine is pure and re-checks policy *and* budget on every
decision — including a human's. A human cannot approve past the ceiling either.

**State is durable.** Every event is persisted with `(mission, seq)` uniqueness,
so replays are idempotent and a refresh or restart loses nothing. Pollers
re-attach on boot via `orchestrator.resumeAll()`.

## Mission states

```
draft ──launch──▶ launching ──run.started──▶ running ⇄ awaiting_approval
                                              │  │           │
                                   budget/pause│  │decide     │
                                              ▼  ▼           ▼
                                            paused ──resume──▶ running
running ──run.completed──▶ completed
running ──run.failed────▶ failed ──retry──▶ launching (attempt+1)
any ──kill──▶ cancelled
```

`completed`, `failed`, `cancelled` are terminal. `retry` is the only way back,
and it starts a fresh attempt with a new `runId` (`m_xxx#2`).

## Bridge contract v1

`src/lib/contract.ts` is the single source of truth. Six endpoints, one bearer
token, seq-ordered at-least-once events. Full detail in that file's header.

Events: `run.started`, `step.started`, `log`, `tool.call`, `tool.result`,
`approval.requested`, `approval.resolved`, `usage`, `artifact`, `run.completed`,
`run.failed`, `run.cancelled`.

## Wiring the real Hermes

Done: `bridge/reference/runtimes/hermes-vps.ts` is a real adapter for Hermes'
native API (`POST /v1/runs`, `GET /v1/runs/:id/events` SSE, `POST .../approval`,
`POST .../stop`, `GET /v1/capabilities`, `GET /v1/health`). Wire concerns
(auth, timeouts, SSE parsing) live in `hermes-native-client.ts`; the driver
only translates native events into Bridge Contract v1 events.

**Capability honesty.** The native API confirms `stop`, not `pause`/`resume`.
The driver's `capabilities` array omits `"pause-resume"`, and
`bridge/reference/server.ts`'s `/control` handler refuses a `pause` action for
any driver that hasn't declared it (409) — the mission then fails closed with
an honest error rather than a UI that claims a pause the real runtime never
received. Use **Kill**, not Pause, on `hermes-vps` missions until true pause is
confirmed via `/v1/capabilities` and implemented for real.

**Event shapes — confirmed against the real VPS.** The discriminator key is
`event`, not `type` (e.g. `{"event":"message.delta","delta":"H"}`). Confirmed
events: `message.delta` (a streaming chunk, buffered and flushed as one log
line rather than one bridge event per character), `reasoning.available` (a
complete text, logged directly), `run.completed` (terminal; carries `output`
and an optional `usage` object with `input_tokens`/`output_tokens` — no cost
field observed, so cost is never reported for a real run today, only a
one-time warning). `POST /v1/runs` returns `{run_id, ...}` with no `status`
field observed. No approval-shaped event has been observed yet — the
heuristic detection remains a safety net and fails the run closed rather than
skip an unverifiable gate; cost is only ever reported when Hermes emits a
real number; artifacts are only ever recorded when a name plus real content
or URL is present. `hermes-vps.ts`'s header comment is the single place
listing exactly what's confirmed vs. still guessed.

**Deploy on the VPS** as the unprivileged `hermes` user — see `deploy/` for a
systemd user service and a filled-in env template. In short:

```bash
cp deploy/bridge.env.example ~/hermes-os/bridge.env   # fill in the two secrets
chmod 600 ~/hermes-os/bridge.env
cp deploy/hermes-bridge.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now hermes-bridge.service
```

`HERMES_BRIDGE_HOST` defaults to `127.0.0.1` — Node's `server.listen(port)`
with no host binds every interface, so the bridge would otherwise be reachable
from the public internet. Set it to the VPS's Tailscale IP (`tailscale ip -4`)
so Hermes OS can reach it from elsewhere on the tailnet; never `0.0.0.0`.

Verify with `npm run conformance` before trusting the bridge with a mission.
`npm run bridge:ref` runs the `conformance` driver for local development;
`HERMES_BRIDGE_DRIVER=hermes-vps` switches to the real adapter.

Protocol-fixture tests for the adapter live in `tests/adapter/` — they exercise
the real driver against a local fake server reproducing the assumed native
shape. They prove the adapter's translation logic; they do not prove the real
Hermes API matches the assumptions (only `npm run conformance` against the
real bridge does that).

## Decisions and trade-offs

- **SQLite (better-sqlite3)** over Postgres: single-process control plane, ACID,
  zero ops. Swap `repo.ts` if it ever needs to scale out.
- **Long-poll bridge → SSE browser**: long-poll survives every proxy; SSE keeps
  the UI push-based without a socket server.
- **Hand-rolled UI primitives** instead of the shadcn CLI: same cva/Tailwind
  shape, no generator or Radix version risk on Next 16 / Tailwind 4.
- **Cost is metered by the runtime**, not estimated by the control plane. The
  ceiling is enforced on whatever the runtime reports.
