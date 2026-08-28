import { Badge } from "@/components/ui/primitives";
import type { MissionStatus } from "@/lib/machine";
import type { RiskTier } from "@/lib/contract";

type Tone = "neutral" | "signal" | "warn" | "good" | "bad" | "violet";

export const STATUS_META: Record<MissionStatus, { label: string; tone: Tone; dot: string }> = {
  draft: { label: "Draft", tone: "neutral", dot: "bg-idle" },
  launching: { label: "Launching", tone: "signal", dot: "bg-signal" },
  running: { label: "Running", tone: "signal", dot: "bg-signal" },
  awaiting_approval: { label: "Awaiting approval", tone: "warn", dot: "bg-warn" },
  paused: { label: "Paused", tone: "violet", dot: "bg-violet" },
  completed: { label: "Completed", tone: "good", dot: "bg-good" },
  failed: { label: "Failed", tone: "bad", dot: "bg-bad" },
  cancelled: { label: "Killed", tone: "neutral", dot: "bg-idle" },
};

export function StatusPill({ status, className }: { status: MissionStatus; className?: string }) {
  const m = STATUS_META[status];
  const live = status === "running" || status === "launching";
  const blocked = status === "awaiting_approval";
  return (
    <Badge tone={m.tone} className={className} data-status={status}>
      <span className={`h-1.5 w-1.5 rounded-full ${m.dot} ${live ? "animate-pulse" : ""} ${blocked ? "ring-pulse" : ""}`} />
      {m.label}
    </Badge>
  );
}

export const RISK_TONE: Record<RiskTier, Tone> = { low: "neutral", medium: "warn", high: "bad" };

export function RiskPill({ tier }: { tier: RiskTier }) {
  return (
    <Badge tone={RISK_TONE[tier]} className="shrink-0 whitespace-nowrap uppercase tracking-wider">
      {tier} risk
    </Badge>
  );
}

export const POLICY_LABEL: Record<string, string> = {
  manual_all: "Manual — every action",
  auto_low_risk: "Auto low risk",
  manual_high_risk: "Manual high risk only",
};
