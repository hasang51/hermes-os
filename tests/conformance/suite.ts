/**
 * Hermes Bridge conformance suite.
 *
 * Point it at ANY implementation of the Hermes Bridge Contract - the reference
 * server, or the real bridge on your VPS - and it proves the five things the
 * control plane depends on:
 *
 *   1. authenticated health, correct protocol version
 *   2. a run emits real, seq-ordered events
 *   3. the approval gate actually BLOCKS (no side effect while pending)
 *   4. approve resumes and yields a real artifact
 *   5. reject stops the action, and cancel terminates the run
 */
import { HermesBridge } from "../../src/lib/bridge/client";
import type { BridgeEvent, MissionContract } from "../../src/lib/contract";

export interface Check {
  name: string;
  ok: boolean;
  detail: string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const mission = (goal: string): MissionContract => ({
  goal,
  successMetric: "a signed report artifact exists",
  maxBudgetUsd: 5,
  approvalPolicy: "manual_all",
});

async function drain(bridge: HermesBridge, runId: string, until: (e: BridgeEvent[]) => boolean, ms = 15_000) {
  const all: BridgeEvent[] = [];
  let cursor = 0;
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const page = await bridge.events(runId, cursor, 1_000);
    if (page.events.length) {
      all.push(...page.events);
      cursor = page.cursor;
      if (until(all)) return { events: all, cursor, status: page.status };
    }
    if (["completed", "failed", "cancelled"].includes(page.status) && until(all)) {
      return { events: all, cursor, status: page.status };
    }
    await sleep(120);
  }
  return { events: all, cursor, status: "timeout" as const };
}

export async function runConformance(baseUrl: string, token: string): Promise<Check[]> {
  const bridge = new HermesBridge({ baseUrl, token });
  const checks: Check[] = [];
  const add = (name: string, ok: boolean, detail = "") => checks.push({ name, ok, detail });
  const stamp = Date.now();

  /* 1 - health ------------------------------------------------------------ */
  try {
    const h = await bridge.health();
    add("health responds with protocol 1.0", h.protocol === "1.0", `runtime=${h.runtime} protocol=${h.protocol}`);
    add("health advertises the approval-gate capability", h.capabilities.includes("approval-gate"), h.capabilities.join(","));
  } catch (e) {
    add("health responds with protocol 1.0", false, String(e));
    return checks;
  }

  /* 2 - auth is enforced -------------------------------------------------- */
  try {
    const res = await fetch(`${baseUrl}/v1/runs`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer definitely-wrong" },
      body: JSON.stringify({ runId: "auth-probe", mission: mission("auth probe") }),
    });
    add("rejects a bad bearer token", res.status === 401, `status ${res.status}`);
  } catch (e) {
    add("rejects a bad bearer token", false, String(e));
  }

  /* 3 - the gate holds ---------------------------------------------------- */
  const gateRun = `conf_gate_${stamp}`;
  try {
    await bridge.startRun(gateRun, mission("Produce a verified host report"));
    const got = await drain(bridge, gateRun, (evs) => evs.some((e) => e.kind === "approval.requested"));
    const req = got.events.find((e) => e.kind === "approval.requested");
    add("emits at least 3 real events before the gate", got.events.length >= 3, `${got.events.length} events`);
    add("requests approval before its side effect", !!req, req ? (req as never as { action: { title: string } }).action.title : "no approval.requested seen");

    // hold the gate and prove nothing executed
    await sleep(1_200);
    const after = await bridge.events(gateRun, got.cursor, 500);
    const executed = [...got.events, ...after.events].some(
      (e) => (e.kind === "tool.result" && /write|send|post|delete/i.test(e.tool)) || e.kind === "artifact" || e.kind === "run.completed",
    );
    add("performs NO side effect while approval is pending", !executed, executed ? "a write/artifact/completion leaked through the gate" : "gate held");
    add("reports awaiting_approval status", after.status === "awaiting_approval", `status=${after.status}`);

    /* 4 - approve resumes, artifact appears ------------------------------- */
    if (req) {
      const requestId = (req as never as { action: { requestId: string } }).action.requestId;
      await bridge.decide(gateRun, { requestId, decision: "approve", decidedBy: "conformance", reason: "test" });
      const done = await drain(bridge, gateRun, (evs) => evs.some((e) => e.kind === "run.completed" || e.kind === "run.failed"), 20_000);
      const artifact = done.events.find((e) => e.kind === "artifact");
      const completed = done.events.find((e) => e.kind === "run.completed");
      add("resumes after approve and completes", !!completed, completed ? (completed as never as { summary: string }).summary.slice(0, 90) : "no run.completed");
      add("produces a real artifact", !!artifact, artifact ? (artifact as never as { artifact: { name: string; bytes: number } }).artifact.name : "none");
      add("reports metered usage", done.events.some((e) => e.kind === "usage"), "");
    }
  } catch (e) {
    add("approval gate flow", false, String(e));
  }

  /* 5 - reject blocks the action ------------------------------------------ */
  const rejRun = `conf_reject_${stamp}`;
  try {
    await bridge.startRun(rejRun, mission("Produce a verified host report"));
    const got = await drain(bridge, rejRun, (evs) => evs.some((e) => e.kind === "approval.requested"));
    const req = got.events.find((e) => e.kind === "approval.requested");
    if (req) {
      const requestId = (req as never as { action: { requestId: string } }).action.requestId;
      await bridge.decide(rejRun, { requestId, decision: "reject", decidedBy: "conformance", reason: "no" });
      const done = await drain(bridge, rejRun, (evs) => evs.some((e) => e.kind === "run.completed" || e.kind === "run.failed"), 15_000);
      const artifact = done.events.find((e) => e.kind === "artifact");
      add("reject prevents the side effect", !artifact, artifact ? "artifact was produced despite reject" : "no artifact, as required");
    } else {
      add("reject prevents the side effect", false, "never reached the gate");
    }
  } catch (e) {
    add("reject prevents the side effect", false, String(e));
  }

  /* 6 - idempotent decisions + cancel -------------------------------------- */
  const cancelRun = `conf_cancel_${stamp}`;
  try {
    await bridge.startRun(cancelRun, mission("Produce a verified host report"));
    await drain(bridge, cancelRun, (evs) => evs.some((e) => e.kind === "approval.requested"));
    await bridge.control(cancelRun, { action: "cancel", reason: "conformance" });
    const snap = await drain(bridge, cancelRun, (evs) => evs.some((e) => e.kind === "run.cancelled" || e.kind === "run.failed"), 10_000);
    add("cancel terminates the run", snap.events.some((e) => e.kind === "run.cancelled" || e.kind === "run.failed"), `status=${snap.status}`);
  } catch (e) {
    add("cancel terminates the run", false, String(e));
  }

  return checks;
}
