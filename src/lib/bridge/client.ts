import {
  BRIDGE_PROTOCOL_VERSION,
  ControlRequestSchema,
  DecisionRequestSchema,
  EventPageSchema,
  HealthResponseSchema,
  RunSnapshotSchema,
  StartRunResponseSchema,
  type ControlRequest,
  type DecisionRequest,
  type EventPage,
  type HealthResponse,
  type MissionContract,
  type RunSnapshot,
} from "../contract";

export class BridgeError extends Error {
  constructor(message: string, readonly status = 0, readonly retryable = true) {
    super(message);
    this.name = "BridgeError";
  }
}

export interface BridgeConfig {
  baseUrl: string;
  token: string;
}

export function bridgeConfig(): BridgeConfig {
  const baseUrl = process.env.HERMES_BRIDGE_URL;
  const token = process.env.HERMES_BRIDGE_TOKEN;
  if (!baseUrl) throw new BridgeError("HERMES_BRIDGE_URL is not configured", 0, false);
  if (!token) throw new BridgeError("HERMES_BRIDGE_TOKEN is not configured", 0, false);
  return { baseUrl: baseUrl.replace(/\/$/, ""), token };
}

/**
 * Typed client for the Hermes Bridge Contract. This is the ONLY module in the
 * control plane that performs Hermes I/O. Swapping runtimes means pointing
 * HERMES_BRIDGE_URL somewhere else - no other file changes.
 */
export class HermesBridge {
  constructor(private readonly cfg: BridgeConfig = bridgeConfig()) {}

  private async call<T>(path: string, init: RequestInit, parse: (j: unknown) => T, timeoutMs = 15_000): Promise<T> {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const res = await fetch(`${this.cfg.baseUrl}${path}`, {
        ...init,
        signal: ctl.signal,
        cache: "no-store",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${this.cfg.token}`,
          "x-hermes-protocol": BRIDGE_PROTOCOL_VERSION,
          ...(init.headers || {}),
        },
      });
      const text = await res.text();
      if (!res.ok) {
        throw new BridgeError(
          `bridge ${path} -> ${res.status}: ${text.slice(0, 300)}`,
          res.status,
          res.status >= 500 || res.status === 429,
        );
      }
      let json: unknown;
      try {
        json = text ? JSON.parse(text) : {};
      } catch {
        throw new BridgeError(`bridge ${path} returned non-JSON: ${text.slice(0, 200)}`, res.status, false);
      }
      return parse(json);
    } catch (err) {
      if (err instanceof BridgeError) throw err;
      const msg = err instanceof Error ? err.message : String(err);
      throw new BridgeError(`bridge ${path} unreachable: ${msg}`, 0, true);
    } finally {
      clearTimeout(timer);
    }
  }

  health(): Promise<HealthResponse> {
    return this.call("/v1/health", { method: "GET" }, (j) => HealthResponseSchema.parse(j), 8_000);
  }

  startRun(runId: string, mission: MissionContract) {
    return this.call(
      "/v1/runs",
      { method: "POST", body: JSON.stringify({ runId, mission }) },
      (j) => StartRunResponseSchema.parse(j),
      20_000,
    );
  }

  /** Long-poll. `wait` is a hint to the bridge; it may return early with zero events. */
  events(runId: string, after: number, wait = 10_000): Promise<EventPage> {
    return this.call(
      `/v1/runs/${encodeURIComponent(runId)}/events?after=${after}&wait=${wait}`,
      { method: "GET" },
      (j) => EventPageSchema.parse(j),
      wait + 10_000,
    );
  }

  snapshot(runId: string): Promise<RunSnapshot> {
    return this.call(`/v1/runs/${encodeURIComponent(runId)}`, { method: "GET" }, (j) => RunSnapshotSchema.parse(j));
  }

  decide(runId: string, body: DecisionRequest) {
    return this.call(
      `/v1/runs/${encodeURIComponent(runId)}/decisions`,
      { method: "POST", body: JSON.stringify(DecisionRequestSchema.parse(body)) },
      () => true,
    );
  }

  control(runId: string, body: ControlRequest) {
    return this.call(
      `/v1/runs/${encodeURIComponent(runId)}/control`,
      { method: "POST", body: JSON.stringify(ControlRequestSchema.parse(body)) },
      () => true,
    );
  }
}
