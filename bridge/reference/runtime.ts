/**
 * Runtime driver interface for the Hermes Bridge.
 *
 * The bridge server implements the wire contract. A *driver* implements the
 * one thing the bridge cannot know: how to actually run a mission on a
 * particular Hermes deployment. Add a driver, keep the contract.
 *
 * Every driver gets a RunChannel. The two rules a driver MUST obey:
 *   1. Emit events through `ch.emit` as they happen (never batch at the end).
 *   2. Before ANY side-effecting action, `await ch.requestApproval(action)`
 *      and honour the answer. A rejected action must not run.
 */
import type { MissionContract, ProposedAction, ArtifactRef } from "../../src/lib/contract";

export interface RunChannel {
  runId: string;
  mission: MissionContract;
  emit(ev: DriverEvent): void;
  /** Blocks until the control plane decides. Resolves true only on approve. */
  requestApproval(action: Omit<ProposedAction, "requestId"> & { requestId?: string }): Promise<boolean>;
  artifact(a: ArtifactRef): void;
  usage(costUsd: number, tokensIn?: number, tokensOut?: number): void;
  log(message: string, level?: "debug" | "info" | "warn" | "error"): void;
  step(label: string): void;
  /** Resolves when the run is not paused. Drivers should await this between steps. */
  gate(): Promise<void>;
  /** True once the control plane has cancelled the run. */
  cancelled(): boolean;
}

export type DriverEvent =
  | { kind: "step.started"; label: string }
  | { kind: "log"; level?: "debug" | "info" | "warn" | "error"; message: string }
  | { kind: "tool.call"; tool: string; summary?: string }
  | { kind: "tool.result"; tool: string; ok: boolean; summary?: string };

export interface RunOutcome {
  summary: string;
  result: string;
  metricAchieved: boolean;
}

export interface HermesRuntimeDriver {
  readonly name: string;
  /**
   * Advertised capabilities. "pause-resume" must only be listed when the
   * driver can honestly halt the underlying runtime's progress — the bridge
   * server refuses a pause control request for any driver that omits it,
   * rather than silently accepting a pause it cannot deliver.
   */
  readonly capabilities: string[];
  run(ch: RunChannel): Promise<RunOutcome>;
  /** Optional connectivity probe for the bridge's own /v1/health. Must never throw. */
  health?(): Promise<{ ok: boolean; detail?: string }>;
}
