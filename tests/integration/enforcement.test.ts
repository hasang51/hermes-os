/**
 * Integration: the control plane against a real bridge process.
 *
 * These tests are the enforcement proof. They assert on the FILESYSTEM, not on
 * UI state: while an approval is pending the side effect must not exist.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Server } from "node:http";
import { existsSync, rmSync } from "node:fs";
import { resolve } from "node:path";

const PORT = 8801;
const TOKEN = "integration-token";
const ART_DIR = resolve("./data/it-artifacts");
const DB = resolve("./data/it.db");

let server: Server;
let repo: typeof import("../../src/lib/repo");
let orchestrator: typeof import("../../src/lib/orchestrator").orchestrator;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn: () => boolean, ms = 15_000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (fn()) return true;
    await sleep(100);
  }
  return false;
}

const contract = (over: Partial<Parameters<typeof repo.createMission>[0]> = {}) => ({
  title: "Integration mission",
  goal: "Inspect the runtime host and publish a signed report artifact.",
  successMetric: "A signed report artifact exists",
  maxBudgetUsd: 1,
  approvalPolicy: "manual_all" as const,
  ...over,
});

beforeAll(async () => {
  for (const p of [DB, `${DB}-wal`, `${DB}-shm`]) rmSync(p, { force: true });
  rmSync(ART_DIR, { recursive: true, force: true });

  process.env.HERMES_BRIDGE_TOKEN = TOKEN;
  process.env.HERMES_BRIDGE_URL = `http://127.0.0.1:${PORT}`;
  process.env.HERMES_BRIDGE_DRIVER = "conformance";
  process.env.HERMES_ARTIFACT_DIR = ART_DIR;
  process.env.HERMES_OS_DB = DB;

  server = await (await import("../../bridge/reference/server")).start(PORT);
  repo = await import("../../src/lib/repo");
  orchestrator = (await import("../../src/lib/orchestrator")).orchestrator;
}, 60_000);

afterAll(() => {
  server?.close();
});

describe("approval enforcement (control plane + real bridge)", () => {
  it("holds the side effect until a human approves, then lets it through", async () => {
    const m = repo.createMission(contract());
    expect((await orchestrator.command(m.id, { type: "launch" })).ok).toBe(true);

    // >= 3 real events arrive
    expect(await waitFor(() => repo.countEvents(m.id) >= 3)).toBe(true);

    // the mission blocks
    expect(await waitFor(() => repo.loadState(m.id)!.state.status === "awaiting_approval")).toBe(true);
    const pending = repo.listApprovals(m.id).filter((a) => a.status === "pending");
    expect(pending).toHaveLength(1);

    // THE PROOF: nothing has happened on disk while it is pending
    const target = resolve(ART_DIR, `${m.id.replace(/[^a-zA-Z0-9_-]/g, "_")}_1.md`);
    await sleep(1_000);
    expect(existsSync(target)).toBe(false);
    expect(repo.listArtifacts(m.id)).toHaveLength(0);
    expect(repo.loadState(m.id)!.state.status).toBe("awaiting_approval");

    // approve -> the runtime resumes and performs the real write
    const res = await orchestrator.command(m.id, {
      type: "decide",
      requestId: pending[0].requestId,
      decision: "approve",
      decidedBy: "test",
    });
    expect(res.ok).toBe(true);

    expect(await waitFor(() => repo.loadState(m.id)!.state.status === "completed", 20_000)).toBe(true);
    expect(existsSync(target)).toBe(true);

    const artifacts = repo.listArtifacts(m.id);
    expect(artifacts).toHaveLength(1);
    expect(artifacts[0].sha256).toMatch(/^[a-f0-9]{64}$/);

    const state = repo.loadState(m.id)!.state;
    expect(state.metricAchieved).toBe(true);
    expect(state.costUsd).toBeGreaterThan(0);
    expect(state.startedAt).toBeTruthy();
    expect(state.completedAt).toBeTruthy();
  }, 60_000);

  it("rejecting an action leaves nothing behind", async () => {
    const m = repo.createMission(contract({ title: "Rejected mission" }));
    await orchestrator.command(m.id, { type: "launch" });
    expect(await waitFor(() => repo.loadState(m.id)!.state.status === "awaiting_approval")).toBe(true);

    const [pending] = repo.listApprovals(m.id).filter((a) => a.status === "pending");
    await orchestrator.command(m.id, { type: "decide", requestId: pending.requestId, decision: "reject", decidedBy: "test", reason: "no" });

    expect(await waitFor(() => repo.loadState(m.id)!.state.status === "completed", 20_000)).toBe(true);
    const target = resolve(ART_DIR, `${m.id.replace(/[^a-zA-Z0-9_-]/g, "_")}_1.md`);
    expect(existsSync(target)).toBe(false);
    expect(repo.listArtifacts(m.id)).toHaveLength(0);
    expect(repo.loadState(m.id)!.state.metricAchieved).toBe(false);
  }, 60_000);

  it("survives a control-plane restart mid-approval (state is persisted)", async () => {
    const m = repo.createMission(contract({ title: "Persistence mission" }));
    await orchestrator.command(m.id, { type: "launch" });
    expect(await waitFor(() => repo.loadState(m.id)!.state.status === "awaiting_approval")).toBe(true);

    // simulate a refresh/restart: re-read purely from storage
    const reloaded = repo.loadState(m.id)!;
    expect(reloaded.state.status).toBe("awaiting_approval");
    expect(reloaded.state.blockedOn).toBeTruthy();
    expect(repo.listEvents(m.id, 0).length).toBeGreaterThanOrEqual(3);

    await orchestrator.command(m.id, { type: "kill" });
    expect(repo.loadState(m.id)!.state.status).toBe("cancelled");
  }, 60_000);

  it("fails, records the reason, and retries into a fresh attempt", async () => {
    const m = repo.createMission(contract({ title: "Failing mission", goal: "FORCE_FAIL — prove the failure path is real and retryable." }));
    await orchestrator.command(m.id, { type: "launch" });

    expect(await waitFor(() => repo.loadState(m.id)!.state.status === "failed", 20_000)).toBe(true);
    const failed = repo.loadState(m.id)!.state;
    expect(failed.failure).toMatch(/FORCE_FAIL/);
    expect(failed.retryable).toBe(true);

    const retry = await orchestrator.command(m.id, { type: "retry" });
    expect(retry.ok).toBe(true);
    expect(await waitFor(() => repo.loadState(m.id)!.state.status === "failed", 20_000)).toBe(true);
    expect(repo.loadState(m.id)!.state.attempt).toBe(2);
  }, 60_000);

  it("auto-approves low risk under policy, and the human is never asked", async () => {
    // The conformance driver proposes a medium-risk write, so manual_high_risk
    // must release it by policy with no pending approval at any point.
    const m = repo.createMission(contract({ title: "Policy mission", approvalPolicy: "manual_high_risk" }));
    await orchestrator.command(m.id, { type: "launch" });

    expect(await waitFor(() => repo.loadState(m.id)!.state.status === "completed", 25_000)).toBe(true);
    const approvals = repo.listApprovals(m.id);
    expect(approvals).toHaveLength(1);
    expect(approvals[0]).toMatchObject({ status: "approved", auto: true, decidedBy: "policy" });
    expect(repo.listArtifacts(m.id)).toHaveLength(1);
  }, 60_000);

  it("refuses a human approve that would breach the budget ceiling", async () => {
    const m = repo.createMission(contract({ title: "Budget mission", maxBudgetUsd: 0.005 }));
    await orchestrator.command(m.id, { type: "launch" });
    expect(await waitFor(() => repo.loadState(m.id)!.state.status === "awaiting_approval")).toBe(true);

    const [pending] = repo.listApprovals(m.id).filter((a) => a.status === "pending");
    // the proposed write estimates $0.01, over the $0.005 ceiling
    const res = await orchestrator.command(m.id, { type: "decide", requestId: pending.requestId, decision: "approve", decidedBy: "test" });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/exceeds mission budget/);

    await sleep(500);
    const target = resolve(ART_DIR, `${m.id.replace(/[^a-zA-Z0-9_-]/g, "_")}_1.md`);
    expect(existsSync(target)).toBe(false);
    await orchestrator.command(m.id, { type: "kill" });
  }, 60_000);
});
