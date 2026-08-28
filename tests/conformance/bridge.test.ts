import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Server } from "node:http";
import { runConformance, type Check } from "./suite";

const PORT = 8799;
const TOKEN = "conformance-token";

let server: Server;
let checks: Check[];

beforeAll(async () => {
  process.env.HERMES_BRIDGE_TOKEN = TOKEN;
  process.env.HERMES_BRIDGE_DRIVER = "conformance";
  process.env.HERMES_ARTIFACT_DIR = "./data/test-artifacts";
  const { start } = await import("../../bridge/reference/server");
  server = await start(PORT);
  checks = await runConformance(`http://127.0.0.1:${PORT}`, TOKEN);
}, 90_000);

afterAll(() => {
  server?.close();
});

describe("bridge contract conformance (reference server)", () => {
  it("runs every check", () => {
    expect(checks.length).toBeGreaterThanOrEqual(10);
  });

  it("passes every check", () => {
    const failures = checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`);
    expect(failures).toEqual([]);
  });
});
