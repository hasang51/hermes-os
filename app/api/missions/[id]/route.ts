import { NextResponse } from "next/server";
import { missionView } from "@/lib/view";
import { boot } from "@/lib/boot";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  boot();
  const { id } = await ctx.params;
  const view = missionView(id);
  if (!view) return NextResponse.json({ error: "mission not found" }, { status: 404 });
  return NextResponse.json(view);
}
