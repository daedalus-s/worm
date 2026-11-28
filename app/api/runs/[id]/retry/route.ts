import * as runs from "@/server/repositories/runs";
import { getRunner } from "@/server/runner";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const original = runs.get(id);
  if (!original) return Response.json({ error: "Run not found." }, { status: 404 });
  if (original.status === "queued" || original.status === "running") {
    return Response.json({ error: "That run is still active." }, { status: 409 });
  }

  const record = runs.create(original.input);
  getRunner().enqueue(record.id);
  return Response.json({ run: runs.toSummary(record) }, { status: 202 });
}
