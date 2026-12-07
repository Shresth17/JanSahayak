import crypto from "node:crypto";
import { z } from "zod";
import type {
  AuthTokenPair,
  BackendClient,
  BackendLoginResult,
  BackendRequestContext,
  MultipartPayload,
} from "@/core/api/backendClient";
import { AppError } from "@/core/api/errors";
import {
  SendMessageMetaSchema,
  type ChatMessage,
  type ConversationSummary,
  type ConversationsListResponse,
  type Dept,
  type Escalation,
  type Eta,
  type GeoOption,
  type InspectorSnapshot,
  type LoginRequest,
  type MePatch,
  type MeResponse,
  type MessagePart,
  type MessagesListResponse,
  type PipelineStep,
  type PortalConfig,
  type SendMessageMeta,
  type SendMessageResponse,
  type TicketDetail,
  type TicketSummary,
  type TicketsListResponse,
  type TraceStage,
} from "@/core/api/schemas";
import { buildMockAudioDataUrl } from "./mock/audioSynth";
import { emitStoreSseEvent, getMockStore } from "./mock/db";
import { InMemoryBackendClient } from "./mock/InMemoryBackendClient";

const UPLOAD_TIMEOUT_MS = 45_000;
const LOOKUP_TIMEOUT_MS = 6_000;

const PIPELINE_SEQUENCE: Array<{ id: TraceStage["stage"]; labelKey: string }> = [
  { id: "privacy", labelKey: "chat.pipeline.privacy" },
  { id: "fusion", labelKey: "chat.pipeline.fusion" },
  { id: "slot_check", labelKey: "chat.pipeline.slot_check" },
  { id: "triage", labelKey: "chat.pipeline.triage" },
  { id: "radar", labelKey: "chat.pipeline.radar" },
  { id: "dispatch", labelKey: "chat.pipeline.dispatch" },
];

const AUDIT_NODE_TO_STAGE: Record<string, TraceStage["stage"]> = {
  privacy_router: "privacy",
  text_normalizer: "privacy",
  cross_modal_fusion: "fusion",
  active_clarification: "slot_check",
  semantic_triage: "triage",
  geo_semantic_radar: "radar",
  create_case: "radar",
  rules_engine: "dispatch",
  dispatch_analytics: "dispatch",
};

const DEPT_HI_KEYWORDS: Array<[RegExp, string]> = [
  [/electric|uppcl|power|energy/i, "विद्युत विभाग"],
  [/water|jal\s*nigam|jal\s*sansthan|sanitation|sewer|drain/i, "जल आपूर्ति एवं स्वच्छता विभाग"],
  [/pwd|public\s*works|road|highway/i, "लोक निर्माण विभाग (PWD)"],
  [/municipal|nagar\s*nigam|civic/i, "नगर निगम"],
  [/police|law\s*&?\s*order|traffic/i, "पुलिस विभाग"],
  [/health|medical|hospital/i, "चिकित्सा एवं स्वास्थ्य विभाग"],
  [/revenue|tehsil|land/i, "राजस्व विभाग"],
  [/rural|panchayat|gram/i, "ग्रामीण विकास एवं पंचायती राज"],
  [/icds|anganwadi|child/i, "बाल विकास एवं पुष्टाहार (ICDS)"],
  [/education|school/i, "शिक्षा विभाग"],
  [/transport/i, "परिवहन विभाग"],
  [/agriculture|kisan/i, "कृषि विभाग"],
];

const AgentAuditEntrySchema = z
  .object({
    node: z.string(),
    turn: z.number().nullish(),
    status: z.string().nullish(),
    duration_ms: z.number().nonnegative().nullish(),
  })
  .passthrough();

const AgentPendingInterruptSchema = z
  .object({
    interrupt_type: z.string().nullish(),
    thread_id: z.string().nullish(),
    prompt: z.string(),
    missing_slots: z.array(z.string()).nullish().default([]),
    unresolved_conflicts: z.array(z.unknown()).nullish().default([]),
  })
  .passthrough();

const AgentTriageOutputSchema = z
  .object({
    service: z.string().nullish(),
    department: z.string().nullish(),
    urgency: z.union([z.string(), z.number()]).nullish(),
    sla_hours: z.number().nonnegative().nullish(),
    confidence: z.number().nullish(),
    jurisdiction_clear: z.boolean().nullish(),
    ward_or_gp: z.string().nullish(),
    issue_summary: z.string().nullish(),
    rationale: z.string().nullish(),
  })
  .passthrough();

const AgentRoutingDecisionSchema = z
  .object({
    queue_name: z.string().nullish(),
    department: z.string().nullish(),
    service: z.string().nullish(),
    urgency: z.union([z.string(), z.number()]).nullish(),
    sla_hours: z.number().nonnegative().nullish(),
    is_p0_emergency: z.boolean().nullish(),
    escalation_level: z.number().nullish(),
    policy_tags: z.array(z.string()).nullish().default([]),
    master_case_id: z.string().nullish(),
  })
  .passthrough();

const AgentDispatchResultSchema = z
  .object({
    dispatch_id: z.string().nullish(),
    ticket_id: z.string().nullish(),
    master_case_id: z.string().nullish(),
    queue_name: z.string().nullish(),
    is_p0_emergency: z.boolean().nullish(),
    escalation_level: z.number().nullish(),
    citizen_message: z.string().nullish(),
    emergency_112_warning: z.union([z.boolean(), z.string()]).nullish(),
    unique_reporter_count: z.number().int().nonnegative().nullish(),
    priority_score: z.number().nullish(),
    dashboard_updated: z.boolean().nullish(),
    metadata: z.record(z.string(), z.unknown()).nullish(),
  })
  .passthrough();

const AgentThreadResponseSchema = z
  .object({
    thread_id: z.string(),
    status: z.string(),
    pending_interrupt: AgentPendingInterruptSchema.nullish(),
    master_case_id: z.string().nullish(),
    case_action: z.string().nullish(),
    is_p0_emergency: z.boolean().nullish().default(false),
    escalation_level: z.number().nullish().default(0),
    unique_reporter_count: z.number().int().nonnegative().nullish().default(1),
    priority_score: z.number().nullish(),
    triage_output: AgentTriageOutputSchema.nullish(),
    routing_decision: AgentRoutingDecisionSchema.nullish(),
    dispatch_result: AgentDispatchResultSchema.nullish(),
    audit_log: z.array(AgentAuditEntrySchema).nullish().default([]),
  })
  .passthrough();

type AgentThreadResponse = z.infer<typeof AgentThreadResponseSchema>;

const AgentOfficialCaseSchema = z
  .object({
    case_id: z.string(),
    department: z.string().nullish(),
    service: z.string().nullish(),
    issue_summary: z.string().nullish(),
    urgency: z.union([z.string(), z.number()]).nullish(),
    sla_hours: z.number().nonnegative().nullish(),
    status: z.string(),
    escalation_level: z.number().nullish(),
    ward_or_gp: z.string().nullish(),
    lat: z.number().nullish(),
    lon: z.number().nullish(),
    unique_reporter_count: z.number().int().nonnegative().nullish(),
    base_priority: z.number().nullish(),
    priority_score: z.number().nullish(),
    assigned_queue: z.string().nullish(),
    metadata: z.record(z.string(), z.unknown()).nullish(),
    created_at: z.string().nullish(),
    updated_at: z.string().nullish(),
    closed_at: z.string().nullish(),
  })
  .passthrough();

type AgentOfficialCase = z.infer<typeof AgentOfficialCaseSchema>;

interface BufferedFile {
  bytes: Uint8Array<ArrayBuffer>;
  name: string;
  mimeType: string;
  dataUrl: string;
}

interface ParsedUploadPayload {
  text: string;
  meta: SendMessageMeta;
  images: BufferedFile[];
  audio: BufferedFile | null;
}

function hasDevanagari(text: string): boolean {
  return /[\u0900-\u097F]/.test(text);
}

function stripDevanagari(text: string): string {
  return text.replace(/[\u0900-\u097F।]+/g, "").replace(/\s{2,}/g, " ").trim();
}

function toHindiDeptLabel(englishDept: string): string {
  if (hasDevanagari(englishDept)) return englishDept;
  for (const [pattern, hiLabel] of DEPT_HI_KEYWORDS) {
    if (pattern.test(englishDept)) {
      return hiLabel;
    }
  }
  return englishDept;
}

function formatDisplayLabel(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed.includes("_") || /\s/.test(trimmed)) return trimmed;
  return trimmed
    .split("_")
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(" ");
}

function toDept(label: string): Dept {
  const clean = formatDisplayLabel(label) || "General Grievance Desk";
  const id =
    clean
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "general";
  return {
    id,
    label: clean,
    label_i18n: {
      en: clean,
      hi: toHindiDeptLabel(clean),
    },
  };
}

function resolveWardOrGp(defaultLocation: Record<string, string>): string | undefined {
  const geo = getMockStore().geoData;
  const parts: string[] = [];

  const districtId = defaultLocation.district;
  const blockId = defaultLocation.block;

  if (blockId) {
    const blocks = districtId ? geo.blockByDistrict[districtId] : undefined;
    const matchedBlock = blocks?.find((b) => b.id === blockId);
    parts.push(matchedBlock?.label ?? blockId);
  }
  if (districtId) {
    const matchedDistrict = geo.district.find((d) => d.id === districtId);
    parts.push(matchedDistrict?.label ?? districtId);
  }
  if (defaultLocation.region) {
    const matchedRegion = geo.region.find((r) => r.id === defaultLocation.region);
    parts.push(matchedRegion?.label ?? defaultLocation.region);
  }

  for (const [key, val] of Object.entries(defaultLocation)) {
    if (key === "district" || key === "block" || key === "region") continue;
    const trimmed = val.trim();
    if (trimmed) parts.push(trimmed);
  }

  const joined = parts.filter(Boolean).join(", ").trim();
  return joined.length > 0 ? joined : undefined;
}

function buildPipelineSteps(
  activeIndex: number | "all_done",
  skippedAfterIndex?: number,
): PipelineStep[] {
  return PIPELINE_SEQUENCE.map((step, index) => {
    let state: PipelineStep["state"];
    if (activeIndex === "all_done") {
      state = "done";
    } else if (skippedAfterIndex !== undefined && index > skippedAfterIndex) {
      state = "skipped";
    } else if (index < activeIndex) {
      state = "done";
    } else if (index === activeIndex) {
      state = "active";
    } else {
      state = "pending";
    }
    return {
      id: step.id,
      labelKey: step.labelKey,
      state,
    };
  });
}

function buildEscalationLadder(escalationLevel: number, slaHours: number): Escalation {
  const currentIndex = Math.max(0, Math.min(2, escalationLevel > 0 ? escalationLevel - 1 : 0));
  const due: Eta = { value: slaHours, unit: "hours" };
  return {
    currentIndex,
    steps: [
      {
        id: "l1-desk",
        label: "Primary Field Desk",
        label_i18n: {
          en: "Primary Field Desk",
          hi: "प्राथमिक क्षेत्रीय डेस्क (L1)",
        },
        due,
        state: currentIndex > 0 ? "done" : "current",
      },
      {
        id: "l2-supervisor",
        label: "Supervisory Officer",
        label_i18n: {
          en: "Supervisory Officer",
          hi: "पर्यवेक्षी अधिकारी (L2)",
        },
        due: { value: Math.max(24, slaHours * 2), unit: "hours" },
        state: currentIndex === 1 ? "current" : currentIndex > 1 ? "done" : "upcoming",
      },
      {
        id: "l3-senior",
        label: "Senior Nodal Review",
        label_i18n: {
          en: "Senior Nodal Review",
          hi: "वरिष्ठ नोडल अधिकारी (L3)",
        },
        state: currentIndex >= 2 ? "current" : "upcoming",
      },
    ],
  };
}

function normalizeTicketStatus(params: {
  rawStatus: string;
  escalationLevel: number;
  isP0: boolean;
  reopened: boolean;
}): string {
  const upper = params.rawStatus.toUpperCase();
  if (upper.includes("HITL") || upper.includes("REVIEW")) {
    return "under_review";
  }
  if (upper === "CLOSED" || upper === "RESOLVED") {
    return "closed";
  }
  if (params.reopened || params.escalationLevel >= 2 || params.isP0) {
    return "reopened_escalated";
  }
  return "routed";
}

function buildBilingualClarifier(
  rawPrompt: string,
  slot: string,
): {
  question: string;
  question_i18n: { en: string; hi: string };
  quickReplies?: string[];
  quickReplies_i18n?: { en: string[]; hi: string[] };
} {
  const promptHasHi = hasDevanagari(rawPrompt);
  const cleanAsciiPrompt = stripDevanagari(rawPrompt);
  const isLocationSlot = /loc|ward|gp|block|area|address|jurisdiction/i.test(slot);

  const enQuestion = promptHasHi
    ? cleanAsciiPrompt.length >= 16
      ? cleanAsciiPrompt
      : isLocationSlot
        ? "Please tell us the exact area, ward, village, or landmark so we can route your complaint."
        : `Please share one more detail (${slot.replace(/_/g, " ")}) so we can assign your complaint.`
    : rawPrompt;

  const hiQuestion = promptHasHi
    ? rawPrompt
    : isLocationSlot
      ? "कृपया इस समस्या का सटीक स्थान (वार्ड, मोहल्ला, ब्लॉक या नज़दीकी पहचान) बताएं ताकि शिकायत सही विभाग को भेजी जा सके।"
      : "कृपया अपनी शिकायत से जुड़ी यह एक जानकारी और साझा करें ताकि सही अधिकारी को भेजा जा सके।";

  const quickRepliesEn = isLocationSlot
    ? ["Chinhat, Lucknow", "Sarojini Nagar, Lucknow", "Kashi Vidyapeeth, Varanasi"]
    : undefined;
  const quickRepliesHi = isLocationSlot
    ? ["चिनहट, लखनऊ", "सरोजिनी नगर, लखनऊ", "काशी विद्यापीठ, वाराणसी"]
    : undefined;

  return {
    question: enQuestion,
    question_i18n: { en: enQuestion, hi: hiQuestion },
    ...(quickRepliesEn && quickRepliesHi
      ? {
          quickReplies: quickRepliesEn,
          quickReplies_i18n: { en: quickRepliesEn, hi: quickRepliesHi },
        }
      : {}),
  };
}

function buildBilingualTicketSummary(params: {
  trackingId: string;
  dept: Dept;
  slaHours: number;
  rawCitizenMsg?: string;
  emergencyWarning?: boolean | string | null;
  isP0: boolean;
  folded: boolean;
  reopened: boolean;
}): { text: string; text_i18n: { en: string; hi: string } } {
  const deptEn = params.dept.label_i18n?.en ?? params.dept.label;
  const deptHi = params.dept.label_i18n?.hi ?? deptEn;

  const msg = params.rawCitizenMsg?.trim() ?? "";
  const msgHasHi = hasDevanagari(msg);
  const asciiMsg = stripDevanagari(msg);

  let enBase: string;
  if (msg && !msgHasHi) {
    enBase = msg;
  } else if (asciiMsg.length >= 20) {
    enBase = asciiMsg;
  } else if (params.folded) {
    enBase = `Similar ongoing complaint found nearby. Your report has been linked to tracking ID ${params.trackingId} under ${deptEn} (estimated resolution: ${params.slaHours} hours).`;
  } else if (params.reopened) {
    enBase = `This issue recurred after a previous closure, so case ${params.trackingId} has been re-opened and escalated to ${deptEn}.`;
  } else {
    enBase = `Your complaint has been registered (ID ${params.trackingId}) and routed to ${deptEn}. Estimated resolution: ${params.slaHours} hours.`;
  }

  let hiBase: string;
  if (msg && msgHasHi) {
    hiBase = msg;
  } else if (params.folded) {
    hiBase = `इसी स्थान के पास पहले से दर्ज शिकायत से आपकी रिपोर्ट जोड़ दी गई है। ट्रैकिंग आईडी ${params.trackingId}, विभाग: ${deptHi} (अनुमानित समय: ${params.slaHours} घंटे)।`;
  } else if (params.reopened) {
    hiBase = `समस्या दोबारा उत्पन्न होने के कारण मामला ${params.trackingId} पुनः खोलकर ${deptHi} के वरिष्ठ स्तर पर भेज दिया गया है।`;
  } else {
    hiBase = `आपकी शिकायत दर्ज कर ली गई है (आईडी ${params.trackingId}) और ${deptHi} को भेज दी गई है। अनुमानित समाधान समय: ${params.slaHours} घंटे।`;
  }

  const warn = typeof params.emergencyWarning === "string" ? params.emergencyWarning.trim() : "";
  const hasWarningFlag = params.emergencyWarning === true || warn.length > 0;
  if (params.isP0 || hasWarningFlag) {
    const enWarn =
      warn && !hasDevanagari(warn)
        ? warn
        : "Urgent safety risk detected: if someone is in immediate danger, please call 112 right away.";
    const hiWarn =
      warn && hasDevanagari(warn)
        ? warn
        : "आपातकालीन सुरक्षा जोखिम: यदि तत्काल खतरा है, तो कृपया तुरंत 112 पर कॉल करें।";
    enBase = `${enBase} ${enWarn}`;
    hiBase = `${hiBase} ${hiWarn}`;
  }

  return {
    text: enBase,
    text_i18n: { en: enBase, hi: hiBase },
  };
}

async function fileToBuffered(file: File, fallbackName: string, fallbackMime: string): Promise<BufferedFile> {
  const ab = await file.arrayBuffer();
  const bytes = new Uint8Array(ab);
  const mimeType = file.type || fallbackMime;
  const b64 = Buffer.from(bytes).toString("base64");
  return {
    bytes,
    name: file.name || fallbackName,
    mimeType,
    dataUrl: `data:${mimeType};base64,${b64}`,
  };
}

async function extractUploadPayload(body: MultipartPayload): Promise<ParsedUploadPayload> {
  let fd: FormData;
  if (body instanceof FormData) {
    fd = body;
  } else {
    fd = await new Request("http://localhost", {
      method: "POST",
      headers: { "content-type": body.contentType },
      body: body.stream,
    }).formData();
  }

  const rawMeta = fd.get("meta");
  if (typeof rawMeta !== "string") {
    throw new AppError({
      status: 400,
      code: "VALIDATION_ERROR",
      messageKey: "errors.validation",
      message: "Missing meta field",
    });
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawMeta);
  } catch {
    throw new AppError({
      status: 400,
      code: "VALIDATION_ERROR",
      messageKey: "errors.validation",
      message: "Malformed JSON metadata",
    });
  }

  const meta = SendMessageMetaSchema.parse(parsedJson);
  const textRaw = fd.get("text");
  const text = typeof textRaw === "string" ? textRaw.trim() : "";

  const rawImages = fd.getAll("images");
  const images: BufferedFile[] = [];
  for (let i = 0; i < rawImages.length; i++) {
    const item = rawImages[i];
    if (item instanceof File) {
      images.push(await fileToBuffered(item, `photo_${i + 1}.jpg`, "image/jpeg"));
    }
  }

  const rawAudio = fd.get("audio");
  const audio =
    rawAudio instanceof File ? await fileToBuffered(rawAudio, "voice.webm", "audio/webm") : null;

  return { text, meta, images, audio };
}

function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  outerSignal?: AbortSignal,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("Upstream request timed out")), timeoutMs);

  const onOuterAbort = () => controller.abort(outerSignal?.reason);
  if (outerSignal) {
    if (outerSignal.aborted) {
      clearTimeout(timer);
      controller.abort(outerSignal.reason);
    } else {
      outerSignal.addEventListener("abort", onOuterAbort, { once: true });
    }
  }

  return fetch(url, { ...init, signal: controller.signal }).finally(() => {
    clearTimeout(timer);
    outerSignal?.removeEventListener("abort", onOuterAbort);
  });
}

function getPendingRunMap(): Map<string, Promise<void>> {
  const g = globalThis as typeof globalThis & {
    __janSahayakAgentRuns?: Map<string, Promise<void>>;
  };
  if (!g.__janSahayakAgentRuns) {
    g.__janSahayakAgentRuns = new Map();
  }
  return g.__janSahayakAgentRuns;
}

export class AgentBackendClient implements BackendClient {
  private readonly baseUrl: string;
  private readonly mockImpl = new InMemoryBackendClient();
  private readonly mock: BackendClient = this.mockImpl;

  constructor(baseUrl: string) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
  }

  login(input: LoginRequest, ctx: BackendRequestContext): Promise<BackendLoginResult> {
    return this.mock.login(input, ctx);
  }

  refresh(refreshToken: string, ctx: BackendRequestContext): Promise<AuthTokenPair> {
    return this.mock.refresh(refreshToken, ctx);
  }

  logout(
    refreshToken: string | undefined,
    ctx: BackendRequestContext,
    opts?: { all?: boolean; accessToken?: string },
  ): Promise<void> {
    return this.mock.logout(refreshToken, ctx, opts);
  }

  getPortalConfig(ctx: BackendRequestContext): Promise<PortalConfig> {
    return this.mock.getPortalConfig(ctx);
  }

  getGeoOptions(
    levelId: string,
    parentId: string | undefined,
    ctx: BackendRequestContext,
  ): Promise<GeoOption[]> {
    return this.mock.getGeoOptions(levelId, parentId, ctx);
  }

  getMe(accessToken: string, ctx: BackendRequestContext): Promise<MeResponse> {
    return this.mock.getMe(accessToken, ctx);
  }

  updateMe(accessToken: string, patch: MePatch, ctx: BackendRequestContext): Promise<MeResponse> {
    return this.mock.updateMe(accessToken, patch, ctx);
  }

  exportMe(accessToken: string, ctx: BackendRequestContext): Promise<Record<string, unknown>> {
    return this.mock.exportMe(accessToken, ctx);
  }

  deleteMe(accessToken: string, ctx: BackendRequestContext): Promise<void> {
    return this.mock.deleteMe(accessToken, ctx);
  }

  listConversations(
    accessToken: string,
    cursor: string | undefined,
    ctx: BackendRequestContext,
  ): Promise<ConversationsListResponse> {
    return this.mock.listConversations(accessToken, cursor, ctx);
  }

  createConversation(
    accessToken: string,
    title: string | undefined,
    ctx: BackendRequestContext,
  ): Promise<{ conversation: ConversationSummary }> {
    return this.mock.createConversation(accessToken, title, ctx);
  }

  subscribeEvents(
    accessToken: string,
    conversationId: string,
    ctx: BackendRequestContext,
  ): Promise<ReadableStream<Uint8Array>> {
    return this.mock.subscribeEvents(accessToken, conversationId, ctx);
  }

  getInspectorSnapshot(
    revealPhone: boolean,
    _ctx: BackendRequestContext,
  ): Promise<InspectorSnapshot> {
    return this.mockImpl.getInspectorSnapshot(revealPhone);
  }

  setMockCartridge(cartridgeId: string, _ctx: BackendRequestContext): Promise<PortalConfig> {
    return this.mockImpl.setMockCartridge(cartridgeId);
  }

  async listMessages(
    accessToken: string,
    conversationId: string,
    cursor: string | undefined,
    ctx: BackendRequestContext,
  ): Promise<MessagesListResponse> {
    return this.mock.listMessages(accessToken, conversationId, cursor, ctx);
  }

  async sendMessage(
    accessToken: string,
    conversationId: string,
    body: MultipartPayload,
    ctx: BackendRequestContext,
  ): Promise<SendMessageResponse> {
    const me = await this.mock.getMe(accessToken, ctx);
    const store = getMockStore();
    const convRecord = store.conversations.get(conversationId);
    if (!convRecord || convRecord.ownerUserId !== me.user_id) {
      throw new AppError({
        status: 404,
        code: "NOT_FOUND",
        messageKey: "errors.notFound",
        message: "Conversation not found",
      });
    }

    const parsed = await extractUploadPayload(body);

    const idemKey = ctx.idempotencyKey
      ? `${me.user_id}:${conversationId}:${ctx.idempotencyKey}`
      : undefined;
    if (idemKey) {
      const existing = store.idempotency.get(idemKey);
      if (existing) return existing;
    }

    if (!parsed.text && parsed.images.length === 0 && !parsed.audio) {
      throw new AppError({
        status: 400,
        code: "VALIDATION_ERROR",
        messageKey: "errors.validation",
        message: "Message must contain text, photo, or audio",
      });
    }

    const threadMessages = store.messages.get(conversationId) ?? [];
    let clarifierMissingSlots: string[] = [];

    if (parsed.meta.interrupt_id) {
      let matchedPart: Extract<MessagePart, { kind: "clarifier" }> | undefined;
      for (const msg of threadMessages) {
        for (const part of msg.parts) {
          if (part.kind === "clarifier" && part.interruptId === parsed.meta.interrupt_id) {
            matchedPart = part as Extract<MessagePart, { kind: "clarifier" }>;
          }
        }
      }

      if (matchedPart?.answered) {
        throw new AppError({
          status: 409,
          code: "INTERRUPT_ALREADY_RESOLVED",
          messageKey: "chat.clarifierAlreadyResolved",
          message: "This question has already been answered",
        });
      }

      if (matchedPart) {
        matchedPart.answered = true;
        clarifierMissingSlots = matchedPart.slot ? [matchedPart.slot] : [];
      }
      convRecord.summary.pending_interrupt_id = undefined;
    }

    const nowIso = new Date().toISOString();
    const userParts: MessagePart[] = [];
    if (parsed.text) {
      userParts.push({ kind: "text", text: parsed.text });
    }
    for (const img of parsed.images) {
      userParts.push({ kind: "image", url: img.dataUrl });
    }
    if (parsed.audio) {
      userParts.push({ kind: "audio", url: parsed.audio.dataUrl, durationMs: 0 });
    }

    const userMessage: ChatMessage = {
      id: `msg_${crypto.randomUUID().slice(0, 10)}`,
      conversation_id: conversationId,
      role: "citizen",
      client_msg_id: parsed.meta.client_msg_id,
      created_at: nowIso,
      status: "delivered",
      parts: userParts,
    };

    threadMessages.push(userMessage);
    store.messages.set(conversationId, threadMessages);

    convRecord.summary.updated_at = nowIso;
    if (parsed.text && !parsed.meta.interrupt_id) {
      convRecord.summary.title = parsed.text.slice(0, 42);
    }
    convRecord.summary.last_message_preview = parsed.text || "Attachment sent";

    const runId = `run_${crypto.randomUUID().slice(0, 10)}`;
    const response: SendMessageResponse = {
      user_message: userMessage,
      run_id: runId,
    };
    if (idemKey) {
      store.idempotency.set(idemKey, response);
    }

    const progressMsgId = `msg_${crypto.randomUUID().slice(0, 10)}`;
    const isClarify = Boolean(parsed.meta.interrupt_id);
    const initialSteps = buildPipelineSteps(isClarify ? 3 : 1);
    const progressMessage: ChatMessage = {
      id: progressMsgId,
      conversation_id: conversationId,
      role: "agent",
      created_at: nowIso,
      status: "processing",
      parts: [{ kind: "pipeline_progress", steps: initialSteps }],
    };
    threadMessages.push(progressMessage);

    emitStoreSseEvent(conversationId, {
      type: "message",
      id: `evt_${crypto.randomUUID().slice(0, 8)}`,
      message: progressMessage,
    });
    emitStoreSseEvent(conversationId, {
      type: "trace",
      id: `evt_${crypto.randomUUID().slice(0, 8)}`,
      run_id: runId,
      trace: {
        stage: "privacy",
        status: "completed",
        duration_ms: 18,
        detail: {
          channel: "user_portal",
          mode: isClarify ? "clarify" : "upload",
        },
      },
    });

    const existingThreadId = store.agentThreadIdByConv.get(conversationId);
    const runPromise = this.executeAgentPipeline({
      userId: me.user_id,
      defaultLocation: me.default_location,
      conversationId,
      progressMessage,
      runId,
      parsed,
      existingThreadId,
      clarifierMissingSlots,
      signal: ctx.signal,
    }).finally(() => {
      const pending = getPendingRunMap();
      if (pending.get(conversationId) === runPromise) {
        pending.delete(conversationId);
      }
    });

    getPendingRunMap().set(conversationId, runPromise);
    return response;
  }

  /**
   * Exposed for deterministic tests so callers can await in-flight background agent runs.
   */
  async flushPendingRuns(conversationId?: string): Promise<void> {
    const pending = getPendingRunMap();
    if (conversationId) {
      await pending.get(conversationId);
      return;
    }
    await Promise.allSettled(Array.from(pending.values()));
  }

  private async executeAgentPipeline(params: {
    userId: string;
    defaultLocation: Record<string, string>;
    conversationId: string;
    progressMessage: ChatMessage;
    runId: string;
    parsed: ParsedUploadPayload;
    existingThreadId: string | undefined;
    clarifierMissingSlots: string[];
    signal?: AbortSignal;
  }): Promise<void> {
    try {
      let agentResponse: AgentThreadResponse;
      const resumeThreadId = params.existingThreadId ?? params.parsed.meta.interrupt_id;

      if (params.parsed.meta.interrupt_id && resumeThreadId) {
        agentResponse = await this.callClarifyEndpoint(
          resumeThreadId,
          params.parsed,
          params.clarifierMissingSlots,
          params.signal,
        );
      } else {
        agentResponse = await this.callUploadEndpoint(
          params.userId,
          params.defaultLocation,
          params.parsed,
          params.signal,
        );
      }

      const store = getMockStore();
      store.agentThreadIdByConv.set(params.conversationId, agentResponse.thread_id);

      this.emitAuditTraces(params.conversationId, params.runId, agentResponse);
      this.handleAgentOutcome(
        params.userId,
        params.conversationId,
        params.progressMessage,
        params.parsed.meta.locale,
        agentResponse,
      );
    } catch (err) {
      const appErr =
        err instanceof AppError
          ? err
          : new AppError({
              status: 502,
              code: "UPSTREAM_ERROR",
              messageKey: "errors.serviceUnavailable",
              message: err instanceof Error ? err.message : "Failed to reach grievance agent",
            });

      const failedSteps = buildPipelineSteps(1, 0);
      params.progressMessage.status = "delivered";
      params.progressMessage.parts = [{ kind: "pipeline_progress", steps: failedSteps }];
      emitStoreSseEvent(params.conversationId, {
        type: "pipeline_step",
        id: `evt_${crypto.randomUUID().slice(0, 8)}`,
        message_id: params.progressMessage.id,
        steps: failedSteps,
      });

      const store = getMockStore();
      const errMsg: ChatMessage = {
        id: `msg_${crypto.randomUUID().slice(0, 10)}`,
        conversation_id: params.conversationId,
        role: "agent",
        created_at: new Date().toISOString(),
        status: "delivered",
        parts: [
          {
            kind: "error",
            code: appErr.code,
            message: appErr.message,
            retryable: true,
          },
        ],
      };
      const thread = store.messages.get(params.conversationId) ?? [];
      thread.push(errMsg);
      store.messages.set(params.conversationId, thread);
      emitStoreSseEvent(params.conversationId, {
        type: "message",
        id: `evt_${crypto.randomUUID().slice(0, 8)}`,
        message: errMsg,
      });
    }
  }

  private async callUploadEndpoint(
    userId: string,
    defaultLocation: Record<string, string>,
    parsed: ParsedUploadPayload,
    signal?: AbortSignal,
  ): Promise<AgentThreadResponse> {
    const fd = new FormData();
    fd.set("citizen_id", userId);
    fd.set("channel", "user_portal");
    if (parsed.text) fd.set("text", parsed.text);

    const geo = parsed.meta.exif_gps ?? parsed.meta.device_geo;
    if (geo) {
      fd.set("lat", String(geo.lat));
      fd.set("lon", String(geo.lng));
    }

    const wardOrGp = resolveWardOrGp(defaultLocation);
    if (wardOrGp) {
      fd.set("ward_or_gp", wardOrGp);
    }
    if (parsed.meta.locale) {
      fd.set("language_hint", parsed.meta.locale);
    }

    if (parsed.audio) {
      const audioBlob = new Blob([parsed.audio.bytes], { type: parsed.audio.mimeType });
      fd.set("audio_file", audioBlob, parsed.audio.name);
    }

    for (const img of parsed.images) {
      const imgBlob = new Blob([img.bytes], { type: img.mimeType });
      fd.append("media_files", imgBlob, img.name);
    }

    const res = await fetchWithTimeout(
      `${this.baseUrl}/api/v1/citizen/grievances/upload`,
      { method: "POST", body: fd },
      UPLOAD_TIMEOUT_MS,
      signal,
    );

    if (!res.ok) {
      throw new AppError({
        status: res.status === 429 ? 429 : 502,
        code: res.status === 429 ? "RATE_LIMITED" : "UPSTREAM_ERROR",
        messageKey: res.status === 429 ? "errors.rateLimited" : "errors.serviceUnavailable",
        message: `Agent upload returned HTTP ${res.status}`,
      });
    }

    const json = (await res.json()) as unknown;
    const validated = AgentThreadResponseSchema.safeParse(json);
    if (!validated.success) {
      throw new AppError({
        status: 502,
        code: "UPSTREAM_SCHEMA_ERROR",
        messageKey: "errors.serviceUnavailable",
        message: "Unexpected response shape from grievance agent",
      });
    }
    return validated.data;
  }

  private async callClarifyEndpoint(
    threadId: string,
    parsed: ParsedUploadPayload,
    missingSlots: string[],
    signal?: AbortSignal,
  ): Promise<AgentThreadResponse> {
    const reply: Record<string, unknown> = {};
    if (parsed.text) {
      reply.text = parsed.text;
      const isLocationClarifier =
        missingSlots.length === 0 ||
        missingSlots.some((s) => /loc|ward|gp|block|area|jurisdiction/i.test(s));
      if (isLocationClarifier && parsed.text.length <= 120) {
        reply.ward_or_gp = parsed.text;
      }
    }

    const geo = parsed.meta.device_geo ?? parsed.meta.exif_gps;
    if (geo) {
      reply.location = {
        lat: geo.lat,
        lon: geo.lng,
        ...(geo.accuracy_m !== undefined ? { accuracy_m: geo.accuracy_m } : {}),
        source: parsed.meta.device_geo ? "device_gps" : "exif",
      };
    }

    if (parsed.audio) {
      reply.audio = {
        audio_b64: Buffer.from(parsed.audio.bytes).toString("base64"),
        mime_type: parsed.audio.mimeType,
      };
    }

    if (parsed.images.length > 0) {
      reply.vision = parsed.images.map((img) => ({
        image_b64: Buffer.from(img.bytes).toString("base64"),
        media_type: "photo",
      }));
    }

    const res = await fetchWithTimeout(
      `${this.baseUrl}/api/v1/citizen/grievances/${encodeURIComponent(threadId)}/clarify`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ reply }),
      },
      UPLOAD_TIMEOUT_MS,
      signal,
    );

    if (!res.ok) {
      throw new AppError({
        status: res.status === 429 ? 429 : 502,
        code: res.status === 429 ? "RATE_LIMITED" : "UPSTREAM_ERROR",
        messageKey: res.status === 429 ? "errors.rateLimited" : "errors.serviceUnavailable",
        message: `Agent clarify returned HTTP ${res.status}`,
      });
    }

    const json = (await res.json()) as unknown;
    const validated = AgentThreadResponseSchema.safeParse(json);
    if (!validated.success) {
      throw new AppError({
        status: 502,
        code: "UPSTREAM_SCHEMA_ERROR",
        messageKey: "errors.serviceUnavailable",
        message: "Unexpected response shape from grievance clarifier",
      });
    }
    return validated.data;
  }

  private emitAuditTraces(
    conversationId: string,
    runId: string,
    res: AgentThreadResponse,
  ): void {
    const seen = new Set<TraceStage["stage"]>();
    const entries = res.audit_log ?? [];

    for (const entry of entries) {
      const stage = AUDIT_NODE_TO_STAGE[entry.node];
      if (!stage || seen.has(stage)) continue;
      seen.add(stage);

      const status: TraceStage["status"] =
        stage === "slot_check" && res.status === "INTERRUPTED_ACTIVE_CLARIFICATION"
          ? "interrupted"
          : "completed";

      const detail: Record<string, unknown> = {
        node: entry.node,
        thread_status: res.status,
      };
      if (stage === "triage" && res.triage_output) {
        detail.department = res.triage_output.department;
        if (res.triage_output.service) detail.service = res.triage_output.service;
        if (res.triage_output.urgency !== undefined) detail.urgency = res.triage_output.urgency;
        if (res.triage_output.sla_hours !== undefined) detail.sla_hours = res.triage_output.sla_hours;
      } else if (stage === "radar") {
        if (res.master_case_id) detail.master_case_id = res.master_case_id;
        if (res.case_action) detail.case_action = res.case_action;
        detail.unique_reporter_count = res.unique_reporter_count ?? 1;
      } else if (stage === "dispatch" && res.dispatch_result) {
        if (res.dispatch_result.queue_name) detail.queue = res.dispatch_result.queue_name;
        if (res.dispatch_result.ticket_id) detail.ticket_id = res.dispatch_result.ticket_id;
      }

      emitStoreSseEvent(conversationId, {
        type: "trace",
        id: `evt_${crypto.randomUUID().slice(0, 8)}`,
        run_id: runId,
        trace: {
          stage,
          status,
          duration_ms: entry.duration_ms ?? 120,
          detail,
        },
      });
    }
  }

  private handleAgentOutcome(
    userId: string,
    conversationId: string,
    progressMessage: ChatMessage,
    locale: string,
    res: AgentThreadResponse,
  ): void {
    const store = getMockStore();
    const convRecord = store.conversations.get(conversationId);
    const thread = store.messages.get(conversationId) ?? [];
    const nowIso = new Date().toISOString();

    if (res.status === "INTERRUPTED_ACTIVE_CLARIFICATION" || res.pending_interrupt) {
      const steps = buildPipelineSteps(2);
      progressMessage.status = "delivered";
      progressMessage.parts = [{ kind: "pipeline_progress", steps }];
      emitStoreSseEvent(conversationId, {
        type: "pipeline_step",
        id: `evt_${crypto.randomUUID().slice(0, 8)}`,
        message_id: progressMessage.id,
        steps,
      });

      const slot = res.pending_interrupt?.missing_slots?.[0] ?? "location";
      const rawPrompt =
        res.pending_interrupt?.prompt ??
        "Please share the exact area or ward for your complaint.";
      const clarifierText = buildBilingualClarifier(rawPrompt, slot);
      const interruptId = res.thread_id;

      if (convRecord) {
        convRecord.summary.pending_interrupt_id = interruptId;
        convRecord.summary.updated_at = nowIso;
        convRecord.summary.last_message_preview = clarifierText.question.slice(0, 60);
      }

      const clarifierMessage: ChatMessage = {
        id: `msg_${crypto.randomUUID().slice(0, 10)}`,
        conversation_id: conversationId,
        role: "agent",
        created_at: nowIso,
        status: "delivered",
        parts: [
          {
            kind: "clarifier",
            interruptId,
            slot,
            question: clarifierText.question,
            question_i18n: clarifierText.question_i18n,
            quickReplies: clarifierText.quickReplies,
            quickReplies_i18n: clarifierText.quickReplies_i18n,
            answered: false,
            audioUrl: buildMockAudioDataUrl("clarifier"),
          },
        ],
      };

      thread.push(clarifierMessage);
      store.messages.set(conversationId, thread);
      emitStoreSseEvent(conversationId, {
        type: "message",
        id: `evt_${crypto.randomUUID().slice(0, 8)}`,
        message: clarifierMessage,
      });
      return;
    }

    const upperStatus = res.status.toUpperCase();
    const isHitl =
      (upperStatus.includes("HITL") || upperStatus.includes("REVIEW")) &&
      !res.dispatch_result &&
      !res.master_case_id;

    if (isHitl) {
      const steps = buildPipelineSteps(5);
      progressMessage.status = "delivered";
      progressMessage.parts = [{ kind: "pipeline_progress", steps }];
      emitStoreSseEvent(conversationId, {
        type: "pipeline_step",
        id: `evt_${crypto.randomUUID().slice(0, 8)}`,
        message_id: progressMessage.id,
        steps,
      });

      if (convRecord) {
        convRecord.summary.pending_interrupt_id = undefined;
        convRecord.summary.updated_at = nowIso;
      }

      const reviewMsg: ChatMessage = {
        id: `msg_${crypto.randomUUID().slice(0, 10)}`,
        conversation_id: conversationId,
        role: "agent",
        created_at: nowIso,
        status: "delivered",
        parts: [
          {
            kind: "review_pending",
            note: "Your complaint has been logged and placed under officer verification to confirm final department routing.",
            note_i18n: {
              en: "Your complaint has been logged and placed under officer verification to confirm final department routing.",
              hi: "आपकी शिकायत दर्ज कर ली गई है और सही विभाग की पुष्टि के लिए अधिकारी समीक्षा में रखी गई है।",
            },
            audioUrl: buildMockAudioDataUrl("status"),
          },
        ],
      };

      thread.push(reviewMsg);
      store.messages.set(conversationId, thread);
      emitStoreSseEvent(conversationId, {
        type: "message",
        id: `evt_${crypto.randomUUID().slice(0, 8)}`,
        message: reviewMsg,
      });
      return;
    }

    const doneSteps = buildPipelineSteps("all_done");
    progressMessage.status = "delivered";
    progressMessage.parts = [{ kind: "pipeline_progress", steps: doneSteps }];
    emitStoreSseEvent(conversationId, {
      type: "pipeline_step",
      id: `evt_${crypto.randomUUID().slice(0, 8)}`,
      message_id: progressMessage.id,
      steps: doneSteps,
    });

    const masterCaseId =
      res.master_case_id ??
      res.routing_decision?.master_case_id ??
      res.dispatch_result?.master_case_id ??
      undefined;
    const trackingId = masterCaseId ?? res.dispatch_result?.ticket_id ?? res.thread_id;

    const deptName =
      res.routing_decision?.department ??
      res.triage_output?.department ??
      "General Grievance Desk";
    const primaryDept = toDept(deptName);
    const serviceName = res.routing_decision?.service ?? res.triage_output?.service ?? undefined;
    const secondaryDepartments: Dept[] =
      serviceName &&
      formatDisplayLabel(serviceName).toLowerCase() !== primaryDept.label.toLowerCase()
        ? [toDept(serviceName)]
        : [];

    const slaHours = res.routing_decision?.sla_hours ?? res.triage_output?.sla_hours ?? 48;
    const eta: Eta = { value: slaHours, unit: "hours" };
    const totalReporters =
      res.unique_reporter_count ?? res.dispatch_result?.unique_reporter_count ?? 1;
    const corroborating = totalReporters > 1 ? totalReporters - 1 : undefined;
    const actionUpper = (res.case_action ?? "").toUpperCase();
    const folded = actionUpper.includes("FOLD") || actionUpper.includes("MERGE");
    const reopened = actionUpper.includes("REOPEN");
    const escalationLevel =
      res.escalation_level ??
      res.routing_decision?.escalation_level ??
      res.dispatch_result?.escalation_level ??
      0;
    const isP0 = Boolean(
      res.is_p0_emergency ||
        res.routing_decision?.is_p0_emergency ||
        res.dispatch_result?.is_p0_emergency,
    );
    const normalizedStatus = normalizeTicketStatus({
      rawStatus: res.status,
      escalationLevel,
      isP0,
      reopened,
    });
    const escalation = buildEscalationLadder(escalationLevel, slaHours);

    const ticketDetail: TicketDetail = {
      trackingId,
      ...(masterCaseId ? { masterIncidentId: masterCaseId } : {}),
      status: normalizedStatus,
      createdAt: nowIso,
      primaryDepartment: primaryDept,
      secondaryDepartments,
      eta,
      ...(corroborating ? { corroboratingCitizens: corroborating } : {}),
      ...(reopened || escalationLevel >= 2 ? { reopened: true } : {}),
      cartridgeId: convRecord?.summary.cartridge_id ?? "up-jansunwai-1076",
      escalation,
      timeline: [
        {
          at: nowIso,
          status: normalizedStatus,
          note:
            res.dispatch_result?.queue_name
              ? `Assigned queue: ${res.dispatch_result.queue_name}`
              : undefined,
        },
      ],
      conversationId,
      summary: res.triage_output?.issue_summary ?? convRecord?.summary.title,
    };

    store.tickets.set(trackingId, { ownerUserId: userId, detail: ticketDetail });

    const textPayload = buildBilingualTicketSummary({
      trackingId,
      dept: primaryDept,
      slaHours,
      rawCitizenMsg: res.dispatch_result?.citizen_message ?? undefined,
      emergencyWarning: res.dispatch_result?.emergency_112_warning,
      isP0,
      folded,
      reopened,
    });

    const parts: MessagePart[] = [
      {
        kind: "text",
        text: textPayload.text,
        text_i18n: textPayload.text_i18n,
        lang: locale,
        audioUrl: buildMockAudioDataUrl("receipt"),
      },
      {
        kind: "ticket_receipt",
        trackingId,
        ...(masterCaseId ? { masterIncidentId: masterCaseId } : {}),
        primaryDepartment: primaryDept,
        secondaryDepartments,
        eta,
        status: normalizedStatus,
        ...(corroborating ? { corroboratingCitizens: corroborating } : {}),
        ...(folded ? { folded: true } : {}),
        audioUrl: buildMockAudioDataUrl("receipt"),
      },
    ];

    if (reopened || escalationLevel >= 2 || isP0) {
      parts.push({
        kind: "status_update",
        trackingId,
        from: reopened ? "closed" : "routed",
        to: normalizedStatus,
        note: "Escalated for priority supervisory review.",
        note_i18n: {
          en: isP0
            ? "Priority emergency escalation active."
            : "Escalated for supervisory officer review.",
          hi: isP0
            ? "आपातकालीन उच्च प्राथमिकता लागू की गई है।"
            : "वरिष्ठ अधिकारी समीक्षा के लिए मामला एस्केलेट किया गया है।",
        },
        escalated: true,
        escalation,
        audioUrl: buildMockAudioDataUrl("status"),
      });
    }

    if (convRecord) {
      convRecord.summary.pending_interrupt_id = undefined;
      convRecord.summary.updated_at = nowIso;
      convRecord.summary.last_message_preview = `${trackingId} · ${primaryDept.label}`;
    }

    const agentMsg: ChatMessage = {
      id: `msg_${crypto.randomUUID().slice(0, 10)}`,
      conversation_id: conversationId,
      role: "agent",
      created_at: nowIso,
      status: "delivered",
      parts,
    };

    thread.push(agentMsg);
    store.messages.set(conversationId, thread);
    emitStoreSseEvent(conversationId, {
      type: "message",
      id: `evt_${crypto.randomUUID().slice(0, 8)}`,
      message: agentMsg,
    });
  }

  private async fetchOfficialCase(
    caseId: string,
    signal?: AbortSignal,
  ): Promise<AgentOfficialCase | null> {
    try {
      const res = await fetchWithTimeout(
        `${this.baseUrl}/api/v1/official/cases/${encodeURIComponent(caseId)}`,
        { method: "GET" },
        LOOKUP_TIMEOUT_MS,
        signal,
      );
      if (!res.ok) return null;
      const json = (await res.json()) as unknown;
      const parsed = AgentOfficialCaseSchema.safeParse(json);
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }

  private mergeOfficialCaseIntoTicket(
    existing: TicketDetail,
    remote: AgentOfficialCase,
  ): TicketDetail {
    const escalationLevel = remote.escalation_level ?? 0;
    const slaHours = remote.sla_hours ?? existing.eta?.value ?? 48;
    const remoteReporters = remote.unique_reporter_count ?? 1;
    const corroborating = remoteReporters > 1 ? remoteReporters - 1 : existing.corroboratingCitizens;
    const dept = remote.department ? toDept(remote.department) : existing.primaryDepartment;
    const status = normalizeTicketStatus({
      rawStatus: remote.status,
      escalationLevel,
      isP0: escalationLevel >= 3,
      reopened: Boolean(existing.reopened || remote.status.toUpperCase().includes("REOPEN")),
    });

    const timeline = [...existing.timeline];
    const updatedAt = remote.updated_at ?? new Date().toISOString();
    const lastEntry = timeline[timeline.length - 1];
    if (!lastEntry || lastEntry.status !== status) {
      timeline.push({
        at: updatedAt,
        status,
        note: remote.assigned_queue ? `Queue: ${remote.assigned_queue}` : undefined,
      });
    }

    return {
      ...existing,
      status,
      primaryDepartment: dept,
      eta: { value: slaHours, unit: "hours" },
      ...(corroborating ? { corroboratingCitizens: corroborating } : {}),
      ...(escalationLevel >= 2 ? { reopened: true } : {}),
      escalation: buildEscalationLadder(escalationLevel, slaHours),
      summary: remote.issue_summary ?? existing.summary,
      timeline,
    };
  }

  async listTickets(
    accessToken: string,
    params: { status?: string; cursor?: string },
    ctx: BackendRequestContext,
  ): Promise<TicketsListResponse> {
    const me = await this.mock.getMe(accessToken, ctx);
    const store = getMockStore();

    const owned = Array.from(store.tickets.entries()).filter(
      ([, record]) => record.ownerUserId === me.user_id,
    );

    await Promise.allSettled(
      owned.map(async ([key, record]) => {
        const remoteId = record.detail.masterIncidentId ?? record.detail.trackingId;
        const remote = await this.fetchOfficialCase(remoteId, ctx.signal);
        if (remote) {
          const merged = this.mergeOfficialCaseIntoTicket(record.detail, remote);
          store.tickets.set(key, { ownerUserId: me.user_id, detail: merged });
        }
      }),
    );

    const items: TicketSummary[] = Array.from(store.tickets.values())
      .filter((t) => t.ownerUserId === me.user_id)
      .map((t) => t.detail)
      .filter((t) => (!params.status || params.status === "all" ? true : t.status === params.status))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    return { items };
  }

  async getTicket(
    accessToken: string,
    trackingId: string,
    ctx: BackendRequestContext,
  ): Promise<TicketDetail> {
    const me = await this.mock.getMe(accessToken, ctx);
    const store = getMockStore();

    let matchedKey: string | undefined;
    let record = store.tickets.get(trackingId);
    if (record) {
      matchedKey = trackingId;
    } else {
      for (const [key, entry] of store.tickets.entries()) {
        if (
          entry.ownerUserId === me.user_id &&
          (entry.detail.trackingId === trackingId || entry.detail.masterIncidentId === trackingId)
        ) {
          matchedKey = key;
          record = entry;
          break;
        }
      }
    }

    if (!record || record.ownerUserId !== me.user_id || !matchedKey) {
      throw new AppError({
        status: 404,
        code: "NOT_FOUND",
        messageKey: "errors.notFound",
        message: "Complaint ticket not found",
      });
    }

    const remoteId = record.detail.masterIncidentId ?? record.detail.trackingId;
    const remote = await this.fetchOfficialCase(remoteId, ctx.signal);
    if (remote) {
      const merged = this.mergeOfficialCaseIntoTicket(record.detail, remote);
      store.tickets.set(matchedKey, { ownerUserId: me.user_id, detail: merged });
      return merged;
    }

    return record.detail;
  }
}
