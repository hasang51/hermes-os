import { describe, expect, it } from "vitest";
import {
  applyCommand,
  applyEvent,
  evaluatePolicy,
  initialState,
  isTerminal,
  type MissionState,
} from "../../src/lib/machine";
import type { BridgeEvent, ProposedAction } from "../../src/lib/contract";

const action = (over: Partial<ProposedAction> = {}): ProposedAction => ({
  requestId: "req_1",
  kind: "send_email",
  title: "Send outreach email",
  description: "",
  target: "someone@example.com",
  riskTier: "high",
  preview: "hello",
  estimatedCostUsd: 0.01,
  ...over,
});

const ev = <K extends BridgeEvent["kind"]>(kind: K, rest: object = {}): BridgeEvent =>
  ({ seq: 1, ts: new Date().toISOString(), kind, ...rest }) as BridgeEvent;

const launched = (s: MissionState) => applyCommand(s, { type: "launch" }).state;
const running = (s: MissionState) => applyEvent(launched(s), ev("run.started", { runtime: "test" })).state;

describe("mission state machine", () => {
  it("only launches from draft, and emits exactly one start effect", () => {
    const s0 = initialState("manual_all", 5);
    const t = applyCommand(s0, { type: "launch" });
    expect(t.state.status).toBe("launching");
    expect(t.state.attempt).toBe(1);
    expect(t.effects).toEqual([{ type: "bridge.start" }]);
    expect(applyCommand(t.state, { type: "launch" }).rejected).toMatch(/cannot launch/);
  });

  it("blocks the mission on a pending approval and sends NO decision to the runtime", () => {
    const s = launched(initialState("manual_all", 5));
    const t = applyEvent(s, ev("approval.requested", { action: action() }));
    expect(t.state.status).toBe("awaiting_approval");
    expect(t.state.blockedOn).toBe("req_1");
    expect(t.effects).toEqual([]); // nothing is released to Hermes
    expect(t.state.approvals[0].status).toBe("pending");
  });

  it("refuses a decision for an unknown or already-decided approval", () => {
    let s = launched(initialState("manual_all", 5));
    s = applyEvent(s, ev("approval.requested", { action: action() })).state;
    expect(applyCommand(s, { type: "decide", requestId: "nope", decision: "approve", decidedBy: "u" }).rejected).toMatch(/unknown approval/);

    const approved = applyCommand(s, { type: "decide", requestId: "req_1", decision: "approve", decidedBy: "u" }).state;
    const twice = applyCommand(approved, { type: "decide", requestId: "req_1", decision: "reject", decidedBy: "u" });
    expect(twice.rejected).toMatch(/already approved/);
    expect(twice.effects).toEqual([]);
  });

  it("releases the runtime only after an explicit approve", () => {
    let s = launched(initialState("manual_all", 5));
    s = applyEvent(s, ev("approval.requested", { action: action() })).state;
    const t = applyCommand(s, { type: "decide", requestId: "req_1", decision: "approve", decidedBy: "hasan" });
    expect(t.effects).toEqual([{ type: "bridge.decision", requestId: "req_1", decision: "approve", reason: undefined }]);
    expect(t.state.status).toBe("running");
    expect(t.state.blockedOn).toBeNull();
  });

  it("rejects side effects on reject, keeping the mission alive", () => {
    let s = launched(initialState("manual_all", 5));
    s = applyEvent(s, ev("approval.requested", { action: action() })).state;
    const t = applyCommand(s, { type: "decide", requestId: "req_1", decision: "reject", decidedBy: "hasan", reason: "not now" });
    expect(t.effects[0]).toMatchObject({ decision: "reject" });
    expect(t.state.approvals[0].status).toBe("rejected");
  });

  describe("policy is enforced by the control plane, never by the runtime", () => {
    it("manual_all never auto-approves", () => {
      const s = launched(initialState("manual_all", 5));
      for (const tier of ["low", "medium", "high"] as const) {
        expect(evaluatePolicy(s, action({ riskTier: tier })).autoApprove).toBe(false);
      }
    });

    it("auto_low_risk releases low risk only", () => {
      const s = launched(initialState("auto_low_risk", 5));
      expect(evaluatePolicy(s, action({ riskTier: "low" })).autoApprove).toBe(true);
      expect(evaluatePolicy(s, action({ riskTier: "medium" })).autoApprove).toBe(false);
      expect(evaluatePolicy(s, action({ riskTier: "high" })).autoApprove).toBe(false);
    });

    it("manual_high_risk stops only high risk", () => {
      const s = launched(initialState("manual_high_risk", 5));
      expect(evaluatePolicy(s, action({ riskTier: "medium" })).autoApprove).toBe(true);
      expect(evaluatePolicy(s, action({ riskTier: "high" })).autoApprove).toBe(false);
    });

    it("auto-approval produces the decision effect immediately", () => {
      const s = launched(initialState("auto_low_risk", 5));
      const t = applyEvent(s, ev("approval.requested", { action: action({ riskTier: "low" }) }));
      expect(t.state.status).not.toBe("awaiting_approval");
      expect(t.effects).toHaveLength(1);
      expect(t.state.approvals[0]).toMatchObject({ status: "approved", auto: true });
    });
  });

  describe("budget guard", () => {
    it("auto-pauses the runtime once spend reaches the ceiling", () => {
      let s = running(initialState("auto_low_risk", 0.05));
      s = applyEvent(s, ev("usage", { costUsd: 0.02, tokensIn: 0, tokensOut: 0 })).state;
      expect(s.status).toBe("running");
      const t = applyEvent(s, ev("usage", { costUsd: 0.04, tokensIn: 0, tokensOut: 0 }));
      expect(t.state.status).toBe("paused");
      expect(t.state.pauseReason).toMatch(/budget guard/);
      expect(t.effects).toEqual([{ type: "bridge.control", action: "pause", reason: "budget exhausted" }]);
    });

    it("never auto-approves an action that would breach the budget", () => {
      let s = launched(initialState("auto_low_risk", 0.05));
      s = applyEvent(s, ev("usage", { costUsd: 0.045, tokensIn: 0, tokensOut: 0 })).state;
      const verdict = evaluatePolicy(s, action({ riskTier: "low", estimatedCostUsd: 0.02 }));
      expect(verdict.autoApprove).toBe(false);
      expect(verdict.reason).toMatch(/exceeds budget/);
    });

    it("refuses a HUMAN approve that would breach the budget", () => {
      let s = launched(initialState("manual_all", 0.05));
      s = applyEvent(s, ev("usage", { costUsd: 0.045, tokensIn: 0, tokensOut: 0 })).state;
      s = applyEvent(s, ev("approval.requested", { action: action({ estimatedCostUsd: 0.5 }) })).state;
      const t = applyCommand(s, { type: "decide", requestId: "req_1", decision: "approve", decidedBy: "hasan" });
      expect(t.rejected).toMatch(/exceeds mission budget/);
      expect(t.effects).toEqual([]);
    });

    it("will not resume a mission that is over budget", () => {
      let s = launched(initialState("manual_all", 0.05));
      s = applyEvent(s, ev("usage", { costUsd: 0.06, tokensIn: 0, tokensOut: 0 })).state;
      expect(s.status).toBe("paused");
      expect(applyCommand(s, { type: "resume" }).rejected).toMatch(/over budget/);
    });
  });

  describe("failure and retry", () => {
    it("records a failure and allows exactly one path back", () => {
      const s = applyEvent(launched(initialState("manual_all", 5)), ev("run.failed", { error: "boom", retryable: true })).state;
      expect(s.status).toBe("failed");
      expect(s.failure).toBe("boom");
      expect(isTerminal(s.status)).toBe(true);
      expect(applyCommand(s, { type: "pause" }).rejected).toBeDefined();
      const t = applyCommand(s, { type: "retry" });
      expect(t.state.status).toBe("launching");
      expect(t.state.attempt).toBe(2);
      expect(t.state.failure).toBeNull();
      expect(t.state.costUsd).toBe(0);
    });

    it("retry is unavailable unless failed", () => {
      expect(applyCommand(launched(initialState("manual_all", 5)), { type: "retry" }).rejected).toMatch(/only available from/);
    });
  });

  it("ignores replayed events (at-least-once delivery)", () => {
    let s = launched(initialState("manual_all", 5));
    s = applyEvent(s, ev("approval.requested", { action: action() })).state;
    const t = applyEvent(s, ev("approval.requested", { action: action() }));
    expect(t.state.approvals).toHaveLength(1);
    expect(t.effects).toEqual([]);
  });

  it("kill is terminal and cannot be undone", () => {
    const s = applyCommand(launched(initialState("manual_all", 5)), { type: "kill" }).state;
    expect(s.status).toBe("cancelled");
    expect(applyCommand(s, { type: "resume" }).rejected).toBeDefined();
    expect(applyCommand(s, { type: "kill" }).rejected).toMatch(/already cancelled/);
  });

  it("records the outcome proof on completion", () => {
    const s = applyEvent(launched(initialState("manual_all", 5)), ev("run.completed", { summary: "done", result: "sha=abc", metricAchieved: true })).state;
    expect(s).toMatchObject({ status: "completed", summary: "done", result: "sha=abc", metricAchieved: true });
  });
});
