import type {
  AuthTokenPair,
  BackendClient,
  BackendLoginResult,
  BackendRequestContext,
  MultipartPayload,
} from "@/core/api/backendClient";
import { AppError, parseApiErrorResponse } from "@/core/api/errors";
import type {
  ConversationSummary,
  ConversationsListResponse,
  GeoOption,
  LoginRequest,
  MePatch,
  MeResponse,
  MessagesListResponse,
  PortalConfig,
  SendMessageResponse,
  TicketDetail,
  TicketsListResponse,
} from "@/core/api/schemas";
import {
  ConversationsListResponseSchema,
  ConversationSummarySchema,
  GeoOptionSchema,
  LoginResponseSchema,
  MeResponseSchema,
  MessagesListResponseSchema,
  PortalConfigSchema,
  SendMessageResponseSchema,
  TicketDetailSchema,
  TicketsListResponseSchema,
} from "@/core/api/schemas";
import { z } from "zod";

const TokenPairSchema = z.object({
  access_token: z.string(),
  refresh_token: z.string(),
  expires_in_s: z.number().int().positive(),
});

const UpstreamLoginSchema = LoginResponseSchema.extend({
  tokens: TokenPairSchema,
});

export class HttpBackendClient implements BackendClient {
  constructor(private readonly baseUrl: string) {}

  private url(path: string): string {
    return `${this.baseUrl.replace(/\/$/, "")}${path}`;
  }

  private buildHeaders(
    ctx: BackendRequestContext,
    accessToken?: string,
    extra?: Record<string, string>,
  ): Headers {
    const headers = new Headers(extra);
    if (accessToken) headers.set("Authorization", `Bearer ${accessToken}`);
    if (ctx.locale) headers.set("Accept-Language", ctx.locale);
    if (ctx.clientIp) headers.set("X-Forwarded-For", ctx.clientIp);
    if (ctx.idempotencyKey) headers.set("Idempotency-Key", ctx.idempotencyKey);
    if (ctx.lastEventId) headers.set("Last-Event-ID", ctx.lastEventId);
    return headers;
  }

  private async requestJson<T>(
    path: string,
    schema: z.ZodType<T>,
    init: RequestInit,
  ): Promise<T> {
    let res: Response;
    try {
      res = await fetch(this.url(path), init);
    } catch {
      throw new AppError({
        status: 503,
        code: "SERVER_ERROR",
        messageKey: "errors.serviceUnavailable",
      });
    }
    if (!res.ok) {
      throw await parseApiErrorResponse(res);
    }
    const raw: unknown = await res.json();
    return schema.parse(raw);
  }

  async login(input: LoginRequest, ctx: BackendRequestContext): Promise<BackendLoginResult> {
    return this.requestJson("/auth/login", UpstreamLoginSchema, {
      method: "POST",
      headers: this.buildHeaders(ctx, undefined, { "Content-Type": "application/json" }),
      body: JSON.stringify(input),
    });
  }

  async refresh(refreshToken: string, ctx: BackendRequestContext): Promise<AuthTokenPair> {
    return this.requestJson("/auth/refresh", TokenPairSchema, {
      method: "POST",
      headers: this.buildHeaders(ctx, undefined, { "Content-Type": "application/json" }),
      body: JSON.stringify({ refresh_token: refreshToken }),
    });
  }

  async logout(
    refreshToken: string | undefined,
    ctx: BackendRequestContext,
    opts?: { all?: boolean; accessToken?: string },
  ): Promise<void> {
    await fetch(this.url(`/auth/logout${opts?.all ? "?all=true" : ""}`), {
      method: "POST",
      headers: this.buildHeaders(ctx, opts?.accessToken, { "Content-Type": "application/json" }),
      body: JSON.stringify({ refresh_token: refreshToken }),
    });
  }

  async getPortalConfig(ctx: BackendRequestContext): Promise<PortalConfig> {
    return this.requestJson("/portal-config", PortalConfigSchema, {
      method: "GET",
      headers: this.buildHeaders(ctx),
    });
  }

  async getGeoOptions(
    levelId: string,
    parentId: string | undefined,
    ctx: BackendRequestContext,
  ): Promise<GeoOption[]> {
    const qs = parentId ? `?parent_id=${encodeURIComponent(parentId)}` : "";
    return this.requestJson(`/geo/${encodeURIComponent(levelId)}${qs}`, z.array(GeoOptionSchema), {
      method: "GET",
      headers: this.buildHeaders(ctx),
    });
  }

  async getMe(accessToken: string, ctx: BackendRequestContext): Promise<MeResponse> {
    return this.requestJson("/me", MeResponseSchema, {
      method: "GET",
      headers: this.buildHeaders(ctx, accessToken),
    });
  }

  async updateMe(
    accessToken: string,
    patch: MePatch,
    ctx: BackendRequestContext,
  ): Promise<MeResponse> {
    return this.requestJson("/me", MeResponseSchema, {
      method: "PATCH",
      headers: this.buildHeaders(ctx, accessToken, { "Content-Type": "application/json" }),
      body: JSON.stringify(patch),
    });
  }

  async exportMe(accessToken: string, ctx: BackendRequestContext): Promise<Record<string, unknown>> {
    return this.requestJson("/me/export", z.record(z.string(), z.unknown()), {
      method: "GET",
      headers: this.buildHeaders(ctx, accessToken),
    });
  }

  async deleteMe(accessToken: string, ctx: BackendRequestContext): Promise<void> {
    const res = await fetch(this.url("/me"), {
      method: "DELETE",
      headers: this.buildHeaders(ctx, accessToken),
    });
    if (!res.ok) {
      throw await parseApiErrorResponse(res);
    }
  }

  async listConversations(
    accessToken: string,
    cursor: string | undefined,
    ctx: BackendRequestContext,
  ): Promise<ConversationsListResponse> {
    const qs = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
    return this.requestJson(`/conversations${qs}`, ConversationsListResponseSchema, {
      method: "GET",
      headers: this.buildHeaders(ctx, accessToken),
    });
  }

  async createConversation(
    accessToken: string,
    title: string | undefined,
    ctx: BackendRequestContext,
  ): Promise<{ conversation: ConversationSummary }> {
    return this.requestJson(
      "/conversations",
      z.object({ conversation: ConversationSummarySchema }),
      {
        method: "POST",
        headers: this.buildHeaders(ctx, accessToken, { "Content-Type": "application/json" }),
        body: JSON.stringify({ title }),
      },
    );
  }

  async listMessages(
    accessToken: string,
    conversationId: string,
    cursor: string | undefined,
    ctx: BackendRequestContext,
  ): Promise<MessagesListResponse> {
    const qs = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
    return this.requestJson(
      `/conversations/${encodeURIComponent(conversationId)}/messages${qs}`,
      MessagesListResponseSchema,
      {
        method: "GET",
        headers: this.buildHeaders(ctx, accessToken),
      },
    );
  }

  async sendMessage(
    accessToken: string,
    conversationId: string,
    body: MultipartPayload,
    ctx: BackendRequestContext,
  ): Promise<SendMessageResponse> {
    if (body instanceof FormData) {
      return this.requestJson(
        `/conversations/${encodeURIComponent(conversationId)}/messages`,
        SendMessageResponseSchema,
        {
          method: "POST",
          headers: this.buildHeaders(ctx, accessToken),
          body,
        },
      );
    }

    const init: RequestInit & { duplex: "half" } = {
      method: "POST",
      headers: this.buildHeaders(ctx, accessToken, { "Content-Type": body.contentType }),
      body: body.stream,
      duplex: "half",
    };
    return this.requestJson(
      `/conversations/${encodeURIComponent(conversationId)}/messages`,
      SendMessageResponseSchema,
      init,
    );
  }

  async subscribeEvents(
    accessToken: string,
    conversationId: string,
    ctx: BackendRequestContext,
  ): Promise<ReadableStream<Uint8Array>> {
    const res = await fetch(
      this.url(`/conversations/${encodeURIComponent(conversationId)}/events`),
      {
        method: "GET",
        headers: this.buildHeaders(ctx, accessToken, { Accept: "text/event-stream" }),
        signal: ctx.signal,
      },
    );
    if (!res.ok || !res.body) {
      throw await parseApiErrorResponse(res);
    }
    return res.body;
  }

  async listTickets(
    accessToken: string,
    params: { status?: string; cursor?: string },
    ctx: BackendRequestContext,
  ): Promise<TicketsListResponse> {
    const sp = new URLSearchParams();
    if (params.status) sp.set("status", params.status);
    if (params.cursor) sp.set("cursor", params.cursor);
    const qs = sp.toString() ? `?${sp.toString()}` : "";
    return this.requestJson(`/tickets${qs}`, TicketsListResponseSchema, {
      method: "GET",
      headers: this.buildHeaders(ctx, accessToken),
    });
  }

  async getTicket(
    accessToken: string,
    trackingId: string,
    ctx: BackendRequestContext,
  ): Promise<TicketDetail> {
    return this.requestJson(`/tickets/${encodeURIComponent(trackingId)}`, TicketDetailSchema, {
      method: "GET",
      headers: this.buildHeaders(ctx, accessToken),
    });
  }

  async closeTicket(accessToken: string, trackingId: string, ctx: BackendRequestContext): Promise<TicketDetail> {
    return this.requestJson(`/tickets/${encodeURIComponent(trackingId)}/close`, TicketDetailSchema, {
      method: "POST",
      headers: this.buildHeaders(ctx, accessToken),
    });
  }
}
