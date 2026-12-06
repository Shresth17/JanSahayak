import { NextResponse, type NextRequest } from "next/server";
import { extractBackendContext, getBackendClient } from "@/server/backend";
import { runBffRoute } from "@/server/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const client = getBackendClient();
  const ctx = extractBackendContext(req);

  return runBffRoute(
    req,
    (at) => client.subscribeEvents(at, id, ctx),
    (stream) =>
      new NextResponse(stream, {
        status: 200,
        headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          "X-Accel-Buffering": "no",
          Connection: "keep-alive",
        },
      }),
  );
}
