"use client";

import { useEffect, useRef } from "react";
import { clockTime, money } from "@/lib/utils";
import type { BridgeEvent } from "@/lib/contract";

interface Row {
  id: number;
  seq: number;
  kind: string;
  ts: string;
  payload: BridgeEvent;
}

const META: Record<string, { dot: string; label: string }> = {
  "run.started": { dot: "bg-signal", label: "Run started" },
  "step.started": { dot: "bg-signal", label: "Step" },
  log: { dot: "bg-ink-faint", label: "Log" },
  "tool.call": { dot: "bg-violet", label: "Tool call" },
  "tool.result": { dot: "bg-violet", label: "Tool result" },
  "approval.requested": { dot: "bg-warn", label: "Approval requested" },
  "approval.resolved": { dot: "bg-warn", label: "Approval resolved" },
  usage: { dot: "bg-ink-faint", label: "Usage" },
  artifact: { dot: "bg-good", label: "Artifact" },
  "run.completed": { dot: "bg-good", label: "Completed" },
  "run.failed": { dot: "bg-bad", label: "Failed" },
  "run.cancelled": { dot: "bg-idle", label: "Cancelled" },
};

function describe(e: BridgeEvent): string {
  switch (e.kind) {
    case "run.started":
      return `runtime ${e.runtime}`;
    case "step.started":
      return e.label;
    case "log":
      return e.message;
    case "tool.call":
      return `${e.tool}${e.summary ? ` — ${e.summary}` : ""}`;
    case "tool.result":
      return `${e.tool} ${e.ok ? "ok" : "failed"}${e.summary ? ` — ${e.summary}` : ""}`;
    case "approval.requested":
      return `${e.action.title} → ${e.action.target || e.action.kind}`;
    case "approval.resolved":
      return `${e.requestId} ${e.decision}d`;
    case "usage":
      return `${money(e.costUsd)}${e.tokensIn || e.tokensOut ? ` · ${e.tokensIn}/${e.tokensOut} tok` : ""}`;
    case "artifact":
      return `${e.artifact.name} (${e.artifact.bytes} bytes)`;
    case "run.completed":
      return e.summary;
    case "run.failed":
      return e.error;
    case "run.cancelled":
      return e.reason || "cancelled";
  }
}

/** Append-only execution log. Real events from the runtime, in arrival order. */
export function Timeline({ events, live }: { events: Row[]; live: boolean }) {
  const ref = useRef<HTMLOListElement>(null);
  const pinned = useRef(true);

  useEffect(() => {
    const el = ref.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [events.length]);

  return (
    <ol
      ref={ref}
      onScroll={(e) => {
        const el = e.currentTarget;
        pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
      }}
      className="max-h-[560px] min-h-[220px] overflow-y-auto px-1 py-1"
      data-testid="timeline"
    >
      {events.length === 0 && (
        <li className="px-3 py-10 text-center text-[13px] text-ink-faint">
          {live ? "Waiting for the first event from Hermes…" : "No events yet. Launch the mission."}
        </li>
      )}
      {events.map((r) => {
        const m = META[r.kind] ?? { dot: "bg-ink-faint", label: r.kind };
        const isApproval = r.kind === "approval.requested";
        return (
          <li
            key={r.id}
            className={`enter grid grid-cols-[68px_10px_1fr] items-start gap-2 rounded-md px-2 py-1.5 hover:bg-white/[0.025] ${isApproval ? "bg-warn/[0.05]" : ""}`}
            data-testid="timeline-event"
            data-kind={r.kind}
          >
            <time className="num pt-0.5 text-[10.5px] text-ink-faint">{clockTime(r.ts)}</time>
            <span className={`mt-[7px] h-1.5 w-1.5 rounded-full ${m.dot}`} />
            <div className="min-w-0">
              <span className="text-[10px] font-semibold uppercase tracking-[0.12em] text-ink-faint">{m.label}</span>
              <p className="break-words text-[12.5px] leading-relaxed text-ink-dim">{describe(r.payload)}</p>
            </div>
          </li>
        );
      })}
    </ol>
  );
}
