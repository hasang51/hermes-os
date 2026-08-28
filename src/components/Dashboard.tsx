"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { MissionList, type MissionListItem } from "@/components/MissionList";
import { NewMissionForm } from "@/components/NewMissionForm";
import { ApprovalCard } from "@/components/ApprovalCard";
import { BridgeStatus } from "@/components/BridgeStatus";
import { Empty, Panel, PanelHead, Stat } from "@/components/ui/primitives";
import { money } from "@/lib/utils";
import type { ApprovalState } from "@/lib/machine";

interface PendingItem {
  missionId: string;
  missionTitle: string;
  approval: ApprovalState;
  createdAt: string;
}

export function Dashboard({
  initialMissions,
  initialPending,
}: {
  initialMissions: MissionListItem[];
  initialPending: PendingItem[];
}) {
  const [missions, setMissions] = useState(initialMissions);
  const [pending, setPending] = useState(initialPending);

  const refresh = useCallback(async () => {
    const [m, p] = await Promise.all([
      fetch("/api/missions", { cache: "no-store" }).then((r) => r.json()),
      fetch("/api/approvals/pending", { cache: "no-store" }).then((r) => r.json()),
    ]);
    setMissions(m.missions);
    setPending(p.pending);
  }, []);

  useEffect(() => {
    const t = setInterval(refresh, 2_000);
    return () => clearInterval(t);
  }, [refresh]);

  const live = missions.filter((m) => ["running", "launching", "awaiting_approval"].includes(m.status)).length;
  const spend = missions.reduce((n, m) => n + m.costUsd, 0);
  const completed = missions.filter((m) => m.status === "completed");
  const proven = completed.filter((m) => m.metricAchieved).length;

  return (
    <div className="mx-auto max-w-[1400px] px-6 py-6">
      <Header />

      <div className="mt-6 grid grid-cols-2 divide-x divide-line-soft overflow-hidden rounded-xl border border-line bg-panel-2/40 sm:grid-cols-4">
        <Stat label="Missions" value={missions.length} sub={`${live} in flight`} />
        <Stat label="Blocked on you" value={pending.length} sub="side effects held" tone={pending.length ? "warn" : undefined} />
        <Stat label="Spend" value={money(spend)} sub="across all missions" />
        <Stat label="Proven outcomes" value={`${proven}/${completed.length}`} sub="metric achieved" tone={proven ? "good" : undefined} />
      </div>

      <main className="mt-5 grid gap-5 lg:grid-cols-[minmax(0,1fr)_380px]">
        <div className="space-y-5">
          <MissionList missions={missions} />
          <Panel>
            <PanelHead title="Approval hub" hint="Every held side effect, across every mission" />
            <div className="space-y-3 p-4">
              {pending.length === 0 ? (
                <Empty>Nothing is waiting on you.</Empty>
              ) : (
                pending.map((p) => (
                  <div key={`${p.missionId}:${p.approval.requestId}`}>
                    <ApprovalCard
                      missionId={p.missionId}
                      approval={p.approval}
                      missionTitle={p.missionTitle}
                      compact
                      onDecided={refresh}
                    />
                    <Link href={`/missions/${p.missionId}`} className="mt-1.5 inline-block text-[11px] text-ink-faint transition hover:text-signal">
                      Open mission console →
                    </Link>
                  </div>
                ))
              )}
            </div>
          </Panel>
        </div>

        <div className="space-y-5">
          <NewMissionForm onCreated={refresh} />
          <Doctrine />
        </div>
      </main>
    </div>
  );
}

function Header() {
  return (
    <header className="flex flex-wrap items-center justify-between gap-4">
      <div className="flex items-center gap-3">
        <div className="grid h-9 w-9 place-items-center rounded-lg border border-signal/30 bg-signal/10">
          <svg viewBox="0 0 24 24" className="h-4.5 w-4.5" fill="none" stroke="currentColor" strokeWidth="1.8" style={{ color: "var(--color-signal)" }}>
            <path d="M3 12h4l2-7 4 14 2-7h6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </div>
        <div>
          <h1 className="text-[15px] font-semibold tracking-tight text-ink">Hermes OS</h1>
          <p className="text-[11.5px] text-ink-faint">Mission-to-outcome control plane</p>
        </div>
      </div>
      <BridgeStatus />
    </header>
  );
}

function Doctrine() {
  const rules = [
    ["Contract first", "Goal, metric, ceiling and policy are agreed before the runtime starts."],
    ["Server-side authority", "The state machine decides what may run. The agent never approves itself."],
    ["Proof, not narration", "A mission ends with an artifact, a duration and a cost — or it did not succeed."],
  ];
  return (
    <Panel>
      <PanelHead title="Operating doctrine" />
      <ul className="divide-y divide-line-soft">
        {rules.map(([t, d]) => (
          <li key={t} className="px-4 py-3">
            <div className="text-[12.5px] font-medium text-ink">{t}</div>
            <p className="mt-0.5 text-[11.5px] leading-relaxed text-ink-faint">{d}</p>
          </li>
        ))}
      </ul>
    </Panel>
  );
}
