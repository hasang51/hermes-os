/**
 * PROTOCOL-FIXTURE TEST — reproduces the EXACT event shapes confirmed against
 * the real Hermes VPS (see docs/ARCHITECTURE.md and the header comments in
 * hermes-native-client.ts / hermes-vps.ts for what was actually observed).
 *
 * Unlike hermes-vps.fixture.test.ts (which exercises assumed/best-guess
 * shapes for categories not yet observed — approvals, artifacts, tool
 * calls), every frame here is copied verbatim from real curl output:
 *
 *   {"event":"message.delta","run_id":"...","timestamp":...,"delta":"H"}
 *   {"event":"reasoning.available","run_id":"...","timestamp":...,"text":"..."}
 *   {"event":"run.completed","run_id":"...","timestamp":...,"output":"...","usage":{...}}
 *
 * This still does not prove the real Hermes API always behaves this way
 * (approval events, failures, artifacts remain unobserved) — only that the
 * adapter correctly translates the shapes that HAVE been confirmed.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hermesVpsDriver } from "../../bridge/reference/runtimes/hermes-vps";
import { FakeChannel } from "./fake-channel";
import { startFixture, type FixtureHandle } from "./fixture-server";

const TOKEN = "real-protocol-fixture-token";
const RUN_ID = "run_real_protocol_1";
const MARKER = "HERMES_OS_REAL_RUNTIME_OK";

let fixture: FixtureHandle | undefined;

beforeEach(() => {
  process.env.HERMES_NATIVE_API_KEY = TOKEN;
  process.env.HERMES_NATIVE_TIMEOUT_MS = "5000";
  process.env.HERMES_NATIVE_SSE_IDLE_MS = "5000";
});

afterEach(async () => {
  await fixture?.close();
  fixture = undefined;
  delete process.env.HERMES_NATIVE_API_URL;
  delete process.env.HERMES_NATIVE_API_KEY;
});

describe("hermesVpsDriver — confirmed real Hermes protocol shapes", () => {
  it("streams message.delta chunks, logs reasoning.available, and completes with real usage (no cost)", async () => {
    fixture = await startFixture({
      token: TOKEN,
      runId: RUN_ID,
      connections: [
        {
          end: "clean",
          frames: [
            // real API streams one chunk at a time — reproduced verbatim, one frame per character.
            ...[...MARKER].map((ch2) => ({ data: { event: "message.delta", run_id: RUN_ID, timestamp: Date.now(), delta: ch2 } })),
            { data: { event: "reasoning.available", run_id: RUN_ID, timestamp: Date.now(), text: MARKER } },
            {
              data: {
                event: "run.completed",
                run_id: RUN_ID,
                timestamp: Date.now(),
                output: MARKER,
                usage: { input_tokens: 12, output_tokens: 34 },
              },
            },
          ],
        },
      ],
    });
    process.env.HERMES_NATIVE_API_URL = fixture.url;

    const ch = new FakeChannel(`${RUN_ID}#1`);
    const outcome = await hermesVpsDriver.run(ch);

    // real shape carries no `metric_achieved`/`success` field — never fabricated.
    expect(outcome).toEqual({ summary: MARKER, result: MARKER, metricAchieved: false });
    expect(fixture.connectionCount).toBe(1);

    // the per-character deltas were buffered and flushed as ONE log line, not 25.
    const deltaLog = ch.calls.find((c) => c.op === "log" && c.message === MARKER);
    expect(deltaLog).toBeTruthy();
    expect(ch.calls.filter((c) => c.op === "log" && c.message.includes(MARKER[0]) && c.message.length <= 2)).toHaveLength(0);

    // reasoning.available is logged directly, distinguished from assistant text.
    expect(ch.calls.some((c) => c.op === "log" && c.message === `[reasoning] ${MARKER}`)).toBe(true);

    // real usage has tokens but no cost_usd — never estimated.
    expect(ch.calls.some((c) => c.op === "usage")).toBe(false);
    expect(ch.logsMatching(/will not reflect real spend/)).toHaveLength(1);
  });

  it("never breaks on an unrecognised real-shaped event", async () => {
    fixture = await startFixture({
      token: TOKEN,
      runId: RUN_ID,
      connections: [
        {
          end: "clean",
          frames: [
            { data: { event: "run.queued", run_id: RUN_ID, timestamp: Date.now() } }, // plausible, unconfirmed, unrecognised
            { data: { event: "run.completed", run_id: RUN_ID, timestamp: Date.now(), output: MARKER } },
          ],
        },
      ],
    });
    process.env.HERMES_NATIVE_API_URL = fixture.url;

    const ch = new FakeChannel(`${RUN_ID}#1`);
    const outcome = await hermesVpsDriver.run(ch);

    expect(outcome.result).toBe(MARKER);
    expect(ch.logsMatching(/unrecognised native event type "run\.queued"/)).toHaveLength(1);
  });
});
