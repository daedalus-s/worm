import { runInputSchema } from "@/lib/contracts";
import * as runs from "@/server/repositories/runs";
import { getRunner } from "@/server/runner";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  let json: unknown;
  try {
    json = await request.json();
  } catch {
    return Response.json({ error: "Request body must be JSON." }, { status: 400 });
  }

  const parsed = runInputSchema.safeParse(json);
  if (!parsed.success) {
    return Response.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid request." },
      { status: 400 },
    );
  }

  const record = runs.create(parsed.data);
  getRunner().enqueue(record.id);
  return Response.json({ run: runs.toSummary(record) }, { status: 202 });
}

export async function GET() {
  return Response.json({ runs: runs.listRecent().map(runs.toSummary) });
}
