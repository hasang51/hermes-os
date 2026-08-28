"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Field, Input, Panel, PanelHead, Select, Textarea } from "@/components/ui/primitives";

const POLICIES = [
  { value: "manual_all", label: "Manual — approve every action", detail: "Nothing with a side effect runs unattended." },
  { value: "auto_low_risk", label: "Auto-approve low risk", detail: "Low risk released by policy; medium and high stop." },
  { value: "manual_high_risk", label: "Stop only on high risk", detail: "Low and medium released; high risk always waits." },
];

/** A mission contract is the unit of authority: goal, metric, ceiling, policy. */
export function NewMissionForm({ onCreated }: { onCreated?: () => void }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [policy, setPolicy] = useState("manual_all");

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const fd = new FormData(e.currentTarget);
    const body = {
      title: String(fd.get("title") || ""),
      goal: String(fd.get("goal") || ""),
      successMetric: String(fd.get("successMetric") || ""),
      maxBudgetUsd: Number(fd.get("maxBudgetUsd") || 0),
      approvalPolicy: String(fd.get("approvalPolicy") || "manual_all"),
    };
    const res = await fetch("/api/missions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const json = await res.json();
    setBusy(false);
    if (!res.ok) {
      setError(json.error ?? "could not create mission");
      return;
    }
    onCreated?.();
    router.push(`/missions/${json.mission.id}`);
  }

  const detail = POLICIES.find((p) => p.value === policy)?.detail;

  return (
    <Panel>
      <PanelHead title="New mission contract" hint="Goal, metric, ceiling and policy — agreed before launch" />
      <form onSubmit={submit} className="space-y-3.5 p-4" data-testid="mission-form">
        <Field label="Mission">
          <Input name="title" required minLength={3} maxLength={120} placeholder="Publish verified host report" defaultValue="Publish verified host report" />
        </Field>
        <Field label="Goal" hint="what Hermes must achieve">
          <Textarea
            name="goal"
            required
            minLength={10}
            rows={3}
            placeholder="Inspect the runtime host and publish a signed report artifact."
            defaultValue="Inspect the runtime host and publish a signed report artifact."
          />
        </Field>
        <Field label="Success metric" hint="how we judge it">
          <Input name="successMetric" required minLength={3} placeholder="A signed report artifact exists" defaultValue="A signed report artifact exists" />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Max budget" hint="USD">
            <Input name="maxBudgetUsd" type="number" step="0.001" min="0.001" max="1000" required defaultValue="1.00" className="num" />
          </Field>
          <Field label="Approval policy">
            <Select name="approvalPolicy" value={policy} onChange={(e) => setPolicy(e.target.value)}>
              {POLICIES.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <p className="rounded-lg border border-line-soft bg-void/40 px-3 py-2 text-[11.5px] leading-relaxed text-ink-faint">{detail}</p>
        {error && <p className="text-[12px] text-bad">{error}</p>}
        <Button type="submit" variant="primary" size="lg" className="w-full" disabled={busy} data-testid="create-mission">
          {busy ? "Creating…" : "Create mission contract"}
        </Button>
      </form>
    </Panel>
  );
}
