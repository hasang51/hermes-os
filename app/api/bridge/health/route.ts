import { NextResponse } from "next/server";
import { HermesBridge } from "@/lib/bridge/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Bridge reachability for the console header. Never leaks the token. */
export async function GET() {
  try {
    const health = await new HermesBridge().health();
    return NextResponse.json({ connected: true, ...health });
  } catch (err) {
    return NextResponse.json(
      { connected: false, error: err instanceof Error ? err.message.replace(/Bearer\s+\S+/g, "Bearer ***") : "unreachable" },
      { status: 200 },
    );
  }
}
