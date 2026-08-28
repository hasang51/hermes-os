import { NextResponse } from "next/server";
import { orchestrator } from "@/lib/orchestrator";
import { missionView } from "@/lib/view";
import { boot } from "@/lib/boot";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  boot();
  const { id } = await ctx.params;
  const res = await orchestrator.command(id, { type: "launch" });
  if (!res.ok) return NextResponse.json({ error: res.error }, { status: res.status ?? 400 });
  return NextResponse.json({ ok: true, view: missionView(id) });
}
