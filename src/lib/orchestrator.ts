/**
 * Mission orchestrator.
 *
 * Owns the loop: pull real events from the Hermes bridge -> fold them through
 * the deterministic state machine -> persist -> dispatch the effects the
 * machine authorised. Approval and budget enforcement happen here and in
 * machine.ts, never in the runtime and never in a model.
 */
import { bus, missionTopic } from "./bus";
import { BridgeError, HermesBridge } from "./bridge/client";
import { MissionContractSchema, type BridgeEvent } from "./contract";
import {
  applyCommand,
  applyEvent,
  isTerminal,
  type Command,
  type Effect,
  type MissionState,
} from "./machine";
import * as repo from "./repo";

const POLL_WAIT_MS = 8_000;
const BACKOFF_MS = 1_500;
const MAX_CONSECUTIVE_ERRORS = 5;

export interface CommandResult {
  ok: boolean;
  error?: string;
  status?: number;
}

class Orchestrator {
  private readonly loops = new Map<string, Promise<void>>();
  private bridgeFactory: () => HermesBridge = () => new HermesBridge();

  /** Test seam: inject a bridge client. */
  setBridgeFactory(f: () => HermesBridge) {
    this.bridgeFactory = f;
  }

  /* --------------------------------------------------------- commands */

  async command(missionId: string, cmd: Command, actor = "operator"): Promise<CommandResult> {
    const loaded = repo.loadState(missionId);
    if (!loaded) return { ok: false, error: "mission not found", status: 404 };

    if (cmd.type === "retry") repo.resetRunHistory(missionId);

    const t = applyCommand(loaded.state, cmd);
    if (t.rejected) return { ok: false, error: t.rejected, status: 409 };

    repo.saveState(missionId, t.state);
    this.notify(missionId);

    try {
      await this.dispatch(missionId, t.state, t.effects, actor);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.fail(missionId, `bridge error: ${message}`, err instanceof BridgeError ? err.retryable : true);
      return { ok: false, error: message, status: 502 };
    }

    if (cmd.type === "launch" || cmd.type === "retry") this.ensureLoop(missionId);
    return { ok: true };
  }

  /* ---------------------------------------------------------- effects */

  private async dispatch(missionId: string, state: MissionState, effects: Effect[], actor: string) {
    if (effects.length === 0) return;
    const bridge = this.bridgeFactory();
    const mission = repo.getMission(missionId)!;

    for (const effect of effects) {
      switch (effect.type) {
        case "bridge.start": {
          const contract = MissionContractSchema.parse({
            goal: mission.goal,
            successMetric: mission.successMetric,
            maxBudgetUsd: mission.maxBudgetUsd,
            approvalPolicy: mission.approvalPolicy,
          });
          const res = await bridge.startRun(runIdFor(mission.id, state.attempt), contract);
          repo.setRuntimeLabel(missionId, `bridge:${res.status}`);
          break;
        }
        case "bridge.decision":
          await bridge.decide(runIdFor(mission.id, state.attempt), {
            requestId: effect.requestId,
            decision: effect.decision,
            reason: effect.reason,
            decidedBy: actor,
          });
          break;
        case "bridge.control":
          await bridge.control(runIdFor(mission.id, state.attempt), { action: effect.action, reason: effect.reason });
          break;
      }
    }
  }

  /* ------------------------------------------------------------- loop */

  ensureLoop(missionId: string) {
    if (this.loops.has(missionId)) return;
    const p = this.runLoop(missionId).finally(() => this.loops.delete(missionId));
    this.loops.set(missionId, p);
  }

  /** Restart loops for missions left in flight by a server restart. */
  resumeAll() {
    for (const id of repo.listActiveMissionIds()) this.ensureLoop(id);
  }

  private async runLoop(missionId: string) {
    let errors = 0;

    for (;;) {
      const loaded = repo.loadState(missionId);
      if (!loaded || isTerminal(loaded.state.status)) return;

      const mission = loaded.mission;
      const runId = runIdFor(missionId, loaded.state.attempt);

      try {
        const bridge = this.bridgeFactory();
        const page = await bridge.events(runId, mission.bridgeCursor, POLL_WAIT_MS);
        errors = 0;

        if (page.events.length > 0) {
          await this.ingest(missionId, page.events);
          repo.setCursor(missionId, page.cursor);
          this.notify(missionId);
        }

        const after = repo.loadState(missionId);
        if (!after || isTerminal(after.state.status)) return;
        if (page.events.length === 0) await sleep(300);
      } catch (err) {
        errors += 1;
        const message = err instanceof Error ? err.message : String(err);
        if (errors >= MAX_CONSECUTIVE_ERRORS) {
          this.fail(missionId, `lost contact with Hermes bridge after ${errors} attempts: ${message}`, true);
          return;
        }
        await sleep(BACKOFF_MS * errors);
      }
    }
  }

  /** Fold a batch of real bridge events into the mission. */
  private async ingest(missionId: string, events: BridgeEvent[]) {
    for (const ev of events) {
      const loaded = repo.loadState(missionId);
      if (!loaded) return;

      const isNew = repo.appendEvent(missionId, ev);
      if (!isNew) continue; // at-least-once delivery: ignore replays

      if (ev.kind === "artifact") repo.saveArtifact(missionId, ev.artifact);

      const t = applyEvent(loaded.state, ev);
      repo.saveState(missionId, t.state);

      if (t.effects.length > 0) {
        try {
          await this.dispatch(missionId, t.state, t.effects, "policy");
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          this.fail(missionId, `failed to deliver control decision to Hermes: ${message}`, true);
          return;
        }
      }
    }
  }

  /* ------------------------------------------------------------ helpers */

  private fail(missionId: string, error: string, retryable: boolean) {
    const loaded = repo.loadState(missionId);
    if (!loaded || isTerminal(loaded.state.status)) return;
    repo.saveState(missionId, {
      ...loaded.state,
      status: "failed",
      failure: error,
      retryable,
      completedAt: new Date().toISOString(),
      blockedOn: null,
    });
    this.notify(missionId);
  }

  private notify(missionId: string) {
    bus.publish(missionTopic(missionId), JSON.stringify({ at: Date.now() }));
  }
}

export function runIdFor(missionId: string, attempt: number) {
  return `${missionId}#${attempt}`;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const g = globalThis as unknown as { __hermesOrchestrator?: Orchestrator };
export const orchestrator: Orchestrator = (g.__hermesOrchestrator ??= new Orchestrator());
export type { Orchestrator };
