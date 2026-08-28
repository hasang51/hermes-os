"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Badge, Button, Empty, Panel, PanelHead } from "@/components/ui/primitives";
import { StatusPill, POLICY_LABEL } from "@/components/status";
import { BudgetMeter } from "@/components/BudgetMeter";
import { BridgeStatus } from "@/components/BridgeStatus";
import { ApprovalCard } from "@/components/ApprovalCard";
import { Timeline } from "@/components/Timeline";
import { OutcomeProof } from "@/components/OutcomeProof";
import { money, relative } from "@/lib/utils";
import type { MissionView } from "@/lib/view";

const LIVE = ["launching", "running", "awaiting_approval"];

export function MissionConsole({ initial }: { initial: MissionView }) {
  const [view, setView] = useState<MissionView>(initial);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const esRef = useRef<EventSource | null>(null);

  const id = view.mission.id;

  /* live feed: SSE, with a polling fallback if the stream drops */
  useEffect(() => {
    const es = new EventSource(`/api/missions/${id}/stream`);
    esRef.current = es;
    es.onmessage = (e) => {
      try {
        setView(JSON.parse(e.data));
      } catch {
        /* ignore malformed frame */
      }
    };
    es.onerror = () => {
      /* EventSource retries on its own; the interval below covers the gap */
    };
    const fallback = setInterval(() => {
      if (es.readyState === EventSource.OPEN) return;
      fetch(`/api/missions/${id}`, { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => j && setView(j))
        .catch(() => {});
    }, 3_000);
    return () => {
      clearInterval(fallback);
      es.close();
    };
  }, [id]);

  const act = useCallback(
    async (path: string, body?: object, key?: string) => {
      setBusy(key ?? path);
      setError(null);
      const res = await fetch(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: body ? JSON.stringify(body) : undefined,
      });
      const json = await res.json().catch(() => ({}));
      setBusy(null);
      if (!res.ok) {
        setError(json.error ?? "command refused");
        return;
      }
      if (json.view) setView(json.view);
    },
    [],
  );

  const { mission, state, events, approvals, artifacts, proof } = view;
  const pending = approvals.filter((a) => a.status === "pending");
  const decided = approvals.filter((a) => a.status !== "pending");
  const live = LIVE.includes(state.status);

  return (
    <div className="mx-auto max-w-[1400px] px-6 py-6">
      <div className="flex items-center justify-between gap-4">
        <Link href="/" className="text-[12px] text-ink-faint transition hover:text-signal">
          ← Mission control
        </Link>
        <BridgeStatus />
      </div>

      {/* command bar ------------------------------------------------------ */}
      <Panel className="mt-4 overflow-hidden">
        <div className="flex flex-wrap items-start justify-between gap-4 px-4 py-3.5">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-[16px] font-semibold tracking-tight text-ink" data-testid="mission-title">
                {mission.title}
              </h1>
              <StatusPill status={state.status} />
              {state.attempt > 1 && <Badge tone="neutral">attempt {state.attempt}</Badge>}
            </div>
            <p className="mt-1 max-w-3xl text-[12.5px] leading-relaxed text-ink-dim">{mission.goal}</p>
            <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11.5px] text-ink-faint">
              <span>
                Metric: <span className="text-ink-dim">{mission.successMetric}</span>
              </span>
              <span>
                Policy: <span className="text-ink-dim">{POLICY_LABEL[mission.approvalPolicy]}</span>
              </span>
              <span>Created {relative(mission.createdAt)}</span>
            </div>
          </div>

          <div className="flex w-56 shrink-0 flex-col gap-2.5">
            <BudgetMeter spent={state.costUsd} budget={state.budgetUsd} />
            <Controls status={state.status} busy={busy} act={act} id={id} />
          </div>
        </div>

        {live && <div className="live-bar h-0.5 w-full" />}

        {error && (
          <p className="border-t border-bad/25 bg-bad/10 px-4 py-2 text-[12px] text-bad" data-testid="command-error">
            {error}
          </p>
        )}

        {state.status === "paused" && state.pauseReason && (
          <p className="border-t border-violet/25 bg-violet/10 px-4 py-2 text-[12px] text-violet" data-testid="pause-banner">
            Paused — {state.pauseReason}
          </p>
        )}

        {state.status === "failed" && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-bad/25 bg-bad/10 px-4 py-2.5" data-testid="failure-banner">
            <p className="text-[12px] text-bad">Failed — {state.failure}</p>
            {state.retryable && (
              <Button variant="outline" size="sm" onClick={() => act(`/api/missions/${id}/control`, { action: "retry" }, "retry")} disabled={busy === "retry"} data-testid="retry-button">
                {busy === "retry" ? "Retrying…" : "Retry mission"}
              </Button>
            )}
          </div>
        )}
      </Panel>

      {/* body ------------------------------------------------------------- */}
      <main className="mt-5 grid gap-5 lg:grid-cols-[minmax(0,1fr)_400px]">
        <div className="space-y-5">
          <Panel className="overflow-hidden">
            <PanelHead
              title="Activity"
              hint={`${events.length} real events from the Hermes runtime`}
              right={live ? <Badge tone="signal"><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-signal" />live</Badge> : undefined}
            />
            <Timeline events={events} live={live} />
          </Panel>

          {proof && <OutcomeProof proof={proof} artifacts={artifacts} />}
        </div>

        <div className="space-y-5">
          <Panel data-testid="approval-hub">
            <PanelHead
              title="Approval hub"
              hint={pending.length ? "Hermes is blocked until you decide" : "No action is held"}
              right={pending.length ? <Badge tone="warn">{pending.length} held</Badge> : undefined}
            />
            <div className="space-y-3 p-4">
              {pending.length === 0 && decided.length === 0 && <Empty>No side effect has been proposed yet.</Empty>}
              {pending.map((a) => (
                <ApprovalCard key={a.requestId} missionId={id} approval={a} />
              ))}
              {decided.length > 0 && (
                <ul className="space-y-1.5 pt-1" data-testid="approval-ledger">
                  {decided.map((a) => (
                    <li key={a.requestId} className="flex items-center justify-between gap-3 rounded-lg border border-line-soft px-3 py-2">
                      <div className="min-w-0">
                        <div className="truncate text-[12px] text-ink-dim">{a.action.title}</div>
                        <div className="truncate text-[10.5px] text-ink-faint">
                          {a.auto ? "released by policy" : `decided by ${a.decidedBy ?? "operator"}`}
                          {a.reason ? ` · ${a.reason}` : ""}
                        </div>
                      </div>
                      <Badge tone={a.status === "approved" ? "good" : "bad"}>{a.status}</Badge>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </Panel>

          <Panel>
            <PanelHead title="Contract" hint="What the runtime was authorised to do" />
            <dl className="divide-y divide-line-soft text-[12px]">
              <Item k="Budget ceiling" v={money(mission.maxBudgetUsd)} />
              <Item k="Spent" v={money(state.costUsd)} />
              <Item k="Approval policy" v={POLICY_LABEL[mission.approvalPolicy]} />
              <Item k="Artifacts" v={String(artifacts.length)} />
              <Item k="Run id" v={`${mission.id}#${state.attempt}`} mono />
            </dl>
          </Panel>
        </div>
      </main>
    </div>
  );
}

function Controls({
  status,
  busy,
  act,
  id,
}: {
  status: string;
  busy: string | null;
  act: (p: string, b?: object, k?: string) => void;
  id: string;
}) {
  const ctl = (action: string) => act(`/api/missions/${id}/control`, { action }, action);
  return (
    <div className="flex flex-wrap gap-1.5">
      {status === "draft" && (
        <Button variant="primary" className="flex-1" onClick={() => act(`/api/missions/${id}/launch`, undefined, "launch")} disabled={busy === "launch"} data-testid="launch-button">
          {busy === "launch" ? "Launching…" : "Launch Hermes"}
        </Button>
      )}
      {["running", "launching", "awaiting_approval"].includes(status) && (
        <>
          <Button size="sm" onClick={() => ctl("pause")} disabled={busy === "pause"} data-testid="pause-button">
            Pause
          </Button>
          <Button size="sm" variant="danger" onClick={() => ctl("kill")} disabled={busy === "kill"} data-testid="kill-button">
            Kill
          </Button>
        </>
      )}
      {status === "paused" && (
        <>
          <Button size="sm" variant="primary" onClick={() => ctl("resume")} disabled={busy === "resume"} data-testid="resume-button">
            Resume
          </Button>
          <Button size="sm" variant="danger" onClick={() => ctl("kill")} disabled={busy === "kill"} data-testid="kill-button">
            Kill
          </Button>
        </>
      )}
      {status === "failed" && (
        <Button size="sm" className="flex-1" onClick={() => ctl("retry")} disabled={busy === "retry"} data-testid="retry-button-2">
          Retry
        </Button>
      )}
    </div>
  );
}

function Item({ k, v, mono }: { k: string; v: string; mono?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-3 px-4 py-2">
      <dt className="text-ink-faint">{k}</dt>
      <dd className={`truncate text-ink-dim ${mono ? "num text-[11px]" : ""}`}>{v}</dd>
    </div>
  );
}
