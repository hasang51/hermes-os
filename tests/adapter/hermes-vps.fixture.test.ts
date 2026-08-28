/**
 * PROTOCOL-FIXTURE TESTS for the hermes-vps adapter — NOT real-Hermes proof.
 *
 * These run the real hermesVpsDriver against a local HTTP/SSE server that
 * reproduces our ASSUMED native Hermes wire shape (see the header comment in
 * bridge/reference/runtimes/hermes-native-client.ts for exactly what is
 * assumed and why). They prove the adapter translates that assumed protocol
 * correctly, enforces the approval gate, never fabricates cost or artifacts,
 * and survives a dropped connection without double-applying events.
 *
 * They do NOT prove the real Hermes API matches these assumptions. That is
 * confirmed separately with `npm run conformance` against the real bridge,
 * and the curl checks in docs/ARCHITECTURE.md.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hermesVpsDriver } from "../../bridge/reference/runtimes/hermes-vps";
import { FakeChannel } from "./fake-channel";
import { startFixture, type FixtureHandle } from "./fixture-server";

const TOKEN = "fixture-token";
const RUN_ID = "run_fixture_1";

let fixture: FixtureHandle | undefined;

beforeEach(() => {
  process.env.HERMES_NATIVE_API_KEY = TOKEN;
  process.env.HERMES_NATIVE_TIMEOUT_MS = "5000";
  process.env.HERMES_NATIVE_SSE_IDLE_MS = "5000";
  delete process.env.HERMES_NATIVE_MODEL;
  delete process.env.HERMES_NATIVE_PROVIDER;
});

afterEach(async () => {
  await fixture?.close();
  fixture = undefined;
  delete process.env.HERMES_NATIVE_API_URL;
  delete process.env.HERMES_NATIVE_API_KEY;
});

describe("hermesVpsDriver — capability honesty", () => {
  it("never declares pause-resume: only stop is confirmed on the native API", () => {
    expect(hermesVpsDriver.capabilities).not.toContain("pause-resume");
    expect(hermesVpsDriver.capabilities).toContain("cancel");
  });
});

describe("hermesVpsDriver — health probe", () => {
  it("reports reachable when the native API answers /v1/health", async () => {
    fixture = await startFixture({ token: TOKEN, runId: RUN_ID, connections: [{ frames: [], end: "clean" }] });
    process.env.HERMES_NATIVE_API_URL = fixture.url;
    const health = await hermesVpsDriver.health!();
    expect(health.ok).toBe(true);
  });

  it("never throws, and reports unreachable when the native API is down", async () => {
    process.env.HERMES_NATIVE_API_URL = "http://127.0.0.1:1"; // nothing listens on port 1
    const health = await hermesVpsDriver.health!();
    expect(health.ok).toBe(false);
    expect(health.detail).toBeTruthy();
  });
});

describe("hermesVpsDriver — golden path against the assumed protocol", () => {
  it("translates events, blocks on the approval gate, and reports a real outcome", async () => {
    fixture = await startFixture({
      token: TOKEN,
      runId: RUN_ID,
      connections: [
        {
          end: "clean",
          frames: [
            { data: { type: "tool_call", tool: "os.inspect", summary: "reading host facts" } },
            { data: { type: "tool_result", tool: "os.inspect", ok: true, summary: "done" } },
            { data: { type: "usage", cost_usd: 0.002, tokens_in: 120, tokens_out: 40 } },
            {
              data: {
                type: "approval_request",
                approval_id: "appr_1",
                action: "file_write",
                title: "Write report",
                target: "/opt/hermes/out/report.md",
                risk: "medium",
                preview: "# Report",
                estimated_cost_usd: 0.01,
              },
            },
            { data: { type: "artifact", name: "report.md", content: "# Report body", mime: "text/markdown", sha256: "abc123" } },
            { data: { type: "run.completed", summary: "Wrote report", result: "sha256=abc123", metric_achieved: true } },
          ],
        },
      ],
    });
    process.env.HERMES_NATIVE_API_URL = fixture.url;

    const ch = new FakeChannel(`${RUN_ID}#1`);
    const outcome = await hermesVpsDriver.run(ch);

    expect(outcome).toEqual({ summary: "Wrote report", result: "sha256=abc123", metricAchieved: true });

    // the driver also emits its own instrumentation around starting the native
    // run (tool "hermes.runs.start"), so match on the fixture's own tool name.
    const toolCall = ch.calls.find((c) => c.op === "emit" && c.kind === "tool.call" && c.tool === "os.inspect");
    expect(toolCall).toMatchObject({ tool: "os.inspect" });

    const approval = ch.calls.find((c) => c.op === "requestApproval");
    expect(approval).toMatchObject({
      requestId: "native:appr_1",
      kind: "file_write",
      title: "Write report",
      target: "/opt/hermes/out/report.md",
      riskTier: "medium",
      estimatedCostUsd: 0.01,
    });

    // the decision reached native Hermes as the confirmed "once" choice
    expect(fixture.approvalCalls).toEqual([{ approval_id: "appr_1", choice: "once", reason: "" }]);

    // sequencing: the approval decision was sent to native Hermes strictly
    // before the artifact/completion frames were processed (the for-await
    // loop cannot advance past `handleApproval`'s awaits).
    const approvalIdx = ch.calls.findIndex((c) => c.op === "requestApproval");
    const artifactIdx = ch.calls.findIndex((c) => c.op === "artifact");
    expect(approvalIdx).toBeGreaterThanOrEqual(0);
    expect(artifactIdx).toBeGreaterThan(approvalIdx);

    const usage = ch.calls.find((c) => c.op === "usage");
    expect(usage).toMatchObject({ costUsd: 0.002, tokensIn: 120, tokensOut: 40 });

    const artifact = ch.calls.find((c) => c.op === "artifact");
    expect(artifact).toMatchObject({ name: "report.md", content: "# Report body", sha256: "abc123" });
  });

  it("translates a reject decision to the confirmed native 'deny' choice", async () => {
    fixture = await startFixture({
      token: TOKEN,
      runId: RUN_ID,
      connections: [
        {
          end: "clean",
          frames: [
            { data: { type: "approval_request", approval_id: "appr_2", action: "shell", title: "Run cleanup script" } },
            { data: { type: "run.completed", summary: "stopped after rejection", result: "", metric_achieved: false } },
          ],
        },
      ],
    });
    process.env.HERMES_NATIVE_API_URL = fixture.url;

    const ch = new FakeChannel(`${RUN_ID}#1`);
    ch.decision = false; // operator/policy rejects
    await hermesVpsDriver.run(ch);

    expect(fixture.approvalCalls).toEqual([{ approval_id: "appr_2", choice: "deny", reason: "rejected by Hermes OS operator/policy" }]);
  });
});

describe("hermesVpsDriver — never fabricates cost", () => {
  it("does not call ch.usage() when native Hermes reports no cost figure", async () => {
    fixture = await startFixture({
      token: TOKEN,
      runId: RUN_ID,
      connections: [
        {
          end: "clean",
          frames: [
            { data: { type: "usage", tokens_in: 10, tokens_out: 5 } }, // no cost_usd
            { data: { type: "run.completed", summary: "done", result: "", metric_achieved: true } },
          ],
        },
      ],
    });
    process.env.HERMES_NATIVE_API_URL = fixture.url;

    const ch = new FakeChannel(`${RUN_ID}#1`);
    await hermesVpsDriver.run(ch);

    expect(ch.calls.some((c) => c.op === "usage")).toBe(false);
    expect(ch.logsMatching(/will not reflect real spend/)).toHaveLength(1);
  });
});

describe("hermesVpsDriver — never fabricates artifacts", () => {
  it("refuses to record an artifact with no verifiable content or url", async () => {
    fixture = await startFixture({
      token: TOKEN,
      runId: RUN_ID,
      connections: [
        {
          end: "clean",
          frames: [
            { data: { type: "artifact", name: "mystery.txt" } }, // no content, no url
            { data: { type: "run.completed", summary: "done", result: "", metric_achieved: false } },
          ],
        },
      ],
    });
    process.env.HERMES_NATIVE_API_URL = fixture.url;

    const ch = new FakeChannel(`${RUN_ID}#1`);
    await hermesVpsDriver.run(ch);

    expect(ch.calls.some((c) => c.op === "artifact")).toBe(false);
    expect(ch.logsMatching(/not recorded as an artifact/)).toHaveLength(1);
  });
});

describe("hermesVpsDriver — fails closed on an unverifiable approval", () => {
  it("throws rather than skip a gate it cannot safely correlate", async () => {
    fixture = await startFixture({
      token: TOKEN,
      runId: RUN_ID,
      connections: [{ end: "clean", frames: [{ data: { type: "approval_request" } }] }], // no id at all
    });
    process.env.HERMES_NATIVE_API_URL = fixture.url;

    const ch = new FakeChannel(`${RUN_ID}#1`);
    await expect(hermesVpsDriver.run(ch)).rejects.toThrow(/no correlation id/);
  });

  it("throws when an approval has an id but describes nothing to approve", async () => {
    fixture = await startFixture({
      token: TOKEN,
      runId: RUN_ID,
      connections: [{ end: "clean", frames: [{ data: { type: "approval_request", approval_id: "appr_3" } }] }],
    });
    process.env.HERMES_NATIVE_API_URL = fixture.url;

    const ch = new FakeChannel(`${RUN_ID}#1`);
    await expect(hermesVpsDriver.run(ch)).rejects.toThrow(/refusing to surface an unverifiable gate/);
  });
});

describe("hermesVpsDriver — cancellation forwards to native stop", () => {
  it("stops the native run and never opens the event stream once already cancelled", async () => {
    fixture = await startFixture({
      token: TOKEN,
      runId: RUN_ID,
      connections: [{ end: "clean", frames: [{ data: { type: "tool_call", tool: "noop" } }] }],
    });
    process.env.HERMES_NATIVE_API_URL = fixture.url;

    const ch = new FakeChannel(`${RUN_ID}#1`);
    ch.setCancelled(true);

    await expect(hermesVpsDriver.run(ch)).rejects.toThrow(/cancelled/);
    expect(fixture.stopCalls).toHaveLength(1);
    expect(fixture.connectionCount).toBe(0);
  });
});

describe("hermesVpsDriver — reconnects without double-applying events", () => {
  it("dedupes replayed frames by their stable SSE id across a dropped connection", async () => {
    fixture = await startFixture({
      token: TOKEN,
      runId: RUN_ID,
      connections: [
        {
          end: "abort", // simulate a dropped connection
          frames: [
            { id: "e1", data: { type: "tool_call", tool: "step.one" } },
            { id: "e2", data: { type: "tool_result", tool: "step.one", ok: true } },
          ],
        },
        {
          end: "clean",
          frames: [
            // the reconnect replays e1/e2 (as a real at-least-once server might)
            { id: "e1", data: { type: "tool_call", tool: "step.one" } },
            { id: "e2", data: { type: "tool_result", tool: "step.one", ok: true } },
            { id: "e3", data: { type: "usage", cost_usd: 0.001 } },
            { id: "e4", data: { type: "run.completed", summary: "done", result: "ok", metric_achieved: true } },
          ],
        },
      ],
    });
    process.env.HERMES_NATIVE_API_URL = fixture.url;

    const ch = new FakeChannel(`${RUN_ID}#1`);
    const outcome = await hermesVpsDriver.run(ch);

    expect(outcome.metricAchieved).toBe(true);
    expect(fixture.connectionCount).toBe(2);

    // filtered to the fixture's own tool, excluding the driver's separate
    // "hermes.runs.start" instrumentation around POST /v1/runs.
    const toolCalls = ch.calls.filter((c) => c.op === "emit" && c.kind === "tool.call" && c.tool === "step.one");
    const toolResults = ch.calls.filter((c) => c.op === "emit" && c.kind === "tool.result" && c.tool === "step.one");
    const usages = ch.calls.filter((c) => c.op === "usage");
    expect(toolCalls).toHaveLength(1);
    expect(toolResults).toHaveLength(1);
    expect(usages).toHaveLength(1);
  }, 15_000);
});

describe("hermesVpsDriver — an unexpected native stop is never reported as success", () => {
  it("fails rather than guess an outcome when Hermes stops on its own", async () => {
    fixture = await startFixture({
      token: TOKEN,
      runId: RUN_ID,
      connections: [{ end: "clean", frames: [{ data: { type: "stopped" } }] }],
    });
    process.env.HERMES_NATIVE_API_URL = fixture.url;

    const ch = new FakeChannel(`${RUN_ID}#1`);
    await expect(hermesVpsDriver.run(ch)).rejects.toThrow(/stopped the run unexpectedly/);
  });
});
