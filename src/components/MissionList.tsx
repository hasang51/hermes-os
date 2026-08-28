"use client";

import Link from "next/link";
import { Badge, Empty, Panel, PanelHead } from "@/components/ui/primitives";
import { StatusPill } from "@/components/status";
import { money, relative } from "@/lib/utils";
import type { MissionRow } from "@/lib/repo";

export type MissionListItem = MissionRow & { pendingApprovals: number; artifacts: number };

export function MissionList({ missions }: { missions: MissionListItem[] }) {
  return (
    <Panel className="overflow-hidden">
      <PanelHead
        title="Missions"
        hint={`${missions.length} contract${missions.length === 1 ? "" : "s"}`}
        right={
          <div className="flex gap-1.5">
            <Badge tone="signal">{missions.filter((m) => ["running", "launching"].includes(m.status)).length} live</Badge>
            <Badge tone="warn">{missions.reduce((n, m) => n + m.pendingApprovals, 0)} blocked</Badge>
          </div>
        }
      />
      {missions.length === 0 ? (
        <Empty>No missions yet. Write a contract to launch Hermes.</Empty>
      ) : (
        <ul className="divide-y divide-line-soft" data-testid="mission-list">
          {missions.map((m) => (
            <li key={m.id}>
              <Link
                href={`/missions/${m.id}`}
                className="grid grid-cols-[1fr_auto] items-center gap-4 px-4 py-3 transition-colors hover:bg-white/[0.025]"
                data-testid="mission-row"
                data-mission-id={m.id}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-[13.5px] font-medium text-ink">{m.title}</span>
                    {m.pendingApprovals > 0 && (
                      <Badge tone="warn" className="shrink-0">
                        {m.pendingApprovals} awaiting you
                      </Badge>
                    )}
                  </div>
                  <p className="mt-0.5 truncate text-[12px] text-ink-faint">{m.goal}</p>
                </div>
                <div className="flex items-center gap-4 justify-self-end">
                  <div className="hidden text-right sm:block">
                    <div className="num text-[12px] text-ink-dim">
                      {money(m.costUsd)} <span className="text-ink-faint">/ {money(m.maxBudgetUsd)}</span>
                    </div>
                    <div className="text-[11px] text-ink-faint">{relative(m.updatedAt)}</div>
                  </div>
                  <StatusPill status={m.status} />
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
