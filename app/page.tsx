import { listMissions, listApprovals, countArtifacts, listPendingApprovals } from "@/lib/repo";
import { boot } from "@/lib/boot";
import { Dashboard } from "@/components/Dashboard";

export const dynamic = "force-dynamic";

export default function Page() {
  boot();
  const missions = listMissions().map((m) => ({
    ...m,
    pendingApprovals: listApprovals(m.id).filter((a) => a.status === "pending").length,
    artifacts: countArtifacts(m.id),
  }));
  return <Dashboard initialMissions={missions} initialPending={listPendingApprovals()} />;
}
