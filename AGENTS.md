# AGENTS.md — working rules for this repo

**Hermes OS is a control plane, not an agent.** It never executes missions
itself. All execution happens in a real Hermes runtime behind the bridge.

## Non-negotiables

1. **Never fake execution.** No simulated agents, no mock event streams in the
   product path. If a runtime is unreachable, the mission fails loudly.
2. **Never let a model enforce anything.** Approval and budget rules live in
   `src/lib/machine.ts` (pure) and are applied in `src/lib/orchestrator.ts`.
   A runtime asking nicely is not authorisation.
3. **Bridge boundary is sacred.** Hermes-specific code goes on the VPS side of
   `src/lib/contract.ts`. The control plane imports nothing Hermes-shaped.
4. **No secrets client-side.** `HERMES_BRIDGE_TOKEN` is read in route handlers
   only. Error messages are scrubbed before reaching the browser.
5. **Commit only working states.** `npm run typecheck && npm test && npm run build`
   must pass; `npx playwright test` must pass before shipping UI changes.

## Layout

```
src/lib/contract.ts      Bridge Contract v1 (zod). Change = version bump.
src/lib/machine.ts       Pure state machine. All authority decisions.
src/lib/orchestrator.ts  Poll loop, effect dispatch, persistence.
src/lib/repo.ts          SQLite persistence.
app/                     Next.js routes + API.
bridge/reference/        The server to deploy on the VPS. Drivers live here.
tests/conformance/       Point at any bridge, including the real one.
```

## Commands

```
npm run dev          control plane on :3000
npm run bridge:ref   reference bridge on :8787
npm test             unit + integration + conformance (vitest)
npm run e2e          Playwright golden flow (builds required first)
npm run conformance  verify a bridge URL, incl. the real VPS one
```

## Conventions

- UI primitives are hand-rolled in `src/components/ui/primitives.tsx` (cva +
  Tailwind v4), shadcn-shaped API without the dependency. Add variants there,
  not ad-hoc classes.
- Every component must inform, support a decision, or perform an action.
- `data-testid` on anything the E2E suite touches; keep them stable.
