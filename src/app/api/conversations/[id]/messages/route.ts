import { NextResponse, type NextRequest } from "next/server";
import type { MultipartPayload } from "@/core/api/backendClient";
import { AppError } from "@/core/api/errors";
import {
  MessagesListResponseSchema,
  SendMessageResponseSchema,
} from "@/core/api/schemas";
import { evaluateDemoGuard } from "@/core/config/env";
import { extractBackendContext, getBackendClient } from "@/server/backend";
import { runBffRoute } from "@/server/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const cursor = req.nextUrl.searchParams.get("cursor") ?? undefined;
  const client = getBackendClient();
  const ctx = extractBackendContext(req);

  return runBffRoute(
    req,
    (at) => client.listMessages(at, id, cursor, ctx),
    (data) => NextResponse.json(MessagesListResponseSchema.parse(data)),
  );
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const client = getBackendClient();
  const ctx = extractBackendContext(req);
  const guard = evaluateDemoGuard();

  const contentType = req.headers.get("content-type") ?? "";
  let payload: MultipartPayload;

  if (guard.backendMode === "http" && req.body && contentType) {
    // Stream multipart upstream without buffering when forwarding to FastAPI
    payload = { stream: req.body, contentType };
  } else {
    try {
      payload = await req.formData();
    } catch {
      return NextResponse.json(
        { code: "UNSUPPORTED_MEDIA_TYPE", message_key: "errors.unsupportedMediaType" },
        { status: 415 },
      );
    }
  }

  return runBffRoute(
    req,
    async (at) => {
      if (!at) {
        throw new AppError({
          status: 401,
          code: "AUTH_SESSION_EXPIRED",
          messageKey: "errors.authSessionExpired",
        });
      }
      return client.sendMessage(at, id, payload, ctx);
    },
    (data) => NextResponse.json(SendMessageResponseSchema.parse(data), { status: 201 }),
  );
}
