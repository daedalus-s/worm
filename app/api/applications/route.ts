import { listSummaries } from "@/server/repositories/applications";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return Response.json({ applications: listSummaries() });
}
