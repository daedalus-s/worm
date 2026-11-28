import type { StoredRunEvent } from "@/lib/contracts";
import * as runs from "@/server/repositories/runs";
import { getRunner } from "@/server/runner";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 800;

type Ctx = { params: Promise<{ id: string }> };

const TERMINAL = ["succeeded", "failed", "cancelled"];

export async function GET(request: Request, { params }: Ctx) {
  const { id } = await params;
  if (!runs.get(id)) return Response.json({ error: "Run not found." }, { status: 404 });

  const url = new URL(request.url);
  const afterParam = request.headers.get("last-event-id") ?? url.searchParams.get("after");
  let lastSent = Number.parseInt(afterParam ?? "0", 10);
  if (!Number.isFinite(lastSent) || lastSent < 0) lastSent = 0;

  const encoder = new TextEncoder();
  let cleanup = () => {};

  const stream = new ReadableStream({
    start(controller) {
      let closed = false;
      const write = (text: string) => {
        if (!closed) controller.enqueue(encoder.encode(text));
      };
      const close = () => {
        if (closed) return;
        write("event: end\ndata: {}\n\n");
        closed = true;
        cleanup();
        controller.close();
      };
      const sendEvent = (stored: StoredRunEvent) => {
        if (stored.seq <= lastSent) return;
        lastSent = stored.seq;
        write(`id: ${stored.seq}\ndata: ${JSON.stringify(stored.event)}\n\n`);
        if (stored.event.type === "done" || stored.event.type === "error") close();
      };

      // Subscribe first, then replay, so nothing is lost between the two.
      const unsubscribe = getRunner().subscribe(id, sendEvent);
      const heartbeat = setInterval(() => write(": ping\n\n"), 15_000);
      cleanup = () => {
        clearInterval(heartbeat);
        unsubscribe();
      };
      request.signal.addEventListener("abort", () => {
        if (closed) return;
        closed = true;
        cleanup();
        try {
          controller.close();
        } catch {
          // Already closed.
        }
      });

      for (const stored of runs.eventsAfter(id, lastSent)) sendEvent(stored);

      const current = runs.get(id);
      if (!closed && current && TERMINAL.includes(current.status)) close();
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
