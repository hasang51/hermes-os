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

Everything above is done. What remains is one file:
`bridge/reference/runtimes/hermes-vps.ts`.

To fill it in, I need these facts about the VPS. Run on the box and share:

```bash
systemctl status hermes            # or: pm2 list / docker ps | grep -i hermes
ls -la $HERMES_HOME                # the working dir; entrypoint + config
tail -50 <hermes log file>         # what a line of Hermes output looks like
```

and answer:

1. **Start** — how do you kick off a task today besides Telegram? (a CLI, an
   HTTP call, writing to a queue, sending itself a message?)
2. **Events** — does Hermes emit structured lines (JSON) or prose? A 20-line
   sample of a real run is enough.
3. **Gate** — does Hermes have any "confirm before acting" hook today (it must,
   if Telegram approves things), and what does it look like on the wire?
4. **Usage** — does it report token counts or cost anywhere?
5. **Artifacts** — where do outputs land on disk?

With 1–5 the driver is ~150 lines and nothing else in the repo changes.

Then, on the VPS:

```bash
HERMES_BRIDGE_TOKEN=<long random>  HERMES_BRIDGE_DRIVER=hermes-vps \
HERMES_HOME=/opt/hermes  npx tsx bridge/reference/server.ts
```

Put it behind TLS, point `HERMES_BRIDGE_URL` at it, and verify with
`npm run conformance` before trusting it with a mission.

## Decisions and trade-offs

- **SQLite (better-sqlite3)** over Postgres: single-process control plane, ACID,
  zero ops. Swap `repo.ts` if it ever needs to scale out.
- **Long-poll bridge → SSE browser**: long-poll survives every proxy; SSE keeps
  the UI push-based without a socket server.
- **Hand-rolled UI primitives** instead of the shadcn CLI: same cva/Tailwind
  shape, no generator or Radix version risk on Next 16 / Tailwind 4.
- **Cost is metered by the runtime**, not estimated by the control plane. The
  ceiling is enforced on whatever the runtime reports.
