/**
 * hermes-vps driver - the slot for the REAL Hermes running 24/7 on the VPS.
 *
 * Hermes OS needs nothing from Hermes except the five capabilities below. Wire
 * each one to however Hermes already works (process stdin/stdout, its log
 * file, a unix socket, its Telegram control channel - whatever exists today).
 * Everything else in Hermes OS is already done and does not change.
 *
 * WHAT MUST BE FILLED IN  (see docs/ARCHITECTURE.md "Wiring the real Hermes"):
 *
 *   1. START      launch a mission and get a handle back
 *   2. EVENTS     turn Hermes' own output into contract events (ch.log/step/tool.*)
 *   3. GATE       detect a side-effecting action BEFORE it happens and
 *                 `await ch.requestApproval(...)`; only continue on `true`
 *   4. USAGE      report real spend via ch.usage(usd, tokensIn, tokensOut)
 *   5. RESULT     return { summary, result, metricAchieved } and ch.artifact(...)
 *
 * Until these are implemented against the real process this driver refuses to
 * run rather than pretending to. Hermes OS never fabricates execution.
 */
import type { HermesRuntimeDriver, RunChannel } from "../runtime";

const HERMES_HOME = process.env.HERMES_HOME || "";

export const hermesVpsDriver: HermesRuntimeDriver = {
  name: "hermes-vps",
  capabilities: ["approval-gate", "artifacts", "usage-metering"],

  async run(ch: RunChannel) {
    if (!HERMES_HOME) {
      throw new Error(
        "hermes-vps driver is not wired yet: set HERMES_HOME and implement start/events/gate/usage/result " +
          "in bridge/reference/runtimes/hermes-vps.ts (see docs/ARCHITECTURE.md).",
      );
    }

    // 1. START ---------------------------------------------------------------
    // const handle = await startHermesMission(HERMES_HOME, ch.mission);
    //
    // 2. EVENTS --------------------------------------------------------------
    // for await (const line of handle.stream()) {
    //   const parsed = parseHermesLine(line);
    //   if (parsed.type === "step")  ch.step(parsed.label);
    //   if (parsed.type === "log")   ch.log(parsed.message, parsed.level);
    //   if (parsed.type === "tool")  ch.emit({ kind: "tool.call", tool: parsed.tool, summary: parsed.summary });
    //   if (parsed.type === "usage") ch.usage(parsed.usd, parsed.tokensIn, parsed.tokensOut);
    //
    //   3. GATE --------------------------------------------------------------
    //   if (parsed.type === "proposed_action") {
    //     const ok = await ch.requestApproval({
    //       kind: parsed.kind, title: parsed.title, target: parsed.target,
    //       riskTier: classify(parsed), preview: parsed.payload,
    //       estimatedCostUsd: parsed.estimatedCostUsd ?? 0,
    //     });
    //     await handle.answer(parsed.id, ok);   // Hermes must not act until this
    //     if (!ok) continue;
    //   }
    //   await ch.gate();                        // honours pause/resume
    //   if (ch.cancelled()) { await handle.kill(); throw new Error("cancelled"); }
    // }
    //
    // 4/5. RESULT ------------------------------------------------------------
    // for (const a of handle.artifacts()) ch.artifact(a);
    // return { summary: handle.summary, result: handle.result, metricAchieved: handle.metricAchieved };

    throw new Error("hermes-vps driver not implemented");
  },
};
