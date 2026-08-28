/**
 * PROTOCOL-FIXTURE SERVER — not real-Hermes proof.
 *
 * This reproduces our ASSUMED shape of the native Hermes API (as documented
 * in bridge/reference/runtimes/hermes-native-client.ts) so the hermes-vps
 * adapter can be exercised without a live VPS. It proves the adapter behaves
 * correctly against that assumed protocol. It does NOT prove the real Hermes
 * API matches these assumptions — that can only be confirmed by running
 * `npm run conformance` against the real bridge once hermes-vps is deployed,
 * and by the curl checks in docs/ARCHITECTURE.md.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

export interface SseFrameSpec {
  event?: string;
  id?: string;
  data: unknown;
}

export interface ConnectionScript {
  frames: SseFrameSpec[];
  /** "clean" ends the response normally (no terminal event -> driver reconnects). "abort" destroys the socket. */
  end: "clean" | "abort";
  /** Delay before the first frame, letting a test observe the gate holding. */
  delayMs?: number;
}

export interface FixtureOptions {
  token: string;
  runId: string;
  connections: ConnectionScript[];
  finalStatus?: Record<string, unknown>;
  capabilities?: unknown;
}

export interface FixtureHandle {
  server: Server;
  url: string;
  approvalCalls: Array<{ approval_id: string; choice: string; reason?: string }>;
  stopCalls: Array<{ reason?: string }>;
  connectionCount: number;
  close(): Promise<void>;
}

function send(res: ServerResponse, code: number, body: unknown) {
  res.writeHead(code, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (c) => (data += c));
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

export async function startFixture(opts: FixtureOptions): Promise<FixtureHandle> {
  const approvalCalls: Array<{ approval_id: string; choice: string; reason?: string }> = [];
  const stopCalls: Array<{ reason?: string }> = [];
  let connectionCount = 0;

  const authed = (req: IncomingMessage) =>
    req.headers.authorization === `Bearer ${opts.token}` || req.headers["x-api-key"] === opts.token;

  const server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url || "/", "http://fixture.local");
      const path = url.pathname;

      if (path === "/v1/health") return send(res, 200, { ok: true });
      if (path === "/v1/capabilities") return send(res, 200, opts.capabilities ?? { pause: false });

      if (!authed(req)) return send(res, 401, { error: "unauthorized" });

      if (path === "/v1/runs" && req.method === "POST") {
        await readBody(req);
        return send(res, 202, { status: "started", run_id: opts.runId });
      }

      if (path === `/v1/runs/${opts.runId}/events` && req.method === "GET") {
        const idx = Math.min(connectionCount, opts.connections.length - 1);
        connectionCount += 1;
        const script = opts.connections[idx];

        res.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
          connection: "keep-alive",
        });

        if (script.delayMs) await sleep(script.delayMs);
        for (const frame of script.frames) {
          if (frame.event) res.write(`event: ${frame.event}\n`);
          if (frame.id) res.write(`id: ${frame.id}\n`);
          res.write(`data: ${JSON.stringify(frame.data)}\n\n`);
          await sleep(15);
        }

        if (script.end === "abort") req.socket.destroy();
        else res.end();
        return;
      }

      if (path === `/v1/runs/${opts.runId}/approval` && req.method === "POST") {
        const body = (await readBody(req)) as { approval_id: string; choice: string; reason?: string };
        approvalCalls.push(body);
        return send(res, 200, { ok: true });
      }

      if (path === `/v1/runs/${opts.runId}/stop` && req.method === "POST") {
        const body = (await readBody(req)) as { reason?: string };
        stopCalls.push(body);
        return send(res, 200, { ok: true });
      }

      if (path === `/v1/runs/${opts.runId}` && req.method === "GET") {
        return send(res, 200, { run_id: opts.runId, status: "running", ...(opts.finalStatus ?? {}) });
      }

      return send(res, 404, { error: "not found" });
    })().catch((err) => {
      try {
        send(res, 500, { error: String(err) });
      } catch {
        /* response may already be streaming; nothing to do */
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;

  return {
    server,
    url: `http://127.0.0.1:${port}`,
    approvalCalls,
    stopCalls,
    get connectionCount() {
      return connectionCount;
    },
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
