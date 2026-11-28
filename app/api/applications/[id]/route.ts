import { applicationPatchSchema } from "@/lib/contracts";
import { get, remove, update } from "@/server/repositories/applications";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(_request: Request, context: RouteContext) {
  const { id } = await context.params;
  const application = get(id);
  if (!application) {
    return Response.json({ error: "Application not found." }, { status: 404 });
  }
  return Response.json({ application });
}

export async function PATCH(request: Request, context: RouteContext) {
  const { id } = await context.params;
  let json: unknown;
  try {
    json = await request.json();
  } catch {
    return Response.json({ error: "Request body must be JSON." }, { status: 400 });
  }
  const parsed = applicationPatchSchema.safeParse(json);
  if (!parsed.success) {
    return Response.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid request." },
      { status: 400 },
    );
  }

  const application = update(id, parsed.data);
  if (!application) {
    return Response.json({ error: "Application not found." }, { status: 404 });
  }
  return Response.json({ application });
}

export async function DELETE(_request: Request, context: RouteContext) {
  const { id } = await context.params;
  if (!remove(id)) {
    return Response.json({ error: "Application not found." }, { status: 404 });
  }
  return new Response(null, { status: 204 });
}
