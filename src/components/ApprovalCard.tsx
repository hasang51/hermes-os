"use client";

import { useState } from "react";
import { Badge, Button } from "@/components/ui/primitives";
import { RiskPill } from "@/components/status";
import { money } from "@/lib/utils";
import type { ApprovalState } from "@/lib/machine";

/**
 * The decision surface. Shows exactly what Hermes is about to do — the target
 * and the literal payload — before anything happens.
 */
export function ApprovalCard({
  missionId,
  approval,
  missionTitle,
  compact,
  onDecided,
}: {
  missionId: string;
  approval: ApprovalState;
  missionTitle?: string;
  compact?: boolean;
  onDecided?: () => void;
}) {
  const [busy, setBusy] = useState<"approve" | "reject" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(!compact);
  const a = approval.action;

  async function decide(decision: "approve" | "reject") {
    setBusy(decision);
    setError(null);
    const res = await fetch("/api/approvals/decide", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ missionId, requestId: approval.requestId, decision }),
    });
    const json = await res.json().catch(() => ({}));
    setBusy(null);
    if (!res.ok) {
      setError(json.error ?? "decision refused");
      return;
    }
    onDecided?.();
  }

  return (
    <article
      className="enter rounded-xl border border-warn/30 bg-warn/[0.045] p-3.5"
      data-testid="approval-card"
      data-request-id={approval.requestId}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          {missionTitle && <div className="mb-1 truncate text-[11px] text-ink-faint">{missionTitle}</div>}
          <h3 className="truncate text-[13.5px] font-semibold text-ink">{a.title}</h3>
          <p className="mt-0.5 text-[12px] leading-relaxed text-ink-dim">{a.description}</p>
        </div>
        <RiskPill tier={a.riskTier} />
      </div>

      <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-[11.5px]">
        <dt className="text-ink-faint">Action</dt>
        <dd className="num truncate text-ink-dim">{a.kind}</dd>
        <dt className="text-ink-faint">Target</dt>
        <dd className="num truncate text-ink-dim" title={a.target}>
          {a.target || "—"}
        </dd>
        <dt className="text-ink-faint">Est. cost</dt>
        <dd className="num text-ink-dim">{money(a.estimatedCostUsd)}</dd>
      </dl>

      {a.preview && (
        <div className="mt-3">
          <button
            onClick={() => setOpen((v) => !v)}
            className="text-[11px] font-medium uppercase tracking-[0.12em] text-ink-faint transition hover:text-ink-dim"
          >
            {open ? "Hide payload" : "Inspect payload"}
          </button>
          {open && (
            <pre className="mt-1.5 max-h-40 overflow-auto rounded-lg border border-line bg-void/70 p-2.5 text-[11px] leading-relaxed text-ink-dim whitespace-pre-wrap">
              {a.preview}
            </pre>
          )}
        </div>
      )}

      {error && (
        <p className="mt-3 rounded-lg border border-bad/30 bg-bad/10 px-2.5 py-1.5 text-[11.5px] text-bad" data-testid="approval-error">
          {error}
        </p>
      )}

      <div className="mt-3 flex items-center gap-2">
        <Button variant="approve" onClick={() => decide("approve")} disabled={!!busy} data-testid="approve-button" className="flex-1">
          {busy === "approve" ? "Releasing…" : "Approve & resume"}
        </Button>
        <Button variant="danger" onClick={() => decide("reject")} disabled={!!busy} data-testid="reject-button">
          {busy === "reject" ? "…" : "Reject"}
        </Button>
      </div>
      <p className="mt-2 flex items-center gap-1.5 text-[11px] text-ink-faint">
        <Badge tone="warn" className="px-1.5 py-0">
          held
        </Badge>
        Hermes is blocked on this decision — nothing has run.
      </p>
    </article>
  );
}
