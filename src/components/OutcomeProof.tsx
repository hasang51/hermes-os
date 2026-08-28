import { Badge, Panel, PanelHead } from "@/components/ui/primitives";
import { duration, money } from "@/lib/utils";
import type { OutcomeProof as Proof } from "@/lib/view";

interface Artifact {
  id: string;
  name: string;
  mime: string;
  content: string | null;
  url: string | null;
  bytes: number;
  sha256: string | null;
}

/**
 * The closing argument: what was asked, what came out, what it cost, and who
 * authorised the side effects. Rendered only for a completed mission.
 */
export function OutcomeProof({ proof, artifacts }: { proof: Proof; artifacts: Artifact[] }) {
  return (
    <Panel className="overflow-hidden border-good/25" data-testid="outcome-proof">
      <PanelHead
        title="Outcome proof"
        hint="Verifiable record of what this mission actually did"
        right={
          <Badge tone={proof.metricAchieved ? "good" : "warn"}>
            {proof.metricAchieved ? "Metric achieved" : "Metric not met"}
          </Badge>
        }
      />

      <div className="space-y-3 px-4 py-3.5">
        <Row label="Goal" value={proof.goal} />
        <Row label="Success metric" value={proof.successMetric} />
        <Row label="Result" value={proof.summary} />
        {proof.result && <Row label="Evidence" value={proof.result} mono />}
      </div>

      <div className="grid grid-cols-2 divide-x divide-line-soft border-t border-line-soft sm:grid-cols-4">
        <Cell label="Duration" value={duration(proof.durationMs)} />
        <Cell label="Cost" value={money(proof.costUsd)} sub={`ceiling ${money(proof.budgetUsd)}`} />
        <Cell label="Approvals" value={`${proof.approvalsByHuman} human`} sub={`${proof.approvalsAuto} by policy · ${proof.approvalsRejected} rejected`} />
        <Cell label="Events" value={proof.eventCount} sub={`attempt ${proof.attempt}`} />
      </div>

      <div className="border-t border-line-soft px-4 py-3.5">
        <h3 className="mb-2 text-[10px] font-semibold uppercase tracking-[0.14em] text-ink-faint">
          Artifacts ({artifacts.length})
        </h3>
        {artifacts.length === 0 ? (
          <p className="text-[12px] text-ink-faint">No artifacts were produced.</p>
        ) : (
          <ul className="space-y-2" data-testid="artifact-list">
            {artifacts.map((a) => (
              <li key={a.id} className="rounded-lg border border-line bg-void/50" data-testid="artifact">
                <div className="flex items-center justify-between gap-3 px-3 py-2">
                  <div className="min-w-0">
                    <div className="truncate text-[12.5px] font-medium text-ink">{a.name}</div>
                    <div className="num truncate text-[11px] text-ink-faint">
                      {a.mime} · {a.bytes} bytes{a.sha256 ? ` · sha256 ${a.sha256.slice(0, 16)}…` : ""}
                    </div>
                  </div>
                  <Badge tone="good">verified</Badge>
                </div>
                {a.content && (
                  <pre className="max-h-52 overflow-auto border-t border-line-soft px-3 py-2 text-[11px] leading-relaxed whitespace-pre-wrap text-ink-dim">
                    {a.content}
                  </pre>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Panel>
  );
}

function Row({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="grid grid-cols-[132px_1fr] gap-3">
      <span className="pt-px text-[11px] font-semibold uppercase tracking-[0.12em] text-ink-faint">{label}</span>
      <span className={`text-[12.5px] leading-relaxed break-words text-ink-dim ${mono ? "num" : ""}`}>{value}</span>
    </div>
  );
}

function Cell({ label, value, sub }: { label: string; value: React.ReactNode; sub?: string }) {
  return (
    <div className="px-4 py-3">
      <div className="text-[10px] font-semibold uppercase tracking-[0.14em] text-ink-faint">{label}</div>
      <div className="num mt-1 text-[14px] font-semibold text-ink">{value}</div>
      {sub && <div className="mt-0.5 text-[10.5px] text-ink-faint">{sub}</div>}
    </div>
  );
}
