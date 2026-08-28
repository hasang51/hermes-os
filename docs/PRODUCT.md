# Hermes OS — Product

## The problem

Agent dashboards show you what an agent *did*. That is the wrong tense. By the
time the log line appears, the email is sent and the file is written.

## The product

A mission-to-outcome control plane for a real Hermes runtime.

1. **Mission Contract** — goal, success metric, budget ceiling, approval policy.
   Agreed before anything starts.
2. **Launch** — the control plane starts the real runtime over the bridge.
3. **Live activity** — real events from the runtime, in arrival order.
4. **Approval gate** — before any side effect the runtime blocks and the
   control plane creates an approval. Nothing runs while it is pending.
5. **Decide** — approve or reject, having seen the exact payload and target.
6. **Outcome proof** — goal, result, artifact with sha256, duration, cost, and
   who authorised each side effect.

## The differentiator

Most mission controls show what agents are doing.
**Hermes OS controls what they are allowed to do** — and then proves the outcome.

Enforcement is structural, not advisory: the runtime physically blocks on the
gate, and the control plane refuses to release it unless its own state machine
says so. The agent cannot approve itself; nor can a prompt talk its way past a
budget ceiling.

## Scope

In: mission contracts, state machine, live timeline, approval hub, outcome
proof, budget guard, pause/kill, failure + retry.

Out: calendar, CRM, docs, memory UI, 3D office, workflow builder.
