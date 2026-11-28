import * as applications from "@/server/repositories/applications";
import * as runs from "@/server/repositories/runs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_request: Request, { params }: Ctx) {
  const { id } = await params;
  const record = runs.get(id);
  if (!record) return Response.json({ error: "Run not found." }, { status: 404 });

  const application = record.applicationId ? applications.get(record.applicationId) : null;
  return Response.json({
    run: runs.toSummary(record),
    output: application
      ? {
          keywords: application.keywords,
          resumeTex: application.resumeTex,
          coverLetterTex: application.coverLetterTex,
        }
      : null,
  });
}
