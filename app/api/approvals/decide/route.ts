import { NextResponse } from "next/server";
import { z } from "zod";
import { orchestrator } from "@/lib/orchestrator";
import { missionView } from "@/lib/view";
import { boot } from "@/lib/boot";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({
  missionId: z.string().min(1),
  requestId: z.string().min(1),
  decision: z.enum(["approve", "reject"]),
  reason: z.string().max(300).optional(),
});

/**
 * The only route that can release a blocked action. It hands the decision to
 * the state machine, which re-checks policy and budget before anything is
 * forwarded to the runtime.
 */
export async function POST(req: Request) {
  boot();
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "invalid decision", issues: parsed.error.issues }, { status: 400 });

  const { missionId, requestId, decision, reason } = parsed.data;
  const res = await orchestrator.command(missionId, {
    type: "decide",
    requestId,
    decision,
    decidedBy: "operator",
    reason,
  });
  if (!res.ok) return NextResponse.json({ error: res.error }, { status: res.status ?? 400 });
  return NextResponse.json({ ok: true, view: missionView(missionId) });
}
