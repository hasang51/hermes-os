import { NextResponse } from "next/server";
import { z } from "zod";
import { ApprovalPolicySchema } from "@/lib/contract";
import { createMission, listMissions, countPendingApprovals, listApprovals, countArtifacts } from "@/lib/repo";
import { boot } from "@/lib/boot";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CreateSchema = z.object({
  title: z.string().min(3).max(120),
  goal: z.string().min(10).max(2000),
  successMetric: z.string().min(3).max(500),
  maxBudgetUsd: z.number().positive().max(1000),
  approvalPolicy: ApprovalPolicySchema,
});

export async function GET() {
  boot();
  const missions = listMissions().map((m) => ({
    ...m,
    pendingApprovals: listApprovals(m.id).filter((a) => a.status === "pending").length,
    artifacts: countArtifacts(m.id),
  }));
  return NextResponse.json({ missions, pendingApprovals: countPendingApprovals() });
}

export async function POST(req: Request) {
  boot();
  const body = await req.json().catch(() => null);
  const parsed = CreateSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid mission contract", issues: parsed.error.issues }, { status: 400 });
  }
  const mission = createMission(parsed.data);
  return NextResponse.json({ mission }, { status: 201 });
}
