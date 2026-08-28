import { cn, money } from "@/lib/utils";

/** Spend against the contracted ceiling. Amber past 75%, red at the wall. */
export function BudgetMeter({ spent, budget, className }: { spent: number; budget: number; className?: string }) {
  const pct = budget > 0 ? Math.min(100, (spent / budget) * 100) : 0;
  const tone = pct >= 100 ? "bg-bad" : pct >= 75 ? "bg-warn" : "bg-signal";
  return (
    <div className={cn("min-w-0", className)}>
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-ink-faint">Budget</span>
        <span className="num text-[12px] text-ink-dim">
          <span className={cn(pct >= 100 && "text-bad", pct >= 75 && pct < 100 && "text-warn")}>{money(spent)}</span>
          <span className="text-ink-faint"> / {money(budget)}</span>
        </span>
      </div>
      <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.06]">
        <div className={cn("h-full rounded-full transition-[width] duration-500 ease-out", tone)} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}
