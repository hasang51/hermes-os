"use client";

import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/primitives";

interface Health {
  connected: boolean;
  runtime?: string;
  protocol?: string;
  version?: string;
  capabilities?: string[];
  error?: string;
}

/** Header pill: is the real Hermes bridge reachable right now? */
export function BridgeStatus() {
  const [h, setH] = useState<Health | null>(null);

  useEffect(() => {
    let alive = true;
    const load = () =>
      fetch("/api/bridge/health", { cache: "no-store" })
        .then((r) => r.json())
        .then((j) => alive && setH(j))
        .catch(() => alive && setH({ connected: false, error: "unreachable" }));
    load();
    const t = setInterval(load, 10_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);

  if (!h) return <Badge tone="neutral" data-testid="bridge-status">Bridge…</Badge>;

  return (
    <Badge tone={h.connected ? "good" : "bad"} title={h.connected ? h.capabilities?.join(", ") : h.error} data-testid="bridge-status">
      <span className={`h-1.5 w-1.5 rounded-full ${h.connected ? "bg-good animate-pulse" : "bg-bad"}`} />
      {h.connected ? `Hermes bridge · ${h.runtime}` : "Bridge offline"}
    </Badge>
  );
}
