/**
 * Deterministic mission state machine.
 *
 * This module is PURE: no I/O, no clock, no LLM. It is the only place where
 * "may this action run?" is decided. The runtime never decides; the model
 * never decides. Everything that follows is a function of (state, input).
 */
import type { ApprovalPolicy, BridgeEvent, ProposedAction, RiskTier } from "./contract";

export const MISSION_STATUSES = [
  "draft",
  "launching",
  "running",
  "awaiting_approval",
  "paused",
  "completed",
  "failed",
  "cancelled",
] as const;
export type MissionStatus = (typeof MISSION_STATUSES)[number];

export const TERMINAL: readonly MissionStatus[] = ["completed", "failed", "cancelled"];
export const isTerminal = (s: MissionStatus) => TERMINAL.includes(s);

export type ApprovalStatus = "pending" | "approved" | "rejected" | "expired";

export interface ApprovalState {
  requestId: string;
  action: ProposedAction;
  status: ApprovalStatus;
  decidedBy?: string;
  reason?: string;
  auto: boolean;
}

export interface MissionState {
  status: MissionStatus;
  policy: ApprovalPolicy;
  budgetUsd: number;
  costUsd: number;
  approvals: ApprovalState[];
  /** requestId currently blocking the runtime, if any. */
  blockedOn: string | null;
  attempt: number;
  pauseReason: string | null;
  failure: string | null;
  retryable: boolean;
  completedAt: string | null;
  startedAt: string | null;
  result: string | null;
  summary: string | null;
  metricAchieved: boolean;
  artifactCount: number;
  eventCount: number;
}

export function initialState(policy: ApprovalPolicy, budgetUsd: number): MissionState {
  return {
    status: "draft",
    policy,
    budgetUsd,
    costUsd: 0,
    approvals: [],
    blockedOn: null,
    attempt: 0,
    pauseReason: null,
    failure: null,
    retryable: true,
    completedAt: null,
    startedAt: null,
    result: null,
    summary: null,
    metricAchieved: false,
    artifactCount: 0,
    eventCount: 0,
  };
}

/* --------------------------------------------------------------- effects */

export type Effect =
  | { type: "bridge.start" }
  | { type: "bridge.decision"; requestId: string; decision: "approve" | "reject"; reason?: string }
  | { type: "bridge.control"; action: "pause" | "resume" | "cancel"; reason?: string };

export interface Transition {
  state: MissionState;
  effects: Effect[];
  /** Set when a command was refused. The caller surfaces this as a 4xx. */
  rejected?: string;
}

const same = (state: MissionState, rejected?: string): Transition => ({ state, effects: [], rejected });

/* ---------------------------------------------------------------- policy */

/** Which risk tiers a policy lets the CONTROL PLANE auto-approve. */
const AUTO_TIERS: Record<ApprovalPolicy, RiskTier[]> = {
  manual_all: [],
  auto_low_risk: ["low"],
  manual_high_risk: ["low", "medium"],
};

export interface PolicyVerdict {
  autoApprove: boolean;
  reason: string;
}

/**
 * The single authority on whether an action may proceed without a human.
 * Budget is checked here too: a mission at/over budget never auto-approves.
 */
export function evaluatePolicy(state: MissionState, action: ProposedAction): PolicyVerdict {
  const projected = state.costUsd + (action.estimatedCostUsd || 0);
  if (projected > state.budgetUsd) {
    return { autoApprove: false, reason: `projected cost $${projected.toFixed(4)} exceeds budget $${state.budgetUsd.toFixed(2)}` };
  }
  if (AUTO_TIERS[state.policy].includes(action.riskTier)) {
    return { autoApprove: true, reason: `policy ${state.policy} auto-approves ${action.riskTier} risk` };
  }
  return { autoApprove: false, reason: `policy ${state.policy} requires a human for ${action.riskTier} risk` };
}

export const overBudget = (s: MissionState) => s.costUsd >= s.budgetUsd;

/* -------------------------------------------------------------- commands */

export type Command =
  | { type: "launch" }
  | { type: "decide"; requestId: string; decision: "approve" | "reject"; decidedBy: string; reason?: string }
  | { type: "pause"; reason?: string }
  | { type: "resume" }
  | { type: "kill"; reason?: string }
  | { type: "retry" };

export function applyCommand(state: MissionState, cmd: Command): Transition {
  switch (cmd.type) {
    case "launch": {
      if (state.status !== "draft") return same(state, `cannot launch a mission in status "${state.status}"`);
      return { state: { ...state, status: "launching", attempt: state.attempt + 1 }, effects: [{ type: "bridge.start" }] };
    }

    case "retry": {
      if (state.status !== "failed") return same(state, `retry is only available from "failed" (now "${state.status}")`);
      return {
        state: {
          ...initialState(state.policy, state.budgetUsd),
          status: "launching",
          attempt: state.attempt + 1,
        },
        effects: [{ type: "bridge.start" }],
      };
    }

    case "decide": {
      const approval = state.approvals.find((a) => a.requestId === cmd.requestId);
      if (!approval) return same(state, `unknown approval "${cmd.requestId}"`);
      if (approval.status !== "pending") return same(state, `approval "${cmd.requestId}" already ${approval.status}`);
      if (isTerminal(state.status)) return same(state, `mission is ${state.status}`);

      // HARD GATE: approving must never push the mission past its budget.
      if (cmd.decision === "approve") {
        const projected = state.costUsd + (approval.action.estimatedCostUsd || 0);
        if (projected > state.budgetUsd) {
          return same(
            state,
            `approval refused: projected cost $${projected.toFixed(4)} exceeds mission budget $${state.budgetUsd.toFixed(2)}`,
          );
        }
      }

      const approvals = state.approvals.map((a) =>
        a.requestId === cmd.requestId
          ? { ...a, status: (cmd.decision === "approve" ? "approved" : "rejected") as ApprovalStatus, decidedBy: cmd.decidedBy, reason: cmd.reason, auto: false }
          : a,
      );
      return {
        state: {
          ...state,
          approvals,
          blockedOn: state.blockedOn === cmd.requestId ? null : state.blockedOn,
          status: state.status === "awaiting_approval" ? "running" : state.status,
        },
        effects: [{ type: "bridge.decision", requestId: cmd.requestId, decision: cmd.decision, reason: cmd.reason }],
      };
    }

    case "pause": {
      if (!["running", "awaiting_approval", "launching"].includes(state.status)) {
        return same(state, `cannot pause from "${state.status}"`);
      }
      return {
        state: { ...state, status: "paused", pauseReason: cmd.reason ?? "paused by operator" },
        effects: [{ type: "bridge.control", action: "pause", reason: cmd.reason }],
      };
    }

    case "resume": {
      if (state.status !== "paused") return same(state, `cannot resume from "${state.status}"`);
      if (overBudget(state)) return same(state, "cannot resume: mission is at or over budget");
      return {
        state: { ...state, status: state.blockedOn ? "awaiting_approval" : "running", pauseReason: null },
        effects: [{ type: "bridge.control", action: "resume" }],
      };
    }

    case "kill": {
      if (isTerminal(state.status)) return same(state, `mission is already ${state.status}`);
      return {
        state: { ...state, status: "cancelled", pauseReason: cmd.reason ?? "killed by operator" },
        effects: [{ type: "bridge.control", action: "cancel", reason: cmd.reason }],
      };
    }
  }
}

/* ---------------------------------------------------------------- events */

/**
 * Fold a bridge event into mission state. Returns any effects the control
 * plane must perform as a result (e.g. auto-approving a low-risk action, or
 * pausing the runtime because the budget is spent).
 */
export function applyEvent(state: MissionState, ev: BridgeEvent): Transition {
  const s: MissionState = { ...state, eventCount: state.eventCount + 1 };

  switch (ev.kind) {
    case "run.started":
      return { state: { ...s, status: s.status === "cancelled" ? "cancelled" : "running", startedAt: ev.ts }, effects: [] };

    case "approval.requested": {
      if (s.approvals.some((a) => a.requestId === ev.action.requestId)) return { state: s, effects: [] }; // at-least-once delivery
      const verdict = evaluatePolicy(s, ev.action);
      const approval: ApprovalState = {
        requestId: ev.action.requestId,
        action: ev.action,
        status: verdict.autoApprove ? "approved" : "pending",
        auto: verdict.autoApprove,
        reason: verdict.reason,
        decidedBy: verdict.autoApprove ? "policy" : undefined,
      };
      const approvals = [...s.approvals, approval];
      if (verdict.autoApprove) {
        return {
          state: { ...s, approvals },
          effects: [{ type: "bridge.decision", requestId: ev.action.requestId, decision: "approve", reason: verdict.reason }],
        };
      }
      return {
        state: { ...s, approvals, blockedOn: ev.action.requestId, status: s.status === "paused" ? "paused" : "awaiting_approval" },
        effects: [],
      };
    }

    case "approval.resolved":
      return { state: { ...s, blockedOn: s.blockedOn === ev.requestId ? null : s.blockedOn }, effects: [] };

    case "usage": {
      const costUsd = round6(s.costUsd + ev.costUsd);
      const next = { ...s, costUsd };
      // BUDGET GUARD: the control plane pauses the runtime itself.
      if (costUsd >= s.budgetUsd && !isTerminal(s.status) && s.status !== "paused") {
        return {
          state: { ...next, status: "paused", pauseReason: `budget guard: $${costUsd.toFixed(4)} of $${s.budgetUsd.toFixed(2)} spent` },
          effects: [{ type: "bridge.control", action: "pause", reason: "budget exhausted" }],
        };
      }
      return { state: next, effects: [] };
    }

    case "artifact":
      return { state: { ...s, artifactCount: s.artifactCount + 1 }, effects: [] };

    case "run.completed":
      return {
        state: {
          ...s,
          status: "completed",
          completedAt: ev.ts,
          summary: ev.summary,
          result: ev.result,
          metricAchieved: ev.metricAchieved,
          blockedOn: null,
        },
        effects: [],
      };

    case "run.failed":
      return {
        state: { ...s, status: "failed", failure: ev.error, retryable: ev.retryable, completedAt: ev.ts, blockedOn: null },
        effects: [],
      };

    case "run.cancelled":
      return { state: { ...s, status: "cancelled", completedAt: ev.ts, blockedOn: null }, effects: [] };

    default:
      return { state: s, effects: [] };
  }
}

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;
