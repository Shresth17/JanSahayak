import { assertMockReportsClosed } from "./caseReports";
import crypto from "node:crypto";
import type {
  AuthTokenPair,
  BackendClient,
  BackendLoginResult,
  BackendRequestContext,
  MultipartPayload,
} from "@/core/api/backendClient";
import { AppError } from "@/core/api/errors";
import type {
  ChatMessage,
  ConversationsListResponse,
  ConversationSummary,
  GeoOption,
  InspectorSnapshot,
  LoginRequest,
  MePatch,
  MeResponse,
  MessagesListResponse,
  PipelineStep,
  PortalConfig,
  SendMessageMeta,
  SendMessageResponse,
  SseEvent,
  TicketDetail,
  TicketsListResponse,
  TraceStage,
} from "@/core/api/schemas";
import { isMessagePartKind, SendMessageMetaSchema } from "@/core/api/schemas";
import { buildMockAudioDataUrl } from "./audioSynth";
import { applyCitizenResolutionDecisionToStore, classifyResolutionDecision, clearClosedCaseRequests, syncOfficialCaseToPortalStore } from "@/server/officialSync";
import { getSamplePortalConfig, type MockCartridgeId } from "./configs";
import {
  getMockStore,
  maskPhoneE164,
  verify_demo_credential,
  type MockUserRow,
} from "./db";

const ACCESS_TTL_MS = 15 * 60 * 1000;
const REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const RATE_LIMIT_MAX_ATTEMPTS = 5;

function toMeResponse(user: MockUserRow): MeResponse {
  return {
    user_id: user.id,
    phone_masked: maskPhoneE164(user.phone_e164),
    ...(user.display_name ? { display_name: user.display_name } : {}),
    preferred_locale: user.preferred_locale,
    preferred_voice_locale: user.preferred_voice_locale ?? "hi",
    default_location: { ...user.default_location },
    profile_extra: { ...user.profile_extra },
    ...(user.consent_version ? { consent_version: user.consent_version } : {}),
    ...(user.consent_at ? { consent_at: user.consent_at } : {}),
    notification_prefs: { ...user.notification_prefs },
  };
}

function resolveCartridgeId(ctx: BackendRequestContext): MockCartridgeId {
  const store = getMockStore();
  if (ctx.mockCartridge === "enterprise-ops-v1" || ctx.mockCartridge === "up-jansunwai-1076") {
    return ctx.mockCartridge;
  }
  return store.activeCartridgeId;
}

export class InMemoryBackendClient implements BackendClient {
  private issueTokens(userId: string, familyId: string = crypto.randomUUID()): AuthTokenPair {
    const store = getMockStore();
    const now = Date.now();
    const accessToken = `jsat_${crypto.randomBytes(24).toString("hex")}`;
    const refreshToken = `jsrt_${crypto.randomBytes(24).toString("hex")}`;

    store.accessTokens.set(accessToken, { userId, expiresAt: now + ACCESS_TTL_MS });
    store.refreshTokens.set(refreshToken, {
      userId,
      familyId,
      expiresAt: now + REFRESH_TTL_MS,
      revoked: false,
    });

    return {
      access_token: accessToken,
      refresh_token: refreshToken,
      expires_in_s: Math.floor(ACCESS_TTL_MS / 1000),
    };
  }

  private authenticateAccessToken(accessToken: string): MockUserRow {
    const store = getMockStore();
    const record = store.accessTokens.get(accessToken);
    if (!record || record.expiresAt <= Date.now()) {
      throw new AppError({
        status: 401,
        code: "AUTH_SESSION_EXPIRED",
        messageKey: "errors.authSessionExpired",
      });
    }
    const user = store.users.get(record.userId);
    if (!user) {
      throw new AppError({
        status: 401,
        code: "AUTH_SESSION_EXPIRED",
        messageKey: "errors.authSessionExpired",
      });
    }
    return user;
  }

  private checkRateLimit(key: string): void {
    const store = getMockStore();
    const now = Date.now();
    const entry = store.rateLimits.get(key);
    if (!entry) return;
    if (entry.resetAt <= now) {
      store.rateLimits.delete(key);
      return;
    }
    if (entry.count >= RATE_LIMIT_MAX_ATTEMPTS) {
      const retryAfterS = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      throw new AppError({
        status: 429,
        code: "AUTH_RATE_LIMITED",
        messageKey: "auth.common.rateLimitNotice",
        retryAfterS,
      });
    }
  }

  private recordFailedAttempt(key: string): number {
    const store = getMockStore();
    const now = Date.now();
    const existing = store.rateLimits.get(key);
    if (!existing || existing.resetAt <= now) {
      store.rateLimits.set(key, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
      return 1;
    }
    existing.count += 1;
    return existing.count;
  }

  private clearRateLimit(key: string): void {
    getMockStore().rateLimits.delete(key);
  }

  async login(input: LoginRequest, ctx: BackendRequestContext): Promise<BackendLoginResult> {
    const store = getMockStore();
    const phoneKey = `phone:${input.phone_e164}`;
    const ipKey = `ip:${ctx.clientIp ?? "unknown"}`;

    this.checkRateLimit(phoneKey);
    this.checkRateLimit(ipKey);

    if (!verify_demo_credential(input.phone_e164, input.access_code)) {
      const phoneCount = this.recordFailedAttempt(phoneKey);
      const ipCount = this.recordFailedAttempt(ipKey);
      if (phoneCount >= RATE_LIMIT_MAX_ATTEMPTS || ipCount >= RATE_LIMIT_MAX_ATTEMPTS) {
        this.checkRateLimit(phoneKey);
        this.checkRateLimit(ipKey);
      }
      throw new AppError({
        status: 401,
        code: "AUTH_INVALID_CREDENTIALS",
        messageKey: "auth.providers.phoneLast4.invalidCredentials",
      });
    }

    this.clearRateLimit(phoneKey);
    this.clearRateLimit(ipKey);

    const nowIso = new Date().toISOString();
    const existingId = store.userIdByPhone.get(input.phone_e164);
    let user: MockUserRow;
    let isNewUser = false;

    if (existingId && store.users.has(existingId)) {
      user = store.users.get(existingId)!;
      user.last_login_at = nowIso;
      user.consent_version = input.consent_version;
      user.consent_at = nowIso;
    } else {
      isNewUser = true;
      const newId = `usr_${crypto.randomUUID()}`;
      user = {
        id: newId,
        phone_e164: input.phone_e164,
        preferred_locale: ctx.locale === "en" ? "en" : "hi",
        preferred_voice_locale: "hi",
        default_location: {},
        profile_extra: {},
        consent_version: input.consent_version,
        consent_at: nowIso,
        notification_prefs: {
          whatsapp: true,
          sms: true,
          in_app: true,
        },
        created_at: nowIso,
        last_login_at: nowIso,
      };
      store.users.set(newId, user);
      store.userIdByPhone.set(input.phone_e164, newId);
    }

    const tokens = this.issueTokens(user.id);
    return {
      user_id: user.id,
      is_new_user: isNewUser,
      tokens,
    };
  }

  async refresh(refreshToken: string): Promise<AuthTokenPair> {
    const store = getMockStore();
    const record = store.refreshTokens.get(refreshToken);
    if (!record || record.revoked || record.expiresAt <= Date.now()) {
      throw new AppError({
        status: 401,
        code: "AUTH_SESSION_EXPIRED",
        messageKey: "errors.authSessionExpired",
      });
    }
    if (!store.users.has(record.userId)) {
      throw new AppError({
        status: 401,
        code: "AUTH_SESSION_EXPIRED",
        messageKey: "errors.authSessionExpired",
      });
    }
    record.revoked = true;
    return this.issueTokens(record.userId, record.familyId);
  }

  async logout(
    refreshToken: string | undefined,
    _ctx: BackendRequestContext,
    opts?: { all?: boolean; accessToken?: string },
  ): Promise<void> {
    const store = getMockStore();
    let targetUserId: string | undefined;

    if (refreshToken) {
      const rt = store.refreshTokens.get(refreshToken);
      if (rt) {
        rt.revoked = true;
        targetUserId = rt.userId;
      }
    }
    if (opts?.accessToken) {
      const at = store.accessTokens.get(opts.accessToken);
      if (at) {
        targetUserId = targetUserId ?? at.userId;
        store.accessTokens.delete(opts.accessToken);
      }
    }
    if (opts?.all && targetUserId) {
      for (const [token, rec] of store.refreshTokens.entries()) {
        if (rec.userId === targetUserId) {
          rec.revoked = true;
          store.refreshTokens.set(token, rec);
        }
      }
      for (const [token, rec] of store.accessTokens.entries()) {
        if (rec.userId === targetUserId) {
          store.accessTokens.delete(token);
        }
      }
    }
  }

  async getPortalConfig(ctx: BackendRequestContext): Promise<PortalConfig> {
    return getSamplePortalConfig(resolveCartridgeId(ctx));
  }

  async getGeoOptions(levelId: string, parentId: string | undefined): Promise<GeoOption[]> {
    const store = getMockStore();
    if (levelId === "district") return store.geoData.district;
    if (levelId === "block") {
      if (!parentId) return [];
      return store.geoData.blockByDistrict[parentId] ?? [];
    }
    if (levelId === "region") return store.geoData.region;
    return [];
  }

  async getMe(accessToken: string): Promise<MeResponse> {
    const user = this.authenticateAccessToken(accessToken);
    return toMeResponse(user);
  }

  async updateMe(accessToken: string, patch: MePatch): Promise<MeResponse> {
    const user = this.authenticateAccessToken(accessToken);
    if (patch.display_name !== undefined) {
      user.display_name = patch.display_name.trim() || undefined;
    }
    if (patch.preferred_locale !== undefined) {
      user.preferred_locale = patch.preferred_locale;
    }
    if (patch.preferred_voice_locale !== undefined) {
      user.preferred_voice_locale = patch.preferred_voice_locale;
    }
    if (patch.default_location !== undefined) {
      user.default_location = { ...patch.default_location };
    }
    if (patch.profile_extra !== undefined) {
      user.profile_extra = { ...patch.profile_extra };
    }
    if (patch.notification_prefs !== undefined) {
      user.notification_prefs = { ...patch.notification_prefs };
    }
    return toMeResponse(user);
  }

  async exportMe(accessToken: string): Promise<Record<string, unknown>> {
    const store = getMockStore();
    const user = this.authenticateAccessToken(accessToken);
    const conversations = Array.from(store.conversations.values())
      .filter((c) => c.ownerUserId === user.id)
      .map((c) => c.summary);
    const tickets = Array.from(store.tickets.values())
      .filter((t) => t.ownerUserId === user.id)
      .map((t) => t.detail);

    return {
      exported_at: new Date().toISOString(),
      profile: toMeResponse(user),
      conversations,
      tickets,
    };
  }

  async deleteMe(accessToken: string): Promise<void> {
    const store = getMockStore();
    const user = this.authenticateAccessToken(accessToken);
    store.userIdByPhone.delete(user.phone_e164);
    store.users.delete(user.id);
    for (const [token, rec] of store.accessTokens.entries()) {
      if (rec.userId === user.id) store.accessTokens.delete(token);
    }
    for (const [token, rec] of store.refreshTokens.entries()) {
      if (rec.userId === user.id) store.refreshTokens.delete(token);
    }
  }

  async listConversations(
    accessToken: string,
    _cursor: string | undefined,
  ): Promise<ConversationsListResponse> {
    const store = getMockStore();
    const user = this.authenticateAccessToken(accessToken);
    const items = Array.from(store.conversations.values())
      .filter((c) => c.ownerUserId === user.id)
      .map((c) => c.summary)
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    return { items };
  }

  async createConversation(
    accessToken: string,
    title: string | undefined,
    ctx: BackendRequestContext,
  ): Promise<{ conversation: ConversationSummary }> {
    const store = getMockStore();
    const user = this.authenticateAccessToken(accessToken);
    const now = new Date().toISOString();

    const customTitle = title?.trim();
    if (!customTitle) {
      const existingEmpty = Array.from(store.conversations.values())
        .filter(
          (c) =>
            c.ownerUserId === user.id &&
            (store.messages.get(c.summary.id)?.length ?? 0) === 0,
        )
        .sort((a, b) => b.summary.updated_at.localeCompare(a.summary.updated_at))[0];
      if (existingEmpty) {
        existingEmpty.summary.updated_at = now;
        existingEmpty.summary.title_i18n = existingEmpty.summary.title_i18n ?? {
          en: "New complaint",
          hi: "नई शिकायत",
        };
        if (
          existingEmpty.summary.title === "New request" ||
          existingEmpty.summary.title === "नई बातचीत" ||
          existingEmpty.summary.title === "New complaint" ||
          existingEmpty.summary.title === "नई शिकायत"
        ) {
          existingEmpty.summary.title = ctx.locale === "en" ? "New complaint" : "नई शिकायत";
        }
        return { conversation: existingEmpty.summary };
      }
    }

    const id = `conv_${crypto.randomUUID().slice(0, 8)}`;
    const summary: ConversationSummary = {
      id,
      title: customTitle || (ctx.locale === "en" ? "New complaint" : "नई शिकायत"),
      ...(!customTitle ? { title_i18n: { en: "New complaint", hi: "नई शिकायत" } } : {}),
      created_at: now,
      updated_at: now,
      cartridge_id: resolveCartridgeId(ctx),
    };
    store.conversations.set(id, { ownerUserId: user.id, summary });
    store.messages.set(id, []);
    return { conversation: summary };
  }

  async listMessages(
    accessToken: string,
    conversationId: string,
    _cursor: string | undefined,
  ): Promise<MessagesListResponse> {
    const store = getMockStore();
    const user = this.authenticateAccessToken(accessToken);
    const conv = store.conversations.get(conversationId);
    if (!conv || conv.ownerUserId !== user.id) {
      throw new AppError({
        status: 404,
        code: "NOT_FOUND",
        messageKey: "errors.notFound",
      });
    }
    return { items: [...(store.messages.get(conversationId) ?? [])] };
  }

  private emitSse(conversationId: string, event: SseEvent): void {
    const subs = getMockStore().sseSubscribers.get(conversationId);
    if (!subs) return;
    for (const cb of subs) {
      cb(event);
    }
  }

  async sendMessage(
    accessToken: string,
    conversationId: string,
    body: MultipartPayload,
    ctx: BackendRequestContext,
  ): Promise<SendMessageResponse> {
    if (!(body instanceof FormData)) {
      throw new AppError({
        status: 415,
        code: "UNSUPPORTED_MEDIA_TYPE",
        messageKey: "errors.unsupportedMediaType",
      });
    }
    const store = getMockStore();
    const user = this.authenticateAccessToken(accessToken);
    let convRecord = store.conversations.get(conversationId);
    if (!convRecord) {
      const now = new Date().toISOString();
      convRecord = {
        ownerUserId: user.id,
        summary: {
          id: conversationId,
          title: ctx.locale === "en" ? "Support thread" : "सहायता बातचीत",
          created_at: now,
          updated_at: now,
          cartridge_id: resolveCartridgeId(ctx),
        },
      };
      store.conversations.set(conversationId, convRecord);
      store.messages.set(conversationId, []);
    } else if (convRecord.ownerUserId !== user.id) {
      throw new AppError({ status: 403, code: "FORBIDDEN", messageKey: "errors.forbidden" });
    }

    const rawMeta = body.get("meta");
    if (typeof rawMeta !== "string") {
      throw new AppError({
        status: 422,
        code: "VALIDATION_ERROR",
        messageKey: "errors.validation",
      });
    }
    let parsedMeta: SendMessageMeta;
    try {
      parsedMeta = SendMessageMetaSchema.parse(JSON.parse(rawMeta));
    } catch {
      throw new AppError({
        status: 422,
        code: "VALIDATION_ERROR",
        messageKey: "errors.validation",
      });
    }

    if (ctx.mockScenario === "upload_failure") {
      const failKey = `fail:${user.id}:${parsedMeta.client_msg_id}`;
      if (!store.rateLimits.has(failKey)) {
        store.rateLimits.set(failKey, { count: 1, resetAt: Date.now() + 60_000 });
        throw new AppError({
          status: 503,
          code: "SERVER_ERROR",
          messageKey: "errors.serviceUnavailable",
        });
      }
      store.rateLimits.delete(failKey);
    }

    const idemKey = `${user.id}:${conversationId}:${ctx.idempotencyKey ?? parsedMeta.client_msg_id}`;
    const existingIdem = store.idempotency.get(idemKey);
    if (existingIdem) {
      return existingIdem;
    }

    const textVal = body.get("text");
    const text = typeof textVal === "string" ? textVal.trim() : "";

    const threadMessages = store.messages.get(conversationId) ?? [];
    const pendingResClarifier = threadMessages
      .flatMap((m) => m.parts)
      .find(
        (p): p is Extract<ChatMessage["parts"][number], { kind: "clarifier" }> =>
          isMessagePartKind(p, "clarifier") &&
          !p.answered &&
          p.interruptId.startsWith("res_feedback_"),
      );
    const activeResInterruptId = parsedMeta.interrupt_id?.startsWith("res_feedback_")
      ? parsedMeta.interrupt_id
      : pendingResClarifier?.interruptId;

    if (parsedMeta.interrupt_id) {
      const intr = store.interrupts.get(parsedMeta.interrupt_id);
      if (intr && intr.resolved) {
        throw new AppError({
          status: 409,
          code: "INTERRUPT_ALREADY_RESOLVED",
          messageKey: "chat.clarifierAlreadyResolved",
        });
      }
      if (intr) {
        intr.resolved = true;
        intr.resolvedAt = new Date().toISOString();
        convRecord.summary.pending_interrupt_id = undefined;
      }
      const list = store.messages.get(conversationId) ?? [];
      for (const m of list) {
        for (const part of m.parts) {
          if (
            isMessagePartKind(part, "clarifier") &&
            part.interruptId === parsedMeta.interrupt_id
          ) {
            if (!intr && part.answered) {
              throw new AppError({
                status: 409,
                code: "INTERRUPT_ALREADY_RESOLVED",
                messageKey: "chat.clarifierAlreadyResolved",
              });
            }
            part.answered = true;
          }
        }
      }
    }

    const images = body.getAll("images").filter((v): v is File => v instanceof File);
    const audio = body.get("audio");

    const parts: ChatMessage["parts"] = [];
    if (text) {
      parts.push({ kind: "text", text, lang: parsedMeta.locale });
    }
    for (const img of images) {
      const buf = Buffer.from(await img.arrayBuffer());
      const mime = img.type || "image/jpeg";
      parts.push({
        kind: "image",
        url: `data:${mime};base64,${buf.toString("base64")}`,
      });
    }
    if (audio instanceof File) {
      const buf = Buffer.from(await audio.arrayBuffer());
      const mime = audio.type || "audio/webm";
      parts.push({
        kind: "audio",
        url: `data:${mime};base64,${buf.toString("base64")}`,
        durationMs: 4000,
      });
    }
    if (parts.length === 0 && parsedMeta.device_geo) {
      const accuracyLabel =
        parsedMeta.device_geo.accuracy_m !== undefined
          ? ` (±${Math.round(parsedMeta.device_geo.accuracy_m)}m)`
          : "";
      parts.push({
        kind: "text",
        text: `Current GPS location shared${accuracyLabel}`,
        text_i18n: {
          en: `Current GPS location shared${accuracyLabel}`,
          hi: `वर्तमान जीपीएस स्थान साझा किया गया${accuracyLabel}`,
        },
      });
    }

    if (parts.length === 0) {
      throw new AppError({
        status: 422,
        code: "VALIDATION_ERROR",
        messageKey: "errors.validation",
      });
    }

    const feedbackCaseId = activeResInterruptId
      ? pendingResClarifier?.caseId ?? /^res_feedback_([^_]+)_/.exec(activeResInterruptId)?.[1]
      : undefined;
    const resolutionResponse = feedbackCaseId ? { caseId: feedbackCaseId, classified: classifyResolutionDecision(text) } : undefined;
    if (resolutionResponse && ["SATISFIED", "NEEDS_TIME"].includes(resolutionResponse.classified.decision)) {
      assertMockReportsClosed(resolutionResponse.caseId);
    }

    const nowIso = new Date().toISOString();
    const userMessage: ChatMessage = {
      id: `msg_${crypto.randomUUID().slice(0, 10)}`,
      conversation_id: conversationId,
      role: "citizen",
      client_msg_id: parsedMeta.client_msg_id,
      created_at: nowIso,
      status: "delivered",
      parts,
    };

    const thread = store.messages.get(conversationId) ?? [];
    thread.push(userMessage);
    store.messages.set(conversationId, thread);

    convRecord.summary.updated_at = nowIso;
    if (text) {
      convRecord.summary.title = text.slice(0, 42);
      convRecord.summary.last_message_preview = text.slice(0, 80);
    }

    const runId = `run_${crypto.randomUUID().slice(0, 8)}`;
    const response: SendMessageResponse = { user_message: userMessage, run_id: runId };
    store.idempotency.set(idemKey, response);

    if (resolutionResponse) {
      const { caseId, classified } = resolutionResponse;
      setTimeout(() => {
        applyCitizenResolutionDecisionToStore({
          userId: user.id,
          conversationId,
          caseId,
          decision: classified.decision,
          comment: classified.comment,
          locale: parsedMeta.locale,
        });
      }, 120);
      return response;
    }

    // Trigger asynchronous simulated LangGraph pipeline + SSE events
    this.scheduleMockAgentReply({
      userId: user.id,
      conversationId,
      runId,
      text,
      hasImages: images.length > 0,
      hasAudio: audio instanceof File,
      meta: parsedMeta,
      ctx,
    });

    return response;
  }

  private scheduleMockAgentReply(input: {
    userId: string;
    conversationId: string;
    runId: string;
    text: string;
    hasImages: boolean;
    hasAudio: boolean;
    meta: SendMessageMeta;
    ctx: BackendRequestContext;
  }): void {
    const store = getMockStore();
    const cartridge = resolveCartridgeId(input.ctx);
    const isEn = input.meta.locale === "en";
    const scenario = input.ctx.mockScenario;

    // Determine effective scenario heuristically if not explicitly set
    let effectiveScenario = scenario;
    if (!effectiveScenario) {
      const lower = input.text.toLowerCase();
      if (input.meta.interrupt_id) {
        effectiveScenario = "clarifier_resume";
      } else if (lower.includes("rti") || lower.includes("court") || lower.includes("sub-judice")) {
        effectiveScenario = "rti_exclusion";
      } else if (
        !input.meta.exif_gps &&
        !input.meta.device_geo &&
        !lower.includes("lucknow") &&
        !lower.includes("varanasi") &&
        !lower.includes("block") &&
        !lower.includes("ward") &&
        !lower.includes("region") &&
        !input.hasImages &&
        lower.length > 0 &&
        lower.length < 36
      ) {
        effectiveScenario = "missing_location";
      } else {
        effectiveScenario = "happy_path";
      }
    }

    const progressMsgId = `msg_${crypto.randomUUID().slice(0, 10)}`;
    const initialSteps: PipelineStep[] = [
      { id: "privacy", labelKey: "chat.pipeline.privacy", state: "active" },
      { id: "fusion", labelKey: "chat.pipeline.fusion", state: "pending" },
      { id: "slot_check", labelKey: "chat.pipeline.slot_check", state: "pending" },
      { id: "triage", labelKey: "chat.pipeline.triage", state: "pending" },
      { id: "radar", labelKey: "chat.pipeline.radar", state: "pending" },
      { id: "dispatch", labelKey: "chat.pipeline.dispatch", state: "pending" },
    ];

    const progressMsg: ChatMessage = {
      id: progressMsgId,
      conversation_id: input.conversationId,
      role: "agent",
      created_at: new Date().toISOString(),
      status: "processing",
      parts: [{ kind: "pipeline_progress", steps: initialSteps }],
    };

    const thread = store.messages.get(input.conversationId) ?? [];
    thread.push(progressMsg);
    store.messages.set(input.conversationId, thread);

    setTimeout(() => {
      this.emitSse(input.conversationId, {
        type: "message",
        id: `evt_${crypto.randomUUID().slice(0, 8)}`,
        message: progressMsg,
      });
    }, 30);

    const stages: Array<{ id: TraceStage["stage"]; delay: number }> = [
      { id: "privacy", delay: 120 },
      { id: "fusion", delay: 240 },
      { id: "slot_check", delay: 360 },
      { id: "triage", delay: 480 },
      { id: "radar", delay: 600 },
      { id: "dispatch", delay: 720 },
    ];

    stages.forEach((st, idx) => {
      setTimeout(() => {
        if (effectiveScenario === "missing_location" && idx > 2) return;
        const nextSteps: PipelineStep[] = initialSteps.map((step, sIdx) => ({
          ...step,
          state: sIdx < idx ? "done" : sIdx === idx ? "done" : sIdx === idx + 1 ? "active" : "pending",
        }));
        progressMsg.parts = [{ kind: "pipeline_progress", steps: nextSteps }];
        this.emitSse(input.conversationId, {
          type: "pipeline_step",
          id: `evt_${crypto.randomUUID().slice(0, 8)}`,
          message_id: progressMsgId,
          steps: nextSteps,
        });
        this.emitSse(input.conversationId, {
          type: "trace",
          id: `evt_${crypto.randomUUID().slice(0, 8)}`,
          run_id: input.runId,
          trace: {
            stage: st.id,
            status: effectiveScenario === "missing_location" && idx === 2 ? "interrupted" : "completed",
            duration_ms: 45 + idx * 18,
            detail: {
              confidence: 0.91,
              urgency_score: 0.74,
              speech_photo_consistency: input.hasAudio && input.hasImages ? 0.94 : 0.85,
              pii_tokens_redacted: 0,
              cartridge,
            },
          },
        });
      }, st.delay);
    });

    const finalDelay = effectiveScenario === "missing_location" ? 450 : 840;
    setTimeout(() => {
      progressMsg.status = "delivered";
      const outcomeMsg = this.buildScenarioOutcome({
        userId: input.userId,
        conversationId: input.conversationId,
        scenario: effectiveScenario!,
        cartridge,
        isEn,
      });
      const messages = store.messages.get(input.conversationId) ?? [];
      messages.push(outcomeMsg);
      store.messages.set(input.conversationId, messages);
      this.emitSse(input.conversationId, {
        type: "message",
        id: `evt_${crypto.randomUUID().slice(0, 8)}`,
        message: outcomeMsg,
      });
    }, finalDelay);
  }

  private buildScenarioOutcome(params: {
    userId: string;
    conversationId: string;
    scenario: string;
    cartridge: MockCartridgeId;
    isEn: boolean;
  }): ChatMessage {
    const store = getMockStore();
    const now = new Date().toISOString();
    const isEnterprise = params.cartridge === "enterprise-ops-v1";
    const trackingId = isEnterprise
      ? `OPS-${Math.floor(100000 + Math.random() * 900000)}`
      : `JS-${Math.floor(100000 + Math.random() * 900000)}`;

    if (params.scenario === "missing_location") {
      const interruptId = `intr_${crypto.randomUUID().slice(0, 8)}`;
      const questionEn = isEnterprise
        ? "Which region or site is affected by this issue?"
        : "Could you share the area, landmark, or locality for this issue?";
      const questionHi = isEnterprise
        ? "यह समस्या किस रीजन या साइट से संबंधित है?"
        : "कृपया समस्या का स्थान, मोहल्ला या नजदीकी पहचान बताएं?";
      const question = params.isEn ? questionEn : questionHi;
      const repliesEn = isEnterprise ? ["North Region", "West Region", "South Region"] : undefined;
      const repliesHi = isEnterprise ? ["नॉर्थ रीजन", "वेस्ट रीजन", "साउथ रीजन"] : undefined;

      store.interrupts.set(interruptId, {
        interruptId,
        conversationId: params.conversationId,
        messageId: `msg_clarifier_${interruptId}`,
        slot: "location",
        resolved: false,
        originalPrompt: question,
      });
      const conv = store.conversations.get(params.conversationId);
      if (conv) conv.summary.pending_interrupt_id = interruptId;

      return {
        id: `msg_clarifier_${interruptId}`,
        conversation_id: params.conversationId,
        role: "agent",
        created_at: now,
        status: "delivered",
        parts: [
          {
            kind: "clarifier",
            interruptId,
            slot: "location",
            question,
            question_i18n: { en: questionEn, hi: questionHi },
            ...(repliesEn && repliesHi
              ? {
                  quickReplies: params.isEn ? repliesEn : repliesHi,
                  quickReplies_i18n: { en: repliesEn, hi: repliesHi },
                }
              : {}),
            answered: false,
            audioUrl: buildMockAudioDataUrl("clarifier"),
          },
        ],
      };
    }

    if (params.scenario === "rti_exclusion") {
      const titleEn = "Information requests go via RTI portal";
      const titleHi = "सूचना अनुरोध आरटीआई पोर्टल पर दर्ज करें";
      const bodyEn =
        "Right to Information (RTI) queries are handled on the official RTI portal rather than grievance intake.";
      const bodyHi =
        "सूचना का अधिकार (RTI) से जुड़े प्रश्न शिकायत निवारण के बजाय आधिकारिक आरटीआई पोर्टल के माध्यम से लिए जाते हैं।";
      const ctaEn = "Open RTI guidance";
      const ctaHi = "आरटीआई मार्गदर्शन देखें";
      return {
        id: `msg_${crypto.randomUUID().slice(0, 10)}`,
        conversation_id: params.conversationId,
        role: "agent",
        created_at: now,
        status: "delivered",
        parts: [
          {
            kind: "redirect",
            code: "IGRS_RTI_EXCLUSION",
            title: params.isEn ? titleEn : titleHi,
            title_i18n: { en: titleEn, hi: titleHi },
            body: params.isEn ? bodyEn : bodyHi,
            body_i18n: { en: bodyEn, hi: bodyHi },
            cta: {
              label: params.isEn ? ctaEn : ctaHi,
              label_i18n: { en: ctaEn, hi: ctaHi },
              href: "/legal/terms",
            },
            audioUrl: buildMockAudioDataUrl("redirect"),
          },
        ],
      };
    }

    if (params.scenario === "fake_closure") {
      const escNoteEn = "Your case was re-opened and sent to a senior officer for verification.";
      const escNoteHi =
        "आपका मामला फिर से खोला गया है और सत्यापन के लिए वरिष्ठ अधिकारी को भेजा गया है।";
      const reopenedTicket: TicketDetail = {
        trackingId,
        status: "reopened_escalated",
        createdAt: now,
        primaryDepartment: {
          id: "dept-water",
          label: isEnterprise ? "Site Reliability Ops" : "Public Works & Water",
          label_i18n: isEnterprise
            ? { en: "Site Reliability Ops", hi: "साइट रिलायबिलिटी ऑप्स" }
            : { en: "Public Works & Water", hi: "लोक निर्माण एवं जल विभाग" },
        },
        secondaryDepartments: [],
        eta: isEnterprise ? { value: 4, unit: "hours" } : { value: 2, unit: "days" },
        reopened: true,
        cartridgeId: params.cartridge,
        conversationId: params.conversationId,
        escalation: {
          currentIndex: 1,
          steps: [
            {
              id: "l1",
              label: isEnterprise ? "Tier 1 Ops" : "Field Officer",
              label_i18n: isEnterprise
                ? { en: "Tier 1 Ops", hi: "टियर 1 ऑप्स" }
                : { en: "Field Officer", hi: "क्षेत्रीय अधिकारी" },
              state: "done",
            },
            {
              id: "l2",
              label: isEnterprise ? "Regional Lead" : "Senior Nodal Officer",
              label_i18n: isEnterprise
                ? { en: "Regional Lead", hi: "क्षेत्रीय प्रमुख" }
                : { en: "Senior Nodal Officer", hi: "वरिष्ठ नोडल अधिकारी" },
              due: isEnterprise ? { value: 4, unit: "hours" } : { value: 2, unit: "days" },
              state: "current",
            },
            {
              id: "l3",
              label: isEnterprise ? "Director Escalation" : "Appellate Authority",
              label_i18n: isEnterprise
                ? { en: "Director Escalation", hi: "निदेशक एस्केलेशन" }
                : { en: "Appellate Authority", hi: "अपीलीय अधिकारी" },
              due: isEnterprise ? { value: 12, unit: "hours" } : { value: 5, unit: "days" },
              state: "upcoming",
            },
          ],
        },
        timeline: [
          { at: now, status: "submitted" },
          { at: now, status: "closed_previous" },
          {
            at: now,
            status: "reopened_escalated",
            note: params.isEn
              ? "Re-opened and assigned to a senior officer."
              : "मामला पुनः खोलकर वरिष्ठ अधिकारी को भेजा गया।",
          },
        ],
      };
      store.tickets.set(trackingId, { ownerUserId: params.userId, detail: reopenedTicket });

      return {
        id: `msg_${crypto.randomUUID().slice(0, 10)}`,
        conversation_id: params.conversationId,
        role: "agent",
        created_at: now,
        status: "delivered",
        parts: [
          {
            kind: "status_update",
            trackingId,
            from: "closed",
            to: "reopened_escalated",
            note: params.isEn ? escNoteEn : escNoteHi,
            note_i18n: { en: escNoteEn, hi: escNoteHi },
            escalated: true,
            escalation: reopenedTicket.escalation,
            audioUrl: buildMockAudioDataUrl("status"),
          },
        ],
      };
    }

    if (params.scenario === "review_pending") {
      const followUpTrackingId = trackingId;
      const followUpDept = isEnterprise
        ? {
            id: "ops-triage",
            label: "Regional Operations Desk",
            label_i18n: { en: "Regional Operations Desk", hi: "क्षेत्रीय ऑप्स डेस्क" },
          }
        : {
            id: "dept-revenue",
            label: "Revenue & Civic Relief",
            label_i18n: { en: "Revenue & Civic Relief", hi: "राजस्व एवं नागरिक सहायता विभाग" },
          };
      const followUpEta = isEnterprise
        ? { value: 4, unit: "hours" as const }
        : { value: 3, unit: "days" as const };

      store.tickets.set(followUpTrackingId, {
        ownerUserId: params.userId,
        detail: {
          trackingId: followUpTrackingId,
          status: "routed",
          createdAt: now,
          primaryDepartment: followUpDept,
          secondaryDepartments: [],
          eta: followUpEta,
          cartridgeId: params.cartridge,
          conversationId: params.conversationId,
          timeline: [
            { at: now, status: "under_officer_review" },
            { at: now, status: "routed" },
          ],
        },
      });

      const followNoteEn = `Verified and routed to ${followUpDept.label_i18n.en}.`;
      const followNoteHi = `सत्यापन पूर्ण हुआ और ${followUpDept.label_i18n.hi} को भेजा गया।`;

      setTimeout(() => {
        const followUpMsg: ChatMessage = {
          id: `msg_${crypto.randomUUID().slice(0, 10)}`,
          conversation_id: params.conversationId,
          role: "agent",
          created_at: new Date().toISOString(),
          status: "delivered",
          parts: [
            {
              kind: "status_update",
              trackingId: followUpTrackingId,
              from: "under_officer_review",
              to: "routed",
              note: params.isEn ? followNoteEn : followNoteHi,
              note_i18n: { en: followNoteEn, hi: followNoteHi },
              audioUrl: buildMockAudioDataUrl("status"),
            },
          ],
        };
        const list = store.messages.get(params.conversationId) ?? [];
        list.push(followUpMsg);
        store.messages.set(params.conversationId, list);
        this.emitSse(params.conversationId, {
          type: "status_update",
          id: `evt_${crypto.randomUUID().slice(0, 8)}`,
          message: followUpMsg,
        });
      }, 1500);

      const reviewEn =
        "An officer is double-checking routing so your request goes to the right department.";
      const reviewHi =
        "सही विभाग सुनिश्चित करने के लिए एक अधिकारी आपके मामले की जांच कर रहा है।";

      return {
        id: `msg_${crypto.randomUUID().slice(0, 10)}`,
        conversation_id: params.conversationId,
        role: "agent",
        created_at: now,
        status: "delivered",
        parts: [
          {
            kind: "review_pending",
            note: params.isEn ? reviewEn : reviewHi,
            note_i18n: { en: reviewEn, hi: reviewHi },
            audioUrl: buildMockAudioDataUrl("status"),
          },
        ],
      };
    }

    const isFolded = params.scenario === "duplicate_fold";
    const eta = isEnterprise ? { value: 4, unit: "hours" as const } : { value: 3, unit: "days" as const };
    const primaryDepartment = isEnterprise
      ? {
          id: "ops-fulfillment",
          label: params.isEn ? "Fulfillment & Logistics Ops" : "पूर्ति एवं लॉजिस्टिक्स विभाग",
          label_i18n: {
            en: "Fulfillment & Logistics Ops",
            hi: "पूर्ति एवं लॉजिस्टिक्स विभाग",
          },
        }
      : {
          id: "dept-civic",
          label: params.isEn ? "Civic Water & Sanitation" : "नागरिक जल एवं स्वच्छता विभाग",
          label_i18n: {
            en: "Civic Water & Sanitation",
            hi: "नागरिक जल एवं स्वच्छता विभाग",
          },
        };
    const secondaryDepartments = isFolded || !isEnterprise
      ? [
          {
            id: "dept-joint",
            label: isEnterprise
              ? params.isEn
                ? "Regional Dispatch Team"
                : "क्षेत्रीय डिस्पैच टीम"
              : params.isEn
                ? "Municipal Engineering Wing"
                : "नगर अभियंत्रण शाखा",
            label_i18n: isEnterprise
              ? { en: "Regional Dispatch Team", hi: "क्षेत्रीय डिस्पैच टीम" }
              : { en: "Municipal Engineering Wing", hi: "नगर अभियंत्रण शाखा" },
          },
        ]
      : [];

    const detail: TicketDetail = {
      trackingId,
      masterIncidentId: isFolded ? "INC-2026-4410" : undefined,
      status: "routed",
      createdAt: now,
      primaryDepartment,
      secondaryDepartments,
      eta,
      corroboratingCitizens: isFolded ? 5 : undefined,
      cartridgeId: params.cartridge,
      conversationId: params.conversationId,
      escalation: {
        currentIndex: 0,
        steps: [
          {
            id: "s1",
            label: primaryDepartment.label,
            label_i18n: primaryDepartment.label_i18n,
            due: eta,
            state: "current",
          },
          {
            id: "s2",
            label: isEnterprise ? "Regional Supervisor" : "Supervising Officer",
            label_i18n: isEnterprise
              ? { en: "Regional Supervisor", hi: "क्षेत्रीय पर्यवेक्षक" }
              : { en: "Supervising Officer", hi: "पर्यवेक्षक अधिकारी" },
            due: isEnterprise ? { value: 12, unit: "hours" } : { value: 7, unit: "days" },
            state: "upcoming",
          },
        ],
      },
      timeline: [
        { at: now, status: "submitted" },
        { at: now, status: "routed" },
      ],
    };
    store.tickets.set(trackingId, { ownerUserId: params.userId, detail });

    const receiptTextEn = "Your request has been logged and routed to the concerned team.";
    const receiptTextHi = "आपकी शिकायत दर्ज कर ली गई है और संबंधित विभाग को भेज दी गई है।";

    return {
      id: `msg_${crypto.randomUUID().slice(0, 10)}`,
      conversation_id: params.conversationId,
      role: "agent",
      created_at: now,
      status: "delivered",
      parts: [
        {
          kind: "text",
          text: params.isEn ? receiptTextEn : receiptTextHi,
          text_i18n: { en: receiptTextEn, hi: receiptTextHi },
          lang: params.isEn ? "en" : "hi",
        },
        {
          kind: "ticket_receipt",
          trackingId,
          masterIncidentId: detail.masterIncidentId,
          primaryDepartment,
          secondaryDepartments,
          eta,
          status: "routed",
          corroboratingCitizens: detail.corroboratingCitizens,
          folded: isFolded,
          audioUrl: buildMockAudioDataUrl("receipt"),
        },
      ],
    };
  }

  async subscribeEvents(
    accessToken: string,
    conversationId: string,
    ctx: BackendRequestContext,
  ): Promise<ReadableStream<Uint8Array>> {
    this.authenticateAccessToken(accessToken);
    const store = getMockStore();
    const encoder = new TextEncoder();

    return new ReadableStream<Uint8Array>({
      start(controller) {
        let closed = false;
        let subs = store.sseSubscribers.get(conversationId);
        if (!subs) {
          subs = new Set();
          store.sseSubscribers.set(conversationId, subs);
        }

        const send = (event: SseEvent) => {
          if (closed) return;
          if (event.type === "trace" && !ctx.includeTraces) return;
          const chunk = `id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
          controller.enqueue(encoder.encode(chunk));
        };

        subs.add(send);
        // Send an initial keepalive comment
        controller.enqueue(encoder.encode(": connected\n\n"));

        const heartbeat = setInterval(() => {
          if (!closed) {
            controller.enqueue(encoder.encode(": keepalive\n\n"));
          }
        }, 15000);

        const cleanup = () => {
          if (closed) return;
          closed = true;
          clearInterval(heartbeat);
          subs?.delete(send);
        };

        ctx.signal?.addEventListener("abort", () => {
          cleanup();
          try {
            controller.close();
          } catch {
            // Stream already closed
          }
        });
      },
    });
  }

  async listTickets(
    accessToken: string,
    params: { status?: string; cursor?: string },
  ): Promise<TicketsListResponse> {
    const store = getMockStore();
    const user = this.authenticateAccessToken(accessToken);
    const items = Array.from(store.tickets.values())
      .filter((t) => t.ownerUserId === user.id)
      .filter((t) => (!params.status || params.status === "all" ? true : t.detail.status === params.status))
      .map((t) => t.detail)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return { items };
  }

  async getTicket(accessToken: string, trackingId: string): Promise<TicketDetail> {
    const store = getMockStore();
    const user = this.authenticateAccessToken(accessToken);
    const entry = store.tickets.get(trackingId);
    if (!entry || entry.ownerUserId !== user.id) {
      throw new AppError({
        status: 404,
        code: "NOT_FOUND",
        messageKey: "errors.notFound",
      });
    }
    return entry.detail;
  }

  async closeTicket(accessToken: string, trackingId: string): Promise<TicketDetail> {
    const ticket = await this.getTicket(accessToken, trackingId);
    const caseId = ticket.masterIncidentId ?? ticket.trackingId;
    if (caseId.startsWith("P0-")) {
      throw new AppError({ status: 409, code: "CONFLICT", messageKey: "complaints.closeEmergencyUnavailable" });
    }
    if (ticket.status === "closed") return ticket;
    assertMockReportsClosed(caseId);
    syncOfficialCaseToPortalStore({
      case_id: caseId,
      status: "CLOSED",
      updated_at: new Date().toISOString(),
      metadata: { citizen_verification: { status: "SATISFIED" } },
    });
    clearClosedCaseRequests(caseId);
    return this.getTicket(accessToken, trackingId);
  }

  async getInspectorSnapshot(revealPhone: boolean): Promise<InspectorSnapshot> {
    const store = getMockStore();
    return {
      activeCartridgeId: store.activeCartridgeId,
      availableCartridges: [
        { id: "up-jansunwai-1076", label: "UP Jansunwai (1076)" },
        { id: "enterprise-ops-v1", label: "Enterprise Ops" },
      ],
      users: Array.from(store.users.values()).map((u) => ({
        id: u.id,
        phone_masked: maskPhoneE164(u.phone_e164),
        ...(revealPhone ? { phone_e164: u.phone_e164 } : {}),
        ...(u.display_name ? { display_name: u.display_name } : {}),
        preferred_locale: u.preferred_locale,
        default_location: u.default_location,
        profile_extra: u.profile_extra,
        ...(u.consent_version ? { consent_version: u.consent_version } : {}),
        ...(u.consent_at ? { consent_at: u.consent_at } : {}),
        created_at: u.created_at,
        ...(u.last_login_at ? { last_login_at: u.last_login_at } : {}),
      })),
    };
  }

  async setMockCartridge(cartridgeId: string): Promise<PortalConfig> {
    const store = getMockStore();
    if (cartridgeId === "enterprise-ops-v1" || cartridgeId === "up-jansunwai-1076") {
      store.activeCartridgeId = cartridgeId;
    }
    return getSamplePortalConfig(store.activeCartridgeId);
  }

  async listNotifications(accessToken: string) {
    const store = getMockStore();
    const user = this.authenticateAccessToken(accessToken);
    const items = [...(store.notifications.get(user.id) ?? [])];
    const unread_count = items.filter((n) => !n.read).length;
    return { items, unread_count };
  }

  async markNotificationsRead(
    accessToken: string,
    params: { notificationId?: string; conversationId?: string; all?: boolean },
  ) {
    const store = getMockStore();
    const user = this.authenticateAccessToken(accessToken);
    const items = store.notifications.get(user.id) ?? [];
    for (const item of items) {
      if (
        params.all ||
        (params.notificationId && item.id === params.notificationId) ||
        (params.conversationId && item.conversation_id === params.conversationId)
      ) {
        item.read = true;
      }
    }
    store.notifications.set(user.id, items);
    return {
      items: [...items],
      unread_count: items.filter((n) => !n.read).length,
    };
  }
}
