import { notFound } from "next/navigation";
import { missionView } from "@/lib/view";
import { boot } from "@/lib/boot";
import { MissionConsole } from "@/components/MissionConsole";

export const dynamic = "force-dynamic";

export default async function MissionPage({ params }: { params: Promise<{ id: string }> }) {
  boot();
  const { id } = await params;
  const view = missionView(id);
  if (!view) notFound();
  return <MissionConsole initial={view} />;
}
