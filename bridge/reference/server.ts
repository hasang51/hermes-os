/**
 * Hermes Bridge - reference server (deploy this on the VPS next to Hermes).
 *
 * It implements the Hermes Bridge Contract v1 exactly, and delegates the
 * actual mission execution to a driver (see ./runtime.ts). Authentication is a
 * single bearer token; run it behind your reverse proxy on TLS.
 *
 *   HERMES_BRIDGE_TOKEN=...  HERMES_BRIDGE_PORT=8787 \
 *   HERMES_BRIDGE_DRIVER=conformance  tsx bridge/reference/server.ts
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { BRIDGE_PROTOCOL_VERSION, type BridgeEvent, type MissionContract, type ArtifactRef, type ProposedAction } from "../../src/lib/contract";
import { MissionContractSchema } from "../../src/lib/contract";
import type { HermesRuntimeDriver, RunChannel } from "./runtime";
import { loadDriver } from "./drivers";

const PORT = Number(process.env.HERMES_BRIDGE_PORT || 8787);
// SECURITY: Node's http.Server.listen(port) with no host binds to ALL
// interfaces by default. The bridge carries the native Hermes API key and
// the power to approve real side effects, so it must never be reachable
// from the public internet. Default to loopback; a VPS reachable over
// Tailscale sets this to its Tailscale IP (`tailscale ip -4`), never 0.0.0.0.
const HOST = process.env.HERMES_BRIDGE_HOST || "127.0.0.1";
const TOKEN = process.env.HERMES_BRIDGE_TOKEN || "";
const DRIVER_NAME = process.env.HERMES_BRIDGE_DRIVER || "conformance";

type Status = "starting" | "running" | "awaiting_approval" | "paused" | "completed" | "failed" | "cancelled";

interface Waiter {
  resolve: (approved: boolean) => void;
}

class Run {
  events: BridgeEvent[] = [];
  status: Status = "starting";
  artifacts: ArtifactRef[] = [];
  usage = { costUsd: 0, tokensIn: 0, tokensOut: 0 };
  paused = false;
  cancelledFlag = false;
  seq = 0;
  /** Approval requests the runtime is blocked on. */
  waiters = new Map<string, Waiter>();
  decisions = new Map<string, "approve" | "reject">();
  private wakeups: Array<() => void> = [];
  private resumeWaiters: Array<() => void> = [];

  constructor(readonly runId: string, readonly mission: MissionContract) {}

  push(partial: Omit<BridgeEvent, "seq" | "ts"> & { kind: BridgeEvent["kind"] }) {
    const ev = { ...partial, seq: ++this.seq, ts: new Date().toISOString() } as BridgeEvent;
    this.events.push(ev);
    for (const w of this.wakeups.splice(0)) w();
    return ev;
  }

  /** Long-poll support: resolve as soon as an event past `after` exists. */
  waitForEvents(after: number, ms: number): Promise<void> {
    if (this.events.some((e) => e.seq > after)) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(done, ms);
      function done() {
        clearTimeout(timer);
        resolve();
      }
      this.wakeups.push(done);
    });
  }

  pause() {
    this.paused = true;
  }

  resume() {
    this.paused = false;
    for (const r of this.resumeWaiters.splice(0)) r();
  }

  awaitResume(): Promise<void> {
    if (!this.paused) return Promise.resolve();
    return new Promise((resolve) => this.resumeWaiters.push(resolve));
  }
}

const runs = new Map<string, Run>();

/* ------------------------------------------------------------ execution */

function channelFor(run: Run): RunChannel {
  return {
    runId: run.runId,
    mission: run.mission,
    emit: (ev) => {
      if (ev.kind === "log") run.push({ kind: "log", level: ev.level ?? "info", message: ev.message } as never);
      else if (ev.kind === "step.started") run.push({ kind: "step.started", label: ev.label } as never);
      else if (ev.kind === "tool.call") run.push({ kind: "tool.call", tool: ev.tool, summary: ev.summary ?? "" } as never);
      else run.push({ kind: "tool.result", tool: ev.tool, ok: ev.ok, summary: ev.summary ?? "" } as never);
    },
    log: (message, level = "info") => run.push({ kind: "log", level, message } as never),
    step: (label) => run.push({ kind: "step.started", label } as never),
    usage: (costUsd, tokensIn = 0, tokensOut = 0) => {
      run.usage.costUsd += costUsd;
      run.usage.tokensIn += tokensIn;
      run.usage.tokensOut += tokensOut;
      run.push({ kind: "usage", costUsd, tokensIn, tokensOut } as never);
    },
    artifact: (a) => {
      run.artifacts.push(a);
      run.push({ kind: "artifact", artifact: a } as never);
    },
    gate: async () => {
      await run.awaitResume();
    },
    cancelled: () => run.cancelledFlag,
    requestApproval: (input) => {
      const action: ProposedAction = {
        requestId: input.requestId ?? `req_${randomUUID().slice(0, 8)}`,
        kind: input.kind,
        title: input.title,
        description: input.description ?? "",
        target: input.target ?? "",
        riskTier: input.riskTier,
        preview: input.preview ?? "",
        estimatedCostUsd: input.estimatedCostUsd ?? 0,
      };
      // THE GATE: emit and block. Nothing after this line runs until the
      // control plane answers. This is what makes approval enforceable.
      run.status = "awaiting_approval";
      run.push({ kind: "approval.requested", action } as never);

      const already = run.decisions.get(action.requestId);
      if (already) return Promise.resolve(already === "approve");

      return new Promise<boolean>((resolve) => {
        run.waiters.set(action.requestId, {
          resolve: (approved) => {
            run.status = "running";
            resolve(approved);
          },
        });
      });
    },
  };
}

async function execute(run: Run, driver: HermesRuntimeDriver) {
  run.status = "running";
  run.push({ kind: "run.started", runtime: driver.name } as never);
  try {
    const outcome = await driver.run(channelFor(run));
    if (run.cancelledFlag) {
      run.status = "cancelled";
      run.push({ kind: "run.cancelled", reason: "cancelled by control plane" } as never);
      return;
    }
    run.status = "completed";
    run.push({
      kind: "run.completed",
      summary: outcome.summary,
      result: outcome.result,
      metricAchieved: outcome.metricAchieved,
    } as never);
  } catch (err) {
    if (run.cancelledFlag) {
      run.status = "cancelled";
      run.push({ kind: "run.cancelled", reason: "cancelled by control plane" } as never);
      return;
    }
    run.status = "failed";
    run.push({ kind: "run.failed", error: err instanceof Error ? err.message : String(err), retryable: true } as never);
  }
}

/* ----------------------------------------------------------------- http */

function send(res: ServerResponse, code: number, body: unknown) {
  const json = JSON.stringify(body);
  res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(json);
}

function readBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (c) => {
      data += c;
      if (data.length > 1_000_000) reject(new Error("payload too large"));
    });
    req.on("end", () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on("error", reject);
  });
}

const authed = (req: IncomingMessage) => !TOKEN || req.headers.authorization === `Bearer ${TOKEN}`;

export async function handle(req: IncomingMessage, res: ServerResponse, driver: HermesRuntimeDriver) {
  const url = new URL(req.url || "/", `http://localhost:${PORT}`);
  const path = url.pathname;

  if (path === "/v1/health" && req.method === "GET") {
    if (!authed(req)) return send(res, 401, { error: "unauthorized" });
    // A driver-level health() probe (e.g. hermes-vps checking the native API)
    // is informational only: the bridge itself is up either way, but a
    // failed probe is surfaced rather than silently swallowed, since a green
    // bridge health pill must not imply a reachable real runtime it never checked.
    const runtimeHealth = driver.health ? await driver.health().catch((e) => ({ ok: false, detail: String(e) })) : undefined;
    return send(res, 200, {
      ok: true,
      runtime: driver.name,
      protocol: BRIDGE_PROTOCOL_VERSION,
      version: process.env.HERMES_BRIDGE_VERSION || "reference-1.0",
      capabilities: driver.capabilities,
      ...(runtimeHealth ? { runtimeReachable: runtimeHealth.ok, runtimeDetail: runtimeHealth.detail } : {}),
    });
  }

  if (!authed(req)) return send(res, 401, { error: "unauthorized" });

  if (path === "/v1/runs" && req.method === "POST") {
    const body = (await readBody(req)) as { runId?: string; mission?: unknown };
    if (!body.runId) return send(res, 400, { error: "runId required" });
    const parsed = MissionContractSchema.safeParse(body.mission);
    if (!parsed.success) return send(res, 400, { error: "invalid mission contract", detail: parsed.error.issues });

    const existing = runs.get(body.runId);
    if (existing) return send(res, 200, { runId: existing.runId, status: existing.status, acceptedAt: new Date().toISOString() });

    const run = new Run(body.runId, parsed.data);
    runs.set(body.runId, run);
    void execute(run, driver);
    return send(res, 202, { runId: run.runId, status: "starting", acceptedAt: new Date().toISOString() });
  }

  const m = path.match(/^\/v1\/runs\/([^/]+)(\/events|\/decisions|\/control)?$/);
  if (m) {
    const run = runs.get(decodeURIComponent(m[1]));
    if (!run) return send(res, 404, { error: "unknown run" });
    const sub = m[2];

    if (!sub && req.method === "GET") {
      return send(res, 200, {
        runId: run.runId,
        status: run.status,
        cursor: run.seq,
        usage: run.usage,
        artifacts: run.artifacts,
      });
    }

    if (sub === "/events" && req.method === "GET") {
      const after = Number(url.searchParams.get("after") || 0);
      const wait = Math.min(Number(url.searchParams.get("wait") || 0), 25_000);
      if (wait > 0) await run.waitForEvents(after, wait);
      const events = run.events.filter((e) => e.seq > after);
      return send(res, 200, {
        runId: run.runId,
        events,
        cursor: events.length ? events[events.length - 1].seq : after,
        status: run.status,
      });
    }

    if (sub === "/decisions" && req.method === "POST") {
      const body = (await readBody(req)) as { requestId?: string; decision?: string };
      if (!body.requestId || (body.decision !== "approve" && body.decision !== "reject")) {
        return send(res, 400, { error: "requestId and decision(approve|reject) required" });
      }
      if (run.decisions.has(body.requestId)) return send(res, 200, { ok: true }); // idempotent
      run.decisions.set(body.requestId, body.decision);
      run.push({ kind: "approval.resolved", requestId: body.requestId, decision: body.decision } as never);
      const waiter = run.waiters.get(body.requestId);
      if (waiter) {
        run.waiters.delete(body.requestId);
        waiter.resolve(body.decision === "approve");
      }
      return send(res, 200, { ok: true });
    }

    if (sub === "/control" && req.method === "POST") {
      const body = (await readBody(req)) as { action?: string; reason?: string };
      if (body.action === "pause") {
        // CAPABILITY HONESTY: fail closed rather than accept a pause the
        // driver cannot actually deliver (e.g. hermes-vps, where the native
        // API confirms only `stop`). A silent 200 here would let the state
        // machine mark the mission "paused" while the real runtime keeps
        // running unattended — exactly the false claim this guards against.
        if (!driver.capabilities.includes("pause-resume")) {
          return send(res, 409, {
            error: `runtime "${driver.name}" does not support pause/resume (only: ${driver.capabilities.join(", ")}); use cancel instead`,
          });
        }
        run.pause();
        run.status = "paused";
      } else if (body.action === "resume") {
        run.status = "running";
        run.resume();
      } else if (body.action === "cancel") {
        run.cancelledFlag = true;
        run.resume();
        for (const [id, w] of run.waiters) {
          run.waiters.delete(id);
          w.resolve(false);
        }
      } else {
        return send(res, 400, { error: "action must be pause|resume|cancel" });
      }
      return send(res, 200, { ok: true });
    }
  }

  return send(res, 404, { error: "not found" });
}

export async function start(port = PORT, host = HOST) {
  const driver = await loadDriver(DRIVER_NAME);
  const server = createServer((req, res) => {
    handle(req, res, driver).catch((err) => send(res, 500, { error: err instanceof Error ? err.message : String(err) }));
  });
  await new Promise<void>((r) => server.listen(port, host, r));
  console.log(`[hermes-bridge] driver=${driver.name} protocol=${BRIDGE_PROTOCOL_VERSION} listening on ${host}:${port}`);
  return server;
}

const isMain = process.argv[1] && process.argv[1].endsWith("server.ts");
if (isMain) void start();
