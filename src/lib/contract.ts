/**
 * Hermes Bridge Contract v1
 * =========================
 * The single, versioned boundary between Hermes OS (control plane) and a real
 * Hermes runtime. Anything Hermes-specific lives BEHIND this contract, on the
 * VPS side. The control plane only speaks these shapes.
 *
 * Transport: HTTP/JSON, `Authorization: Bearer <HERMES_BRIDGE_TOKEN>`.
 *
 *   GET  /v1/health                          -> HealthResponse
 *   POST /v1/runs                            -> StartRunResponse   (idempotent on runId)
 *   GET  /v1/runs/:runId                     -> RunSnapshot
 *   GET  /v1/runs/:runId/events?after=&wait=  -> EventPage  (long-poll, seq-ordered, at-least-once)
 *   POST /v1/runs/:runId/decisions           -> { ok: true }       (idempotent on requestId)
 *   POST /v1/runs/:runId/control             -> { ok: true }
 *
 * HARD RULE the runtime must honour:
 *   Before performing any side-effecting action the runtime MUST emit
 *   `approval.requested` and BLOCK. It may only proceed after receiving a
 *   matching `approve` decision on /decisions. The control plane will never
 *   send that decision unless its own state machine authorised it.
 */
import { z } from "zod";

export const BRIDGE_PROTOCOL_VERSION = "1.0" as const;

/* ------------------------------------------------------------------ mission */

export const ApprovalPolicySchema = z.enum([
  "manual_all", // every side-effecting action needs a human
  "auto_low_risk", // low-risk auto-approved by the control plane, medium/high need a human
  "manual_high_risk", // low+medium auto-approved, high always needs a human
]);
export type ApprovalPolicy = z.infer<typeof ApprovalPolicySchema>;

export const RiskTierSchema = z.enum(["low", "medium", "high"]);
export type RiskTier = z.infer<typeof RiskTierSchema>;

export const MissionContractSchema = z.object({
  goal: z.string().min(3).max(2000),
  successMetric: z.string().min(3).max(500),
  maxBudgetUsd: z.number().positive().max(1000),
  approvalPolicy: ApprovalPolicySchema,
  input: z.record(z.string(), z.unknown()).optional(),
});
export type MissionContract = z.infer<typeof MissionContractSchema>;

/* ------------------------------------------------------------------- events */

const base = { seq: z.number().int().nonnegative(), ts: z.string() };

export const ProposedActionSchema = z.object({
  requestId: z.string().min(1),
  kind: z.string().min(1), // e.g. "send_email", "shell", "http_post", "file_write"
  title: z.string().min(1),
  description: z.string().default(""),
  target: z.string().default(""), // what it touches: address, url, path
  riskTier: RiskTierSchema,
  /** Exact payload the runtime will execute. Rendered for the human. */
  preview: z.string().default(""),
  estimatedCostUsd: z.number().nonnegative().default(0),
});
export type ProposedAction = z.infer<typeof ProposedActionSchema>;

export const ArtifactRefSchema = z.object({
  name: z.string().min(1),
  mime: z.string().default("text/plain"),
  /** Inline content (small artifacts) or a bridge-relative URL. One is required. */
  content: z.string().optional(),
  url: z.string().optional(),
  bytes: z.number().int().nonnegative().default(0),
  sha256: z.string().optional(),
});
export type ArtifactRef = z.infer<typeof ArtifactRefSchema>;

export const BridgeEventSchema = z.discriminatedUnion("kind", [
  z.object({ ...base, kind: z.literal("run.started"), runtime: z.string().default("hermes") }),
  z.object({ ...base, kind: z.literal("step.started"), label: z.string() }),
  z.object({
    ...base,
    kind: z.literal("log"),
    level: z.enum(["debug", "info", "warn", "error"]).default("info"),
    message: z.string(),
  }),
  z.object({ ...base, kind: z.literal("tool.call"), tool: z.string(), summary: z.string().default("") }),
  z.object({
    ...base,
    kind: z.literal("tool.result"),
    tool: z.string(),
    ok: z.boolean(),
    summary: z.string().default(""),
  }),
  z.object({ ...base, kind: z.literal("approval.requested"), action: ProposedActionSchema }),
  z.object({
    ...base,
    kind: z.literal("approval.resolved"),
    requestId: z.string(),
    decision: z.enum(["approve", "reject"]),
  }),
  z.object({
    ...base,
    kind: z.literal("usage"),
    costUsd: z.number().nonnegative(),
    tokensIn: z.number().int().nonnegative().default(0),
    tokensOut: z.number().int().nonnegative().default(0),
  }),
  z.object({ ...base, kind: z.literal("artifact"), artifact: ArtifactRefSchema }),
  z.object({ ...base, kind: z.literal("run.failed"), error: z.string(), retryable: z.boolean().default(true) }),
  z.object({
    ...base,
    kind: z.literal("run.completed"),
    summary: z.string(),
    result: z.string().default(""),
    metricAchieved: z.boolean().default(false),
  }),
  z.object({ ...base, kind: z.literal("run.cancelled"), reason: z.string().default("") }),
]);
export type BridgeEvent = z.infer<typeof BridgeEventSchema>;
export type BridgeEventKind = BridgeEvent["kind"];

/* ---------------------------------------------------------------- responses */

export const RunStatusSchema = z.enum([
  "starting",
  "running",
  "awaiting_approval",
  "paused",
  "completed",
  "failed",
  "cancelled",
]);
export type BridgeRunStatus = z.infer<typeof RunStatusSchema>;

export const HealthResponseSchema = z.object({
  ok: z.literal(true),
  runtime: z.string(),
  protocol: z.string(),
  version: z.string().default("unknown"),
  capabilities: z.array(z.string()).default([]),
});
export type HealthResponse = z.infer<typeof HealthResponseSchema>;

export const StartRunRequestSchema = z.object({
  runId: z.string().min(1),
  mission: MissionContractSchema,
});
export type StartRunRequest = z.infer<typeof StartRunRequestSchema>;

export const StartRunResponseSchema = z.object({
  runId: z.string(),
  status: RunStatusSchema,
  acceptedAt: z.string(),
});

export const EventPageSchema = z.object({
  runId: z.string(),
  events: z.array(BridgeEventSchema),
  cursor: z.number().int().nonnegative(),
  status: RunStatusSchema,
});
export type EventPage = z.infer<typeof EventPageSchema>;

export const RunSnapshotSchema = z.object({
  runId: z.string(),
  status: RunStatusSchema,
  cursor: z.number().int().nonnegative(),
  usage: z.object({ costUsd: z.number().nonnegative(), tokensIn: z.number(), tokensOut: z.number() }),
  artifacts: z.array(ArtifactRefSchema).default([]),
});
export type RunSnapshot = z.infer<typeof RunSnapshotSchema>;

export const DecisionRequestSchema = z.object({
  requestId: z.string().min(1),
  decision: z.enum(["approve", "reject"]),
  reason: z.string().optional(),
  decidedBy: z.string().default("operator"),
});
export type DecisionRequest = z.infer<typeof DecisionRequestSchema>;

export const ControlRequestSchema = z.object({
  action: z.enum(["pause", "resume", "cancel"]),
  reason: z.string().optional(),
});
export type ControlRequest = z.infer<typeof ControlRequestSchema>;

export const OkSchema = z.object({ ok: z.literal(true) });
