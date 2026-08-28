# Hermes OS

A mission-to-outcome control plane for a real, self-hosted Hermes agent.

Most mission controls show what agents are doing. **Hermes OS controls what
they are allowed to do** — every mission has a goal, a budget and an approval
policy, and every side effect is held until a human or an explicit policy
releases it. Then it proves the outcome.

## Quick start

```bash
npm install
cp .env.example .env.local

# terminal 1 — the bridge (stands in for your VPS until it is wired)
HERMES_BRIDGE_TOKEN=dev-local-token npm run bridge:ref

# terminal 2 — the control plane
HERMES_BRIDGE_URL=http://127.0.0.1:8787 HERMES_BRIDGE_TOKEN=dev-local-token npm run dev
```

Open http://localhost:3000, write a mission contract, launch it, and watch it
stop at the gate.

## Pointing it at the real Hermes

Hermes OS talks to exactly one thing: the **Hermes Bridge Contract v1**
(`src/lib/contract.ts`). Deploy `bridge/reference/` on the VPS, implement
`runtimes/hermes-vps.ts` against the running Hermes process, and set two
variables. Nothing else changes. See
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#wiring-the-real-hermes) — it lists
exactly what to inspect on the box.

Verify any bridge before trusting it:

```bash
HERMES_BRIDGE_URL=https://hermes.your-vps HERMES_BRIDGE_TOKEN=… npm run conformance
```

## Docs

- [PRODUCT.md](docs/PRODUCT.md) — what it is and why
- [ARCHITECTURE.md](docs/ARCHITECTURE.md) — how enforcement actually works
- [ACCEPTANCE.md](docs/ACCEPTANCE.md) — the criterion, and the proof of each clause
- [DEMO.md](docs/DEMO.md) — the 60-second run
- [AGENTS.md](AGENTS.md) — rules for anyone (human or model) changing this repo

## Tests

```bash
npm run typecheck && npm test      # unit + integration + conformance
npm run build && npm run e2e       # Playwright golden flow
```
