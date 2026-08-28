"use client";

import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";
import type { ButtonHTMLAttributes, HTMLAttributes, InputHTMLAttributes, SelectHTMLAttributes, TextareaHTMLAttributes } from "react";

/* ------------------------------------------------------------------ button */

const button = cva(
  "inline-flex items-center justify-center gap-2 rounded-lg text-[13px] font-medium transition-[background,border-color,color,opacity] duration-150 outline-none focus-visible:ring-2 focus-visible:ring-signal/60 disabled:opacity-40 disabled:pointer-events-none select-none",
  {
    variants: {
      variant: {
        primary: "bg-signal text-void hover:bg-signal/85 font-semibold",
        approve: "bg-good text-void hover:bg-good/85 font-semibold",
        danger: "bg-bad/15 text-bad border border-bad/35 hover:bg-bad/25",
        ghost: "text-ink-dim hover:text-ink hover:bg-white/5 border border-transparent",
        outline: "border border-line bg-panel-2/60 text-ink hover:bg-panel-2 hover:border-ink-faint/50",
      },
      size: { sm: "h-7 px-2.5 text-xs", md: "h-9 px-3.5", lg: "h-10 px-5" },
    },
    defaultVariants: { variant: "outline", size: "md" },
  },
);

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof button> {}

export function Button({ className, variant, size, ...props }: ButtonProps) {
  return <button className={cn(button({ variant, size }), className)} {...props} />;
}

/* ------------------------------------------------------------------- panel */

export function Panel({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <section className={cn("panel", className)} {...props} />;
}

export function PanelHead({
  title,
  hint,
  right,
  className,
}: {
  title: string;
  hint?: string;
  right?: React.ReactNode;
  className?: string;
}) {
  return (
    <header className={cn("flex items-center justify-between gap-3 px-4 py-3 hairline", className)}>
      <div className="min-w-0">
        <h2 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-ink-dim">{title}</h2>
        {hint && <p className="mt-0.5 truncate text-xs text-ink-faint">{hint}</p>}
      </div>
      {right}
    </header>
  );
}

/* ------------------------------------------------------------------- badge */

const badge = cva("inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px] font-medium leading-5", {
  variants: {
    tone: {
      neutral: "border-line bg-white/[0.03] text-ink-dim",
      signal: "border-signal/30 bg-signal/10 text-signal",
      warn: "border-warn/35 bg-warn/10 text-warn",
      good: "border-good/30 bg-good/10 text-good",
      bad: "border-bad/35 bg-bad/10 text-bad",
      violet: "border-violet/35 bg-violet/10 text-violet",
    },
  },
  defaultVariants: { tone: "neutral" },
});

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement>, VariantProps<typeof badge> {}
export function Badge({ className, tone, ...props }: BadgeProps) {
  return <span className={cn(badge({ tone }), className)} {...props} />;
}

/* ------------------------------------------------------------------ fields */

const fieldBase =
  "w-full rounded-lg border border-line bg-void/60 px-3 py-2 text-[13px] text-ink placeholder:text-ink-faint outline-none transition focus:border-signal/50 focus:ring-2 focus:ring-signal/15";

export function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1.5 flex items-baseline justify-between">
        <span className="text-[11px] font-semibold uppercase tracking-[0.12em] text-ink-dim">{label}</span>
        {hint && <span className="text-[11px] text-ink-faint">{hint}</span>}
      </span>
      {children}
    </label>
  );
}

export const Input = ({ className, ...p }: InputHTMLAttributes<HTMLInputElement>) => <input className={cn(fieldBase, className)} {...p} />;
export const Textarea = ({ className, ...p }: TextareaHTMLAttributes<HTMLTextAreaElement>) => (
  <textarea className={cn(fieldBase, "resize-none leading-relaxed", className)} {...p} />
);
export const Select = ({ className, ...p }: SelectHTMLAttributes<HTMLSelectElement>) => (
  <select className={cn(fieldBase, "appearance-none bg-panel-2/70 pr-8", className)} {...p} />
);

/* ------------------------------------------------------------------- stats */

export function Stat({ label, value, sub, tone }: { label: string; value: React.ReactNode; sub?: string; tone?: "good" | "warn" | "bad" }) {
  return (
    <div className="min-w-0 px-4 py-3">
      <div className="text-[10px] font-semibold uppercase tracking-[0.14em] text-ink-faint">{label}</div>
      <div
        className={cn(
          "num mt-1 truncate text-[15px] font-semibold",
          tone === "good" && "text-good",
          tone === "warn" && "text-warn",
          tone === "bad" && "text-bad",
        )}
      >
        {value}
      </div>
      {sub && <div className="mt-0.5 truncate text-[11px] text-ink-faint">{sub}</div>}
    </div>
  );
}

export function Empty({ children }: { children: React.ReactNode }) {
  return <div className="px-4 py-10 text-center text-[13px] text-ink-faint">{children}</div>;
}
