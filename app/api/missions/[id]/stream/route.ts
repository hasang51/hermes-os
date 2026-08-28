import { bus, missionTopic } from "@/lib/bus";
import { missionView } from "@/lib/view";
import { boot } from "@/lib/boot";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Server-sent events: pushes the whole mission view whenever it changes. */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  boot();
  const { id } = await ctx.params;
  const encoder = new TextEncoder();

  let cleanup = () => {};

  const stream = new ReadableStream({
    start(controller) {
      let closed = false;
      let lastPayload = "";

      const write = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          closed = true;
          cleanup();
        }
      };

      const send = (force = false) => {
        const view = missionView(id);
        if (!view) return;
        const payload = JSON.stringify(view);
        if (!force && payload === lastPayload) return;
        lastPayload = payload;
        write(`data: ${payload}\n\n`);
      };

      send(true);
      const unsubscribe = bus.subscribe(missionTopic(id), () => send());
      const heartbeat = setInterval(() => write(`: ping\n\n`), 15_000);
      // Safety net for updates that bypass the bus.
      const poll = setInterval(() => send(), 1_000);

      cleanup = () => {
        closed = true;
        clearInterval(heartbeat);
        clearInterval(poll);
        unsubscribe();
      };
      req.signal.addEventListener("abort", cleanup);
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    },
  });
}
