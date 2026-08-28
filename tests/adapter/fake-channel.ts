import type { ArtifactRef, MissionContract, ProposedAction } from "../../src/lib/contract";
import type { DriverEvent, RunChannel } from "../../bridge/reference/runtime";

export type RecordedCall =
  | ({ op: "emit" } & DriverEvent)
  | { op: "log"; message: string; level: "debug" | "info" | "warn" | "error" }
  | { op: "step"; label: string }
  | { op: "usage"; costUsd: number; tokensIn: number; tokensOut: number }
  | ({ op: "artifact" } & ArtifactRef)
  | ({ op: "requestApproval" } & Omit<ProposedAction, "requestId"> & { requestId?: string });

const defaultMission: MissionContract = {
  goal: "Fixture-driven adapter test mission",
  successMetric: "adapter translates native events correctly",
  maxBudgetUsd: 5,
  approvalPolicy: "manual_all",
};

/** Test double for RunChannel — records every call the driver makes. */
export class FakeChannel implements RunChannel {
  runId: string;
  mission: MissionContract;
  calls: RecordedCall[] = [];
  decision: boolean | ((action: Omit<ProposedAction, "requestId">) => boolean) = true;
  private cancelledFlag = false;

  constructor(runId: string, mission: Partial<MissionContract> = {}) {
    this.runId = runId;
    this.mission = { ...defaultMission, ...mission };
  }

  emit(ev: DriverEvent) {
    this.calls.push({ op: "emit", ...ev });
  }
  log(message: string, level: "debug" | "info" | "warn" | "error" = "info") {
    this.calls.push({ op: "log", message, level });
  }
  step(label: string) {
    this.calls.push({ op: "step", label });
  }
  usage(costUsd: number, tokensIn = 0, tokensOut = 0) {
    this.calls.push({ op: "usage", costUsd, tokensIn, tokensOut });
  }
  artifact(a: ArtifactRef) {
    this.calls.push({ op: "artifact", ...a });
  }
  async gate() {
    /* never paused in these tests */
  }
  cancelled() {
    return this.cancelledFlag;
  }
  setCancelled(v: boolean) {
    this.cancelledFlag = v;
  }
  async requestApproval(action: Omit<ProposedAction, "requestId"> & { requestId?: string }) {
    this.calls.push({ op: "requestApproval", ...action });
    return typeof this.decision === "function" ? this.decision(action) : this.decision;
  }

  logsMatching(re: RegExp) {
    return this.calls.filter((c): c is Extract<RecordedCall, { op: "log" }> => c.op === "log" && re.test(c.message));
  }
}
