import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import {
  ConversationsListResponseSchema,
  ConversationSummarySchema,
} from "@/core/api/schemas";
import { extractBackendContext, getBackendClient } from "@/server/backend";
import { runBffRoute } from "@/server/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const client = getBackendClient();
  const ctx = extractBackendContext(req);
  const cursor = req.nextUrl.searchParams.get("cursor") ?? undefined;

  return runBffRoute(
    req,
    (at) => client.listConversations(at, cursor, ctx),
    (data) => NextResponse.json(ConversationsListResponseSchema.parse(data)),
  );
}

export async function POST(req: NextRequest) {
  const client = getBackendClient();
  const ctx = extractBackendContext(req);

  let title: string | undefined;
  try {
    const raw: unknown = await req.json();
    const parsed = z.object({ title: z.string().max(120).optional() }).safeParse(raw);
    if (parsed.success) title = parsed.data.title;
  } catch {
    // Empty JSON body is fine for new conversation
  }

  return runBffRoute(
    req,
    (at) => client.createConversation(at, title, ctx),
    (data) =>
      NextResponse.json(
        z.object({ conversation: ConversationSummarySchema }).parse(data),
        { status: 201 },
      ),
  );
}
