import { getRunner } from "@/server/runner";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const cancelled = await getRunner().cancel(id);
  if (!cancelled) {
    return Response.json({ error: "Run not found or already finished." }, { status: 409 });
  }
  return Response.json({ ok: true });
}
