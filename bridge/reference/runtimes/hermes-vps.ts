/**
 * hermes-vps driver — the REAL adapter for the 24/7 Hermes runtime on the VPS.
 *
 * This file only TRANSLATES. All native Hermes wire concerns (auth, timeouts,
 * SSE parsing) live in ./hermes-native-client.ts; all approval/budget
 * authority lives in src/lib/machine.ts, untouched by this file. This driver
 * cannot approve anything — it can only relay a request and carry out the
 * decision the control plane already made.
 *
 * Lifecycle:
 *   1. START     POST /v1/runs with a prompt built from the mission contract.
 *   2. EVENTS    Consume the real SSE stream, reconnecting on drop with a
 *                dedup guard so a reconnect can never double-apply an event.
 *   3. GATE      An approval-shaped native event blocks this driver on
 *                `ch.requestApproval` — the same gate every driver uses —
 *                then relays the verdict to Hermes as `once` or `deny`.
 *   4. USAGE     Reported only when Hermes emits a real number. If Hermes
 *                never reports cost, no `usage` event is emitted (never
 *                estimated), and a single log line says so.
 *   5. RESULT    Only a terminal native event (or, failing that, one
 *                fallback status poll) may report success. An inconclusive
 *                stream end is reported as a failure, never a fabricated win.
 *
 * CAPABILITY HONESTY — pause/resume:
 *   The native API confirmed so far exposes `stop`, not `pause`/`resume`. This
 *   driver therefore does NOT declare "pause-resume" in its capabilities.
 *   bridge/reference/server.ts refuses a "pause" control action for any
 *   driver that hasn't declared that capability (see its /control handler) —
 *   the mission then fails closed with an honest message instead of a UI that
 *   silently claims a pause that never reached the real runtime. "cancel"
 *   always works: it is translated to the confirmed native `stop` endpoint.
 *   If a future `GET /v1/capabilities` probe proves real pause support, add
 *   "pause-resume" to the array below and implement it for real — do not
 *   flip it on speculatively.
 *
 * EVENT SHAPES — CONFIRMED against the real VPS:
 *   The discriminator key is `event`, NOT `type` (e.g.
 *   `{"event":"message.delta","run_id":"...","timestamp":...,"delta":"H"}`).
 *   Confirmed event names: `message.delta` (a streaming text chunk — buffered
 *   here and flushed as one log line, since a real run streams one per
 *   character/token and a bridge event per delta would flood the timeline),
 *   `reasoning.available` (a complete text, logged directly), `run.completed`
 *   (terminal success; carries `output` and an optional `usage` object with
 *   `input_tokens`/`output_tokens` — no cost field observed). Every event
 *   also carries `run_id` and `timestamp`, which is why plain content-hash
 *   dedup below is safe: two genuinely distinct events essentially never
 *   share a byte-identical payload once `timestamp` is included.
 *
 *   No approval-shaped event has been observed yet — the heuristic detection
 *   below (APPROVAL_TYPES / a "approval" substring / an explicit
 *   requires_approval-style flag) is a guess, informed by the confirmed
 *   `noun.verb_or_state` naming convention (`message.delta`,
 *   `reasoning.available`), kept as a safety net. An event that LOOKS like an
 *   approval but fails strict validation is fail-closed: the run throws
 *   rather than skip an unverifiable gate. Anything unrecognised entirely is
 *   logged verbatim (never dropped silently) so a real run immediately shows
 *   what to add.
 */
import { createHash } from "node:crypto";
import type { HermesRuntimeDriver, RunChannel } from "../runtime";
import {
  createNativeClient,
  loadNativeConfig,
  NativeHermesError,
  type ApprovalChoice,
  type NativeClient,
  type SseFrame,
} from "./hermes-native-client";
import type { ProposedAction, RiskTier } from "../../../src/lib/contract";

const MAX_RECONNECTS = 5;
const BACKOFF_MS = 1_500;

/**
 * An intentional, non-retryable refusal (an unverifiable approval, a failed
 * decision delivery). Reconnecting the SSE stream cannot fix these, so the
 * outer catch below must re-throw them immediately instead of treating them
 * like a transport error and burning through reconnect attempts.
 */
class FailClosedError extends Error {}

// "run.completed" is CONFIRMED; the flat/alternate spellings are kept as a
// defensive fallback only — they have not been observed.
const TERMINAL_SUCCESS = new Set(["run.completed", "completed", "succeeded", "success", "done"]);
const TERMINAL_FAILURE = new Set(["run.failed", "failed", "error", "run_error"]);
const TERMINAL_STOPPED = new Set(["run.stopped", "stopped", "cancelled", "canceled", "run.cancelled"]);
// Unconfirmed — no approval event has been observed on the real API yet.
const APPROVAL_TYPES = new Set(["approval.requested", "approval_request", "approval_requested", "needs_approval", "approval"]);
const TOOL_CALL_TYPES = new Set(["tool_call", "tool.call", "tool_use", "action.requested", "action_requested"]);
const TOOL_RESULT_TYPES = new Set(["tool_result", "tool.result", "tool_output", "action.result"]);
// "usage" as a standalone event is unconfirmed; the real API embeds usage
// inside `run.completed` instead (handled separately — see reportUsageIfPresent).
const USAGE_TYPES = new Set(["usage", "token_usage", "cost", "usage.updated"]);
const ARTIFACT_TYPES = new Set(["artifact", "file", "output_file", "artifact.created"]);
const MESSAGE_TYPES = new Set(["message", "assistant_message", "text", "output_text"]);
const STEP_TYPES = new Set(["step", "status", "progress"]);
// CONFIRMED real event names.
const DELTA_TYPES = new Set(["message.delta"]);
const REASONING_TYPES = new Set(["reasoning.available"]);
/** Above this many buffered characters, flush early rather than grow unbounded on a runaway stream. */
const DELTA_BUFFER_FLUSH_THRESHOLD = 4_000;

function low(s: unknown): string {
  return typeof s === "string" ? s.toLowerCase() : "";
}

function pickString(obj: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === "string" && v.length > 0) return v;
  }
  return undefined;
}

function pickNumber(obj: Record<string, unknown>, ...keys: string[]): number | undefined {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === "number" && Number.isFinite(v)) return v;
  }
  return undefined;
}

function pickBool(obj: Record<string, unknown>, ...keys: string[]): boolean | undefined {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === "boolean") return v;
  }
  return undefined;
}

/** Never under-classify: an unrecognised or missing risk marking defaults to "high". */
function classifyRisk(raw: unknown): RiskTier {
  const s = low(raw);
  if (s === "low" || /\b(safe|read|readonly|read_only)\b/.test(s)) return "low";
  if (s === "medium" || /\b(moderate|write)\b/.test(s)) return "medium";
  if (s === "high" || /\b(dangerous|destructive|delete|irreversible)\b/.test(s)) return "high";
  return "high";
}

function buildPrompt(mission: RunChannel["mission"]): string {
  return [
    `Goal: ${mission.goal}`,
    `Success metric: ${mission.successMetric}`,
    `Budget ceiling: $${mission.maxBudgetUsd.toFixed(2)} USD — stop and request approval rather than exceed it.`,
  ].join("\n");
}

interface TerminalOutcome {
  kind: "success" | "failure" | "stopped";
  summary: string;
  result: string;
  metricAchieved: boolean;
  error?: string;
}

/**
 * A stable identity for a native event so a reconnect that replays it is
 * dropped, not double-applied. Prefers the SSE-level `id:` field (the
 * standard mechanism, and what a `Last-Event-ID`-aware server would resend
 * on reconnect), then an id-like field inside the JSON payload, then falls
 * back to a content hash.
 */
function frameFingerprint(frame: SseFrame, raw: Record<string, unknown>): string {
  if (frame.id) return `sse-id:${frame.id}`;
  const nativeId = pickString(raw, "id", "event_id", "seq", "sequence");
  if (nativeId) return `id:${nativeId}`;
  return `hash:${createHash("sha256").update(`${frame.event ?? ""}\n${frame.data}`).digest("hex")}`;
}

class RunState {
  seen = new Set<string>();
  emittedArtifacts = new Set<string>();
  loggedNoCost = false;
  /** Buffered `message.delta` chunks not yet flushed to a log line. */
  deltaBuffer = "";
  /** Everything streamed so far — used as an honest summary fallback when Hermes gives none. */
  accumulatedText = "";
}

export const hermesVpsDriver: HermesRuntimeDriver = {
  name: "hermes-vps",
  // Deliberately omits "pause-resume": only `stop` is confirmed on the native API.
  capabilities: ["approval-gate", "artifacts", "usage-metering", "cancel"],

  /** Best-effort connectivity probe used by the bridge's own /v1/health. Never throws. */
  async health() {
    try {
      const cfg = loadNativeConfig();
      const client = createNativeClient(cfg);
      await client.getHealth();
      return { ok: true, detail: "native Hermes API reachable" };
    } catch (err) {
      return { ok: false, detail: err instanceof Error ? err.message : String(err) };
    }
  },

  async run(ch: RunChannel) {
    const cfg = loadNativeConfig();
    const client = createNativeClient(cfg);
    const state = new RunState();

    await probeCapabilities(ch, client);

    ch.step("Start Hermes run");
    ch.emit({ kind: "tool.call", tool: "hermes.runs.start", summary: "POST /v1/runs" });
    const started = await client.startRun({
      input: buildPrompt(ch.mission),
      sessionId: ch.runId,
      model: cfg.model,
      provider: cfg.provider,
    });
    ch.emit({
      kind: "tool.result",
      tool: "hermes.runs.start",
      ok: true,
      summary: `native run_id=${started.run_id}${started.status ? ` status=${started.status}` : ""}`,
    });
    ch.log(`native Hermes run ${started.run_id} started for session ${ch.runId}`, "info");

    const nativeRunId = started.run_id;
    let attempt = 0;
    let terminal: TerminalOutcome | null = null;

    reconnectLoop: while (terminal === null) {
      if (ch.cancelled()) {
        await stopSafely(client, nativeRunId, "cancelled before stream connected");
        throw new Error("cancelled");
      }

      const ctl = new AbortController();
      let idleTimer: ReturnType<typeof setTimeout> | undefined;
      const armIdle = () => {
        clearTimeout(idleTimer);
        idleTimer = setTimeout(() => ctl.abort(), cfg.sseIdleTimeoutMs);
      };

      try {
        armIdle();
        for await (const frame of client.streamEvents(nativeRunId, ctl.signal)) {
          armIdle();
          if (!frame.data) continue;

          let raw: unknown;
          try {
            raw = JSON.parse(frame.data);
          } catch {
            ch.log(`native event was not JSON (event=${frame.event ?? "message"}): ${frame.data.slice(0, 200)}`, "warn");
            continue;
          }
          if (typeof raw !== "object" || raw === null) continue;
          const obj = raw as Record<string, unknown>;

          // Discriminator is `event` on the real API, checked first; the
          // others are defensive fallbacks that have not been observed.
          const type = pickString(obj, "event", "type", "event_type", "kind") ?? frame.event ?? "";
          const typeLc = low(type);

          // message.delta streams one chunk (often one character) at a time.
          // A reconnect replaying earlier deltas would only ever duplicate
          // display text, never money or a side effect, so — unlike every
          // other event kind below — these are exempt from the seen-set
          // dedup: applying the same short chunk twice is a cosmetic risk,
          // silently dropping a legitimately repeated chunk (e.g. the two
          // "l"s in "will") by mistaking it for a duplicate is not.
          if (DELTA_TYPES.has(typeLc)) {
            const chunk = pickString(obj, "delta", "text", "content") ?? "";
            state.deltaBuffer += chunk;
            if (state.deltaBuffer.length > DELTA_BUFFER_FLUSH_THRESHOLD) await flushDeltaBuffer(ch, state);
            continue;
          }

          const fp = frameFingerprint(frame, obj);
          if (state.seen.has(fp)) continue; // reconnect replay — already applied
          state.seen.add(fp);

          // Every other event kind is infrequent and field-rich, so keep any
          // streamed text in chronological order ahead of it.
          await flushDeltaBuffer(ch, state);

          if (ch.cancelled()) {
            await stopSafely(client, nativeRunId, "cancelled by Hermes OS");
            throw new Error("cancelled");
          }

          if (TERMINAL_SUCCESS.has(typeLc)) {
            reportUsageIfPresent(ch, obj.usage, state);
            terminal = { kind: "success", ...extractOutcome(obj, state.accumulatedText) };
            break reconnectLoop;
          }
          if (TERMINAL_FAILURE.has(typeLc)) {
            const error = pickString(obj, "error", "message", "reason") ?? "Hermes reported a run failure with no message";
            terminal = { kind: "failure", summary: "", result: "", metricAchieved: false, error };
            break reconnectLoop;
          }
          if (TERMINAL_STOPPED.has(typeLc)) {
            terminal = { kind: "stopped", ...extractOutcome(obj, state.accumulatedText) };
            break reconnectLoop;
          }

          if (APPROVAL_TYPES.has(typeLc) || typeLc.includes("approval") || requiresApprovalFlag(obj)) {
            await handleApproval(ch, client, nativeRunId, obj);
            continue;
          }

          if (TOOL_CALL_TYPES.has(typeLc)) {
            const tool = pickString(obj, "tool", "tool_name", "action", "name") ?? "tool";
            const summary = pickString(obj, "summary", "description") ?? previewOf(obj);
            await ch.gate();
            ch.emit({ kind: "tool.call", tool, summary });
            continue;
          }

          if (TOOL_RESULT_TYPES.has(typeLc)) {
            const tool = pickString(obj, "tool", "tool_name", "action", "name") ?? "tool";
            const ok = pickBool(obj, "ok", "success") ?? true;
            const summary = pickString(obj, "summary", "output", "result") ?? "";
            await ch.gate();
            ch.emit({ kind: "tool.result", tool, ok, summary });
            continue;
          }

          if (USAGE_TYPES.has(typeLc)) {
            reportUsageIfPresent(ch, obj, state);
            continue;
          }

          if (ARTIFACT_TYPES.has(typeLc)) {
            emitArtifactIfVerifiable(ch, obj, state);
            continue;
          }

          if (REASONING_TYPES.has(typeLc)) {
            const text = pickString(obj, "text", "message", "content") ?? "";
            if (text) ch.log(`[reasoning] ${text}`, "info");
            continue;
          }

          if (MESSAGE_TYPES.has(typeLc)) {
            const text = pickString(obj, "message", "text", "content") ?? "";
            if (text) ch.log(text, "info");
            continue;
          }

          if (STEP_TYPES.has(typeLc)) {
            const label = pickString(obj, "label", "message", "status") ?? typeLc;
            ch.step(label);
            continue;
          }

          // Unrecognised type — never dropped silently.
          ch.log(`unrecognised native event type "${type || "(none)"}": ${JSON.stringify(obj).slice(0, 300)}`, "debug");
        }

        // Stream ended cleanly without a terminal event — poll once for the real status
        // rather than guess. No terminal seen yet and no error thrown: try to reconnect
        // if we haven't exhausted attempts, otherwise fall back to a status poll.
        if (terminal === null) {
          attempt += 1;
          if (attempt > MAX_RECONNECTS) {
            await flushDeltaBuffer(ch, state);
            terminal = await pollFinalStatus(client, nativeRunId, state.accumulatedText);
            break reconnectLoop;
          }
          ch.log(`native event stream ended without a terminal event; reconnecting (attempt ${attempt}/${MAX_RECONNECTS})`, "warn");
          await sleep(BACKOFF_MS * attempt);
        }
      } catch (err) {
        if (err instanceof Error && err.message === "cancelled") throw err;
        if (err instanceof FailClosedError) throw err;
        attempt += 1;
        const message = err instanceof NativeHermesError ? err.message : err instanceof Error ? err.message : String(err);
        if (attempt > MAX_RECONNECTS) {
          throw new Error(`lost contact with native Hermes event stream after ${attempt} attempts: ${message}`);
        }
        ch.log(`native event stream error, reconnecting (attempt ${attempt}/${MAX_RECONNECTS}): ${message}`, "warn");
        await sleep(BACKOFF_MS * attempt);
      } finally {
        clearTimeout(idleTimer);
      }
    }

    if (terminal!.kind === "failure") {
      throw new Error(terminal!.error || "Hermes reported a run failure");
    }
    if (terminal!.kind === "stopped" && !ch.cancelled()) {
      // Hermes stopped on its own, not because we asked. An ambiguous outcome
      // is reported as a failure rather than guessed at as a success.
      throw new Error("Hermes stopped the run unexpectedly (native status: stopped) without reporting completion or an error");
    }

    return { summary: terminal!.summary, result: terminal!.result, metricAchieved: terminal!.metricAchieved };
  },
};

/* -------------------------------------------------------------- helpers */

async function probeCapabilities(ch: RunChannel, client: NativeClient) {
  try {
    const caps = await client.getCapabilities();
    const text = JSON.stringify(caps).toLowerCase();
    if (/pause|resume/.test(text)) {
      ch.log(
        "native Hermes /v1/capabilities mentions pause/resume — this driver does not yet implement true pause; " +
          "the bridge continues to fail closed on pause requests until that is wired and verified.",
        "info",
      );
    }
  } catch {
    // Capability discovery is informational only; never block a run on it.
  }
}

async function stopSafely(client: NativeClient, nativeRunId: string, reason: string) {
  try {
    await client.stopRun(nativeRunId, reason);
  } catch {
    // Best-effort: the run is being abandoned by the control plane regardless.
  }
}

function requiresApprovalFlag(obj: Record<string, unknown>): boolean {
  return pickBool(obj, "requires_approval", "needs_approval", "pending_approval") === true;
}

function previewOf(obj: Record<string, unknown>): string {
  const args = obj.arguments ?? obj.input ?? obj.payload;
  if (args === undefined) return "";
  try {
    return typeof args === "string" ? args : JSON.stringify(args);
  } catch {
    return "";
  }
}

/**
 * Validate and relay one approval-shaped native event, then translate the
 * control plane's verdict back into a native approval choice. Fails closed
 * (throws) if the event cannot be safely correlated or carries no
 * description of what it is asking permission for.
 */
async function handleApproval(ch: RunChannel, client: NativeClient, nativeRunId: string, obj: Record<string, unknown>) {
  const approvalId = pickString(obj, "approval_id", "id", "request_id");
  if (!approvalId) {
    throw new FailClosedError(
      `native Hermes sent an approval-shaped event with no correlation id — refusing to guess: ${JSON.stringify(obj).slice(0, 300)}`,
    );
  }

  // Check RAW presence before any synthetic fallback is applied below — a
  // generated placeholder title must never satisfy this check, or it would
  // defeat the whole point of failing closed on an undescribed action.
  const rawTitle = pickString(obj, "title", "summary");
  const rawDescription = pickString(obj, "description", "message");
  const target = pickString(obj, "target", "path", "url", "recipient", "destination") ?? "";
  const preview = pickString(obj, "preview", "payload") ?? previewOf(obj);

  if (!rawTitle && !rawDescription && !target && !preview) {
    throw new FailClosedError(
      `native Hermes requested approval "${approvalId}" with no title, description, target, or payload — ` +
        `refusing to surface an unverifiable gate to the operator`,
    );
  }

  const kind = pickString(obj, "action", "tool", "tool_name", "kind") ?? "unknown_action";
  const title = rawTitle ?? `Approve ${kind}`;
  const description = rawDescription ?? "";
  const estimatedCostUsd = pickNumber(obj, "estimated_cost_usd", "cost_estimate_usd", "estimated_cost") ?? 0;
  const riskTier = classifyRisk(pickString(obj, "risk", "risk_tier", "severity"));

  const action: Omit<ProposedAction, "requestId"> = {
    kind,
    title,
    description,
    target,
    riskTier,
    preview,
    estimatedCostUsd,
  };

  await ch.gate();
  if (ch.cancelled()) {
    await stopSafely(client, nativeRunId, "cancelled while an approval was pending");
    throw new Error("cancelled");
  }

  const approved = await ch.requestApproval({ ...action, requestId: `native:${approvalId}` });

  if (ch.cancelled()) {
    await stopSafely(client, nativeRunId, "cancelled after the approval decision");
    throw new Error("cancelled");
  }

  const choice: ApprovalChoice = approved ? "once" : "deny";
  try {
    await client.sendApproval(nativeRunId, approvalId, choice, approved ? undefined : "rejected by Hermes OS operator/policy");
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new FailClosedError(`failed to deliver the approval decision to native Hermes (approval_id=${approvalId}): ${message}`);
  }
}

/** Only ever calls ch.artifact() when the payload names something real and verifiable. */
function emitArtifactIfVerifiable(ch: RunChannel, obj: Record<string, unknown>, state: RunState) {
  const name = pickString(obj, "name", "filename", "path");
  const content = pickString(obj, "content");
  const url = pickString(obj, "url", "path");
  if (!name || (!content && !url)) {
    ch.log(`native artifact event lacked a verifiable name+content/url; not recorded as an artifact: ${JSON.stringify(obj).slice(0, 200)}`, "warn");
    return;
  }
  const dedupeKey = `${name}:${pickString(obj, "sha256") ?? content?.slice(0, 64) ?? url}`;
  if (state.emittedArtifacts.has(dedupeKey)) return;
  state.emittedArtifacts.add(dedupeKey);

  ch.artifact({
    name,
    mime: pickString(obj, "mime", "content_type") ?? "text/plain",
    content,
    url,
    bytes: pickNumber(obj, "bytes", "size") ?? (content ? Buffer.byteLength(content, "utf8") : 0),
    sha256: pickString(obj, "sha256"),
  });
}

/**
 * `summary` has no equivalent field in the confirmed real payload (only
 * `output`), so fall back to whatever text was actually streamed via
 * message.delta — real content Hermes really sent, never invented — rather
 * than leave it blank or synthesize wording.
 */
function extractOutcome(
  obj: Record<string, unknown>,
  fallbackSummary = "",
): { summary: string; result: string; metricAchieved: boolean } {
  return {
    summary: pickString(obj, "summary", "message", "final_message") ?? fallbackSummary,
    result: pickString(obj, "output", "result", "final_output") ?? "",
    metricAchieved: pickBool(obj, "metric_achieved", "success", "goal_met") ?? false,
  };
}

/**
 * Report usage only when Hermes gives a real number. The confirmed real
 * shape (`run.completed.usage = {input_tokens, output_tokens}`) has no cost
 * field at all — that is reported as a one-time warning, never estimated.
 */
function reportUsageIfPresent(ch: RunChannel, usage: unknown, state: RunState) {
  if (typeof usage !== "object" || usage === null) return;
  const obj = usage as Record<string, unknown>;
  const costUsd = pickNumber(obj, "cost_usd", "usd", "cost");
  const tokensIn = pickNumber(obj, "tokens_in", "input_tokens", "prompt_tokens");
  const tokensOut = pickNumber(obj, "tokens_out", "output_tokens", "completion_tokens");
  if (typeof costUsd === "number") {
    ch.usage(costUsd, tokensIn ?? 0, tokensOut ?? 0);
  } else if ((typeof tokensIn === "number" || typeof tokensOut === "number") && !state.loggedNoCost) {
    state.loggedNoCost = true;
    ch.log(
      "Hermes reported token usage without a cost figure; budget tracking will not reflect real spend for this run.",
      "warn",
    );
  }
}

/** Flushes buffered message.delta text as one log line, in chronological order relative to other events. */
async function flushDeltaBuffer(ch: RunChannel, state: RunState) {
  if (!state.deltaBuffer) return;
  await ch.gate();
  ch.log(state.deltaBuffer, "info");
  state.accumulatedText += state.deltaBuffer;
  state.deltaBuffer = "";
}

async function pollFinalStatus(client: NativeClient, nativeRunId: string, fallbackSummary = ""): Promise<TerminalOutcome> {
  const snapshot = await client.getRun(nativeRunId);
  const status = low(snapshot.status);
  if (TERMINAL_SUCCESS.has(status)) return { kind: "success", ...extractOutcome(snapshot, fallbackSummary) };
  if (TERMINAL_FAILURE.has(status)) {
    return {
      kind: "failure",
      summary: "",
      result: "",
      metricAchieved: false,
      error: pickString(snapshot, "error", "message") ?? `native run ended with status "${snapshot.status}"`,
    };
  }
  throw new FailClosedError(
    `native Hermes event stream ended and the run status is "${snapshot.status ?? "unknown"}" — ` +
      `not reporting an outcome that cannot be verified`,
  );
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
