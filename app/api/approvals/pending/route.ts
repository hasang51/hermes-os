import { NextResponse } from "next/server";
import { listPendingApprovals } from "@/lib/repo";
import { boot } from "@/lib/boot";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  boot();
  return NextResponse.json({ pending: listPendingApprovals() });
}
