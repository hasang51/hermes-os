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

**Event-shape assumptions.** The exact native event `type` strings and the
approval decision body field names were not confirmed at writing time — the
driver's header comment lists every assumption and exactly where to fix it
once confirmed (a single, isolated edit in `hermes-vps.ts` or
`hermes-native-client.ts`; nothing else in the repo changes). An event that
looks like an approval request but can't be safely parsed fails the run
closed rather than skipping the gate; cost is only ever reported when Hermes
emits a real number; artifacts are only ever recorded when a name plus real
content or URL is present.

Deploy on the VPS:

```bash
HERMES_BRIDGE_TOKEN=<long random>  HERMES_BRIDGE_DRIVER=hermes-vps \
HERMES_NATIVE_API_URL=http://127.0.0.1:<hermes-port> \
HERMES_NATIVE_API_KEY=<API_SERVER_KEY> \
npx tsx bridge/reference/server.ts
```

Put the bridge behind TLS (or reach it over Tailscale), point
`HERMES_BRIDGE_URL` at it, and verify with `npm run conformance` before
trusting it with a mission. `npm run bridge:ref` runs the `conformance` driver
for local development; `HERMES_BRIDGE_DRIVER=hermes-vps` switches to the real
adapter.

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
