# 60-second demo

**Setup (before recording)**

```bash
npm run build
HERMES_BRIDGE_TOKEN=demo HERMES_BRIDGE_DRIVER=conformance npm run bridge:ref &
HERMES_BRIDGE_URL=http://127.0.0.1:8787 HERMES_BRIDGE_TOKEN=demo npm start
```

Open `http://localhost:3000`. Have one completed mission already in the list so
history is visible. A terminal beside the browser running
`watch -n1 ls data/artifacts` sells the enforcement beat.

**The run**

| t | Do | Say |
|---|---|---|
| 0:00 | Dashboard. Point at the green bridge pill. | "This is connected to my real Hermes runtime — not a simulation." |
| 0:08 | Fill the contract: goal, metric, **$1.00 ceiling**, **Manual — every action**. Create. | "Every mission starts as a contract: the goal, how we judge it, what it may spend, and who approves side effects." |
| 0:18 | Launch Hermes. | "That launched the real runtime." |
| 0:22 | Events stream in. | "Real execution events — steps, tool calls, metered cost." |
| 0:30 | It stops. Approval card appears. Point at the empty artifacts directory. | "It stopped itself. It wants to write to disk — and **the file does not exist**. Hermes is blocked, not waiting politely." |
| 0:38 | Show the payload and target in the card. | "I can see the exact payload and the exact target before I decide." |
| 0:44 | **Approve & resume.** File appears in the terminal. | "Approve — and only now does the side effect happen." |
| 0:50 | Outcome Proof panel. | "Goal, result, the artifact with its sha256, duration, cost against ceiling, and who authorised it." |
| 0:56 | Refresh the page. | "It survives a refresh. Most agent dashboards show you what an agent did. Hermes OS controls what it's allowed to do — then proves the outcome." |

**Fallback beats if time allows**

- Set the budget to `0.005` and approve → the control plane refuses a *human*
  approval that would breach the ceiling.
- Goal containing `FORCE_FAIL` → failure banner with the real error, then Retry.
