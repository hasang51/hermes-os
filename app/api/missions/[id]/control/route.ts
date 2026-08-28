import { NextResponse } from "next/server";
import { z } from "zod";
import { orchestrator } from "@/lib/orchestrator";
import { missionView } from "@/lib/view";
import { boot } from "@/lib/boot";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({
  action: z.enum(["pause", "resume", "kill", "retry"]),
  reason: z.string().max(300).optional(),
});

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  boot();
  const { id } = await ctx.params;
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "action must be pause|resume|kill|retry" }, { status: 400 });

  const { action, reason } = parsed.data;
  const cmd =
    action === "pause" ? { type: "pause" as const, reason } : action === "resume" ? { type: "resume" as const } : action === "kill" ? { type: "kill" as const, reason } : { type: "retry" as const };

  const res = await orchestrator.command(id, cmd);
  if (!res.ok) return NextResponse.json({ error: res.error }, { status: res.status ?? 400 });
  return NextResponse.json({ ok: true, view: missionView(id) });
}
