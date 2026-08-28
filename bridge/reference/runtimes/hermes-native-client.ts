/**
 * Native Hermes API client.
 *
 * Pure wire-protocol layer for the REAL Hermes runtime's own HTTP/SSE API
 * (as described to us — see docs/ARCHITECTURE.md "Wiring the real Hermes").
 * No Bridge Contract types leak in here; no translation logic lives here.
 * That separation is deliberate: this file is the one place that knows the
 * native Hermes wire shapes, and `hermes-vps.ts` is the one place that
 * translates them into Bridge Contract v1 events.
 *
 * CONFIRMED against the real VPS (see docs/ARCHITECTURE.md):
 *   - POST /v1/runs takes `{input, session_id}` and returns `{run_id, ...}`
 *     with no `status` field observed — NativeStartResponseSchema treats
 *     `status` as optional accordingly.
 *   - GET /v1/runs/:id/events is SSE; each frame's JSON payload keys its
 *     discriminator as `event` (e.g. `message.delta`, `reasoning.available`,
 *     `run.completed`), not `type`. Every event also carries `run_id` and
 *     `timestamp`.
 *   - GET /v1/runs/:id returns `{object:"hermes.run", run_id, status, ...}`.
 *
 * STILL UNCONFIRMED — adjust here only, once verified:
 *   - Auth: sent as both `Authorization: Bearer <key>` and `X-API-Key: <key>`
 *     since the exact scheme Hermes reads was not confirmed. Drop the one
 *     that turns out to be unused once verified with curl.
 *   - Approval event shape and decision body field names (`approval_id` /
 *     `choice`) are our best-guess based on "approval choices: once,
 *     session, always, deny" — no approval event has been observed yet. If
 *     the real API rejects a decision call, the error message from
 *     `sendApproval` will include the exact HTTP status/body Hermes returned
 *     so the correct field names can be read off directly and fixed here.
 *
 * Every request is timed out and every error is redacted so the API key can
 * never reach a log line or the browser.
 */
import { z } from "zod";

export class NativeHermesError extends Error {
  constructor(
    message: string,
    readonly status = 0,
    readonly retryable = true,
  ) {
    super(message);
    this.name = "NativeHermesError";
  }
}

export interface NativeConfig {
  baseUrl: string;
  apiKey: string;
  requestTimeoutMs: number;
  sseIdleTimeoutMs: number;
  model?: string;
  provider?: string;
}

export function loadNativeConfig(): NativeConfig {
  const baseUrl = process.env.HERMES_NATIVE_API_URL;
  const apiKey = process.env.HERMES_NATIVE_API_KEY;
  if (!baseUrl) throw new NativeHermesError("HERMES_NATIVE_API_URL is not configured", 0, false);
  if (!apiKey) throw new NativeHermesError("HERMES_NATIVE_API_KEY is not configured", 0, false);
  return {
    baseUrl: baseUrl.replace(/\/$/, ""),
    apiKey,
    requestTimeoutMs: Number(process.env.HERMES_NATIVE_TIMEOUT_MS || 15_000),
    sseIdleTimeoutMs: Number(process.env.HERMES_NATIVE_SSE_IDLE_MS || 45_000),
    model: process.env.HERMES_NATIVE_MODEL || undefined,
    provider: process.env.HERMES_NATIVE_PROVIDER || undefined,
  };
}

/** Never let a secret reach a log line, a thrown error, or the browser. */
function redact(message: string, cfg: NativeConfig): string {
  return cfg.apiKey ? message.split(cfg.apiKey).join("***") : message;
}

function authHeaders(cfg: NativeConfig): Record<string, string> {
  return { authorization: `Bearer ${cfg.apiKey}`, "x-api-key": cfg.apiKey };
}

async function request<T>(
  cfg: NativeConfig,
  path: string,
  init: RequestInit,
  schema: z.ZodType<T>,
  timeoutMs = cfg.requestTimeoutMs,
): Promise<T> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(`${cfg.baseUrl}${path}`, {
      ...init,
      signal: ctl.signal,
      headers: { "content-type": "application/json", ...authHeaders(cfg), ...(init.headers || {}) },
    });
    const text = await res.text();
    if (!res.ok) {
      throw new NativeHermesError(
        redact(`native ${path} -> ${res.status}: ${text.slice(0, 400)}`, cfg),
        res.status,
        res.status >= 500 || res.status === 429,
      );
    }
    let json: unknown;
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      throw new NativeHermesError(`native ${path} returned non-JSON: ${text.slice(0, 200)}`, res.status, false);
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) {
      const issues = parsed.error.issues.map((i) => `${i.path.join(".") || "<root>"}: ${i.message}`).join("; ");
      throw new NativeHermesError(`native ${path} returned an unexpected shape (${issues})`, res.status, false);
    }
    return parsed.data;
  } catch (err) {
    if (err instanceof NativeHermesError) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    const timedOut = err instanceof Error && err.name === "AbortError";
    throw new NativeHermesError(redact(`native ${path} ${timedOut ? "timed out" : "unreachable"}: ${msg}`, cfg), 0, true);
  } finally {
    clearTimeout(timer);
  }
}

/* -------------------------------------------------------------- schemas */

/**
 * CONFIRMED against the real VPS: POST /v1/runs returns `{"run_id":"run_...",
 * ...}` with no `status` field in the observed response — make it optional
 * rather than fail the very first call of every real run.
 */
export const NativeStartResponseSchema = z
  .object({
    run_id: z.string().min(1),
    status: z.string().optional(),
  })
  .passthrough();
export type NativeStartResponse = z.infer<typeof NativeStartResponseSchema>;

/** Shape beyond `run_id`/`status` is unconfirmed; accept anything else. */
export const NativeRunSnapshotSchema = z
  .object({
    run_id: z.string().optional(),
    status: z.string().optional(),
  })
  .passthrough();
export type NativeRunSnapshot = z.infer<typeof NativeRunSnapshotSchema>;

/** Capabilities/health shapes are unconfirmed — accept anything JSON-shaped. */
const UnknownJson = z.union([z.record(z.string(), z.unknown()), z.array(z.unknown())]);
export type NativeCapabilities = z.infer<typeof UnknownJson>;
export type NativeHealth = z.infer<typeof UnknownJson>;

export const ApprovalChoiceSchema = z.enum(["once", "session", "always", "deny"]);
export type ApprovalChoice = z.infer<typeof ApprovalChoiceSchema>;

export interface StartRunInput {
  input: string;
  sessionId: string;
  model?: string;
  provider?: string;
  modelOptions?: Record<string, unknown>;
}

export interface NativeClient {
  startRun(input: StartRunInput): Promise<NativeStartResponse>;
  getRun(runId: string): Promise<NativeRunSnapshot>;
  stopRun(runId: string, reason?: string): Promise<void>;
  sendApproval(runId: string, approvalId: string, choice: ApprovalChoice, reason?: string): Promise<void>;
  getCapabilities(): Promise<NativeCapabilities>;
  getHealth(): Promise<NativeHealth>;
  /** Single connection attempt; yields parsed SSE frames until the stream ends or errors. Reconnection is the caller's job. */
  streamEvents(runId: string, signal: AbortSignal): AsyncGenerator<SseFrame>;
}

export interface SseFrame {
  event?: string;
  id?: string;
  data: string;
}

export function createNativeClient(cfg: NativeConfig): NativeClient {
  return {
    startRun: (input) =>
      request(
        cfg,
        "/v1/runs",
        {
          method: "POST",
          body: JSON.stringify({
            input: input.input,
            session_id: input.sessionId,
            ...(input.model ? { model: input.model } : {}),
            ...(input.provider ? { provider: input.provider } : {}),
            ...(input.modelOptions ? { model_options: input.modelOptions } : {}),
          }),
        },
        NativeStartResponseSchema,
        cfg.requestTimeoutMs,
      ),

    getRun: (runId) => request(cfg, `/v1/runs/${encodeURIComponent(runId)}`, { method: "GET" }, NativeRunSnapshotSchema),

    async stopRun(runId, reason) {
      await request(
        cfg,
        `/v1/runs/${encodeURIComponent(runId)}/stop`,
        { method: "POST", body: JSON.stringify({ reason: reason ?? "stopped by Hermes OS" }) },
        z.unknown(),
      );
    },

    async sendApproval(runId, approvalId, choice, reason) {
      await request(
        cfg,
        `/v1/runs/${encodeURIComponent(runId)}/approval`,
        {
          method: "POST",
          body: JSON.stringify({ approval_id: approvalId, choice, reason: reason ?? "" }),
        },
        z.unknown(),
      );
    },

    getCapabilities: () => request(cfg, "/v1/capabilities", { method: "GET" }, UnknownJson, 8_000),
    getHealth: () => request(cfg, "/v1/health", { method: "GET" }, UnknownJson, 8_000),

    async *streamEvents(runId, signal) {
      const res = await fetch(`${cfg.baseUrl}/v1/runs/${encodeURIComponent(runId)}/events`, {
        method: "GET",
        signal,
        headers: { accept: "text/event-stream", ...authHeaders(cfg) },
      });
      if (!res.ok || !res.body) {
        const text = res.body ? await res.text().catch(() => "") : "";
        throw new NativeHermesError(
          redact(`native SSE ${res.status}: ${text.slice(0, 300)}`, cfg),
          res.status,
          res.status >= 500 || res.status === 429,
        );
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let eventName: string | undefined;
      let dataLines: string[] = [];
      let id: string | undefined;

      function* flush(): Generator<SseFrame> {
        if (dataLines.length > 0) {
          yield { event: eventName, id, data: dataLines.join("\n") };
        }
        eventName = undefined;
        dataLines = [];
        id = undefined;
      }

      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });

          let idx: number;
          while ((idx = buffer.indexOf("\n")) >= 0) {
            const rawLine = buffer.slice(0, idx);
            buffer = buffer.slice(idx + 1);
            const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;

            if (line === "") {
              yield* flush();
              continue;
            }
            if (line.startsWith(":")) continue; // SSE comment/heartbeat
            const sep = line.indexOf(":");
            const field = sep === -1 ? line : line.slice(0, sep);
            const value_ = sep === -1 ? "" : line.slice(sep + 1).replace(/^ /, "");
            if (field === "event") eventName = value_;
            else if (field === "data") dataLines.push(value_);
            else if (field === "id") id = value_;
            // "retry" and unknown fields are ignored — reconnect timing is owned by the driver.
          }
        }
        yield* flush();
      } finally {
        reader.releaseLock();
      }
    },
  };
}
