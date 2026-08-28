import { orchestrator } from "./orchestrator";

const g = globalThis as unknown as { __hermesBooted?: boolean };

/** Re-attach pollers to missions that were in flight before a restart. */
export function boot() {
  if (g.__hermesBooted) return;
  g.__hermesBooted = true;
  try {
    orchestrator.resumeAll();
  } catch {
    /* the store may not exist yet on a cold boot */
  }
}
