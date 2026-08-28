import { listApprovals, listArtifacts, listEvents, loadState, type MissionRow } from "./repo";
import type { ApprovalState, MissionState } from "./machine";
import type { BridgeEvent } from "./contract";

export interface MissionView {
  mission: MissionRow;
  state: MissionState;
  events: Array<{ id: number; seq: number; kind: string; ts: string; payload: BridgeEvent }>;
  approvals: ApprovalState[];
  artifacts: ReturnType<typeof listArtifacts>;
  proof: OutcomeProof | null;
}

export interface OutcomeProof {
  goal: string;
  successMetric: string;
  metricAchieved: boolean;
  summary: string;
  result: string;
  durationMs: number | null;
  costUsd: number;
  budgetUsd: number;
  approvalsRequested: number;
  approvalsByHuman: number;
  approvalsAuto: number;
  approvalsRejected: number;
  artifacts: number;
  eventCount: number;
  attempt: number;
}

export function missionView(id: string): MissionView | null {
  const loaded = loadState(id);
  if (!loaded) return null;
  const { mission, state } = loaded;
  const events = listEvents(id, 0, 1000);
  const approvals = listApprovals(id);
  const artifacts = listArtifacts(id);
  return { mission, state, events, approvals, artifacts, proof: buildProof(mission, state, approvals, artifacts.length, events.length) };
}

export function buildProof(
  m: MissionRow,
  s: MissionState,
  approvals: ApprovalState[],
  artifacts: number,
  eventCount: number,
): OutcomeProof | null {
  if (s.status !== "completed") return null;
  const durationMs = s.startedAt && s.completedAt ? new Date(s.completedAt).getTime() - new Date(s.startedAt).getTime() : null;
  return {
    goal: m.goal,
    successMetric: m.successMetric,
    metricAchieved: s.metricAchieved,
    summary: s.summary ?? "",
    result: s.result ?? "",
    durationMs,
    costUsd: s.costUsd,
    budgetUsd: s.budgetUsd,
    approvalsRequested: approvals.length,
    approvalsByHuman: approvals.filter((a) => !a.auto && a.status === "approved").length,
    approvalsAuto: approvals.filter((a) => a.auto).length,
    approvalsRejected: approvals.filter((a) => a.status === "rejected").length,
    artifacts,
    eventCount,
    attempt: s.attempt,
  };
}
