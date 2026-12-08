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
import { hasEmergencyHint } from "@/core/chat/emergency";
import {
  DecisionEvidenceSchema,
  isMessagePartKind,
  SendMessageMetaSchema,
  type ChatMessage,
  type ConversationSummary,
  type ConversationsListResponse,
  type Dept,
  type Eta,
  type GeoOption,
  type InspectorSnapshot,
  type LoginRequest,
  type MePatch,
  type MeResponse,
  type MessagePart,
  type MessagesListResponse,
  type NotificationsListResponse,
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
import {
  AgentCaseFollowupSchema,
  AgentOfficialCaseSchema,
  applyCitizenResolutionDecisionToStore,
  buildEscalationLadder,
  classifyResolutionDecision,
  clearClosedCaseRequests,
  formatDisplayLabel,
  hasDevanagari,
  markNotificationsForCaseRead,
  mergeOfficialCaseIntoTicket,
  normalizeTicketStatus,
  notifyCitizenOfResolutionReport,
  reopenCitizenChatForInfoRequest,
  stripDevanagari,
  syncOfficialCaseToPortalStore,
  toDept,
  type AgentOfficialCase,
} from "./officialSync";

const UPLOAD_TIMEOUT_MS = 300_000;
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
    prompt: z.string().nullish(),
    prompt_i18n: z.record(z.string(), z.string()).nullish(),
    chat_title: z.string().nullish(),
    chat_title_i18n: z.record(z.string(), z.string()).nullish(),
    noted_points: z.array(z.string()).nullish().default([]),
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

const AgentDispatchOutcomeSchema = z
  .object({
    master_case_id: z.string().nullish(),
    case_action: z.string().nullish(),
    is_p0_emergency: z.boolean().nullish().default(false),
    escalation_level: z.number().nullish().default(0),
    unique_reporter_count: z.number().int().nonnegative().nullish().default(1),
    priority_score: z.number().nullish(),
    triage_output: AgentTriageOutputSchema.nullish(),
    routing_decision: AgentRoutingDecisionSchema.nullish(),
    dispatch_result: AgentDispatchResultSchema.nullish(),
    issue_title: z.string().nullish(),
    issue_description: z.string().nullish(),
  })
  .passthrough();

type AgentDispatchOutcome = z.infer<typeof AgentDispatchOutcomeSchema>;

const AgentThreadResponseSchema = z
  .object({
    thread_id: z.string(),
    status: z.string(),
    pending_secondary_reviews: z.array(z.string()).optional(),
    redirect_card: z.object({category: z.string(), en: z.string(), hi: z.string(), url: z.string().nullish()}).nullish(),
    pending_interrupt: AgentPendingInterruptSchema.nullish(),
    master_case_id: z.string().nullish(),
    case_action: z.string().nullish(),
    is_p0_emergency: z.boolean().nullish().default(false),
    emergency_warning: z.boolean().nullish().default(false),
    conversation_history: z.array(z.object({ role: z.string(), text: z.string().optional(), content: z.string().optional() }).passthrough()).nullish().default([]),
    escalation_level: z.number().nullish().default(0),
    unique_reporter_count: z.number().int().nonnegative().nullish().default(1),
    priority_score: z.number().nullish(),
    triage_output: AgentTriageOutputSchema.nullish(),
    routing_decision: AgentRoutingDecisionSchema.nullish(),
    dispatch_result: AgentDispatchResultSchema.nullish(),
    dispatches: z.array(AgentDispatchOutcomeSchema).nullish().default([]),
    intake_evaluation: z
      .object({
        chat_title_en: z.string().nullish(),
        chat_title_hi: z.string().nullish(),
      })
      .passthrough()
      .nullish(),
    noted_points: z.array(z.string()).nullish().default([]),
    audit_log: z.array(AgentAuditEntrySchema).nullish().default([]),
  })
  .passthrough();

type AgentThreadResponse = z.infer<typeof AgentThreadResponseSchema>;

const GREETING_ONLY_TITLE_RE =
  /^(?:h+i+|h+e+l+o+|h+e+y+|namaste|namaskar|pranam|ok(?:ay)?|thanks?|thank\s+you|ji|sir|madam)(?:[\s,!.\?]*(?:sir|madam|ji|bro|bhai|friend|there))*[\s,!.\?]*$/i;

function isDefaultOrGreetingTitle(title: string | undefined): boolean {
  const t = (title ?? "").trim();
  if (!t) return true;
  if (
    t === "New request" ||
    t === "नई बातचीत" ||
    t === "New complaint" ||
    t === "नई शिकायत"
  ) {
    return true;
  }
  return GREETING_ONLY_TITLE_RE.test(t);
}

function truncateCleanTitle(raw: string, maxLen = 46): string {
  const cleaned = raw.replace(/\s+/g, " ").trim();
  if (cleaned.length <= maxLen) return cleaned;
  const cut = cleaned.slice(0, maxLen);
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace >= 20 ? cut.slice(0, lastSpace) : cut).trim()}...`;
}

function deriveIssueChatTitle(
  res: AgentThreadResponse,
  locale: string,
  primaryDept?: Dept,
  allDepts?: Dept[],
): { title: string; title_i18n: Record<string, string> } | null {
  const pendI18n = res.pending_interrupt?.chat_title_i18n;
  const evalObj = res.intake_evaluation;
  const enTitle = (
    pendI18n?.en ??
    res.pending_interrupt?.chat_title ??
    evalObj?.chat_title_en ??
    ""
  ).trim();
  const hiTitle = (pendI18n?.hi ?? evalObj?.chat_title_hi ?? "").trim();

  if (enTitle || hiTitle) {
    const cleanEn = truncateCleanTitle(enTitle || hiTitle);
    const cleanHi = truncateCleanTitle(hiTitle || enTitle);
    return {
      title: locale === "hi" ? cleanHi : cleanEn,
      title_i18n: { en: cleanEn, hi: cleanHi },
    };
  }

  const uniqueDepts = (allDepts ?? []).filter(
    (d, idx, arr) => arr.findIndex((x) => x.label === d.label) === idx,
  );
  if (uniqueDepts.length > 1) {
    const enMulti = truncateCleanTitle(uniqueDepts.map((d) => d.label_i18n?.en ?? d.label).join(" & "));
    const hiMulti = truncateCleanTitle(uniqueDepts.map((d) => d.label_i18n?.hi ?? d.label).join(" और "));
    return {
      title: locale === "hi" ? hiMulti : enMulti,
      title_i18n: { en: enMulti, hi: hiMulti },
    };
  }

  const serviceRaw = res.triage_output?.service ?? res.routing_decision?.service;
  const issueSummary = res.triage_output?.issue_summary?.trim();
  if (serviceRaw || issueSummary || primaryDept) {
    const cleanService = serviceRaw ? formatDisplayLabel(serviceRaw) : "";
    const enFallback = issueSummary
      ? truncateCleanTitle(issueSummary)
      : cleanService || primaryDept?.label_i18n?.en || primaryDept?.label || "";
    const hiServiceOrDept = primaryDept?.label_i18n?.hi ?? primaryDept?.label ?? enFallback;
    if (enFallback) {
      return {
        title: locale === "hi" && !issueSummary ? truncateCleanTitle(hiServiceOrDept) : enFallback,
        title_i18n: {
          en: enFallback,
          hi: issueSummary ? truncateCleanTitle(issueSummary) : truncateCleanTitle(hiServiceOrDept),
        },
      };
    }
  }

  const noted = res.pending_interrupt?.noted_points?.[0] ?? res.noted_points?.[0];
  if (noted && noted.trim()) {
    const shortNoted = truncateCleanTitle(noted);
    return { title: shortNoted, title_i18n: { en: shortNoted, hi: shortNoted } };
  }
  return null;
}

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
  documents: BufferedFile[];
  audio: BufferedFile | null;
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

function buildBilingualClarifier(
  rawPrompt: string,
  slot: string,
  promptI18n?: Record<string, string> | null,
): {
  question: string;
  question_i18n: { en: string; hi: string };
  quickReplies?: string[];
  quickReplies_i18n?: { en: string[]; hi: string[] };
} {
  if (promptI18n && (promptI18n.en || promptI18n.hi)) {
    const enQ = (promptI18n.en ?? rawPrompt).trim() || rawPrompt;
    const hiQ = (promptI18n.hi ?? enQ).trim() || enQ;
    return {
      question: enQ,
      question_i18n: { en: enQ, hi: hiQ },
    };
  }
  const promptHasHi = hasDevanagari(rawPrompt);
  const cleanAsciiPrompt = stripDevanagari(rawPrompt);
  const isLocationSlot = /loc|ward|gp|block|area|address|jurisdiction/i.test(slot);
  const isIssueSlot = /issue|desc|problem/i.test(slot);

  const enQuestion = promptHasHi
    ? cleanAsciiPrompt.length >= 16
      ? cleanAsciiPrompt
      : isLocationSlot
        ? "Please share your GPS location or type your area, ward, village, or landmark so we can route your complaint."
        : isIssueSlot
          ? "Please describe your civic issue briefly via text, voice note, or photo."
          : `Please share one more detail (${slot.replace(/_/g, " ")}) so we can assign your complaint.`
    : rawPrompt;

  const hiQuestion = promptHasHi
    ? rawPrompt
    : isLocationSlot
      ? "कृपया अपना जीपीएस स्थान साझा करें या सटीक स्थान (वार्ड, मोहल्ला, ब्लॉक या नज़दीकी पहचान) लिखें ताकि शिकायत सही विभाग को भेजी जा सके।"
      : isIssueSlot
        ? "कृपया अपनी समस्या का संक्षिप्त विवरण लिखें, बोलकर बताएं या फ़ोटो साझा करें।"
        : "कृपया अपनी शिकायत से जुड़ी यह एक जानकारी और साझा करें ताकि सही अधिकारी को भेजा जा सके।";

  return {
    question: enQuestion,
    question_i18n: { en: enQuestion, hi: hiQuestion },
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

  const emergencySuffix = formatEmergencyWarning(params.isP0, params.emergencyWarning);
  if (emergencySuffix) {
    enBase = `${enBase} ${emergencySuffix.en}`;
    hiBase = `${hiBase} ${emergencySuffix.hi}`;
  }

  return {
    text: enBase,
    text_i18n: { en: enBase, hi: hiBase },
  };
}

function formatEmergencyWarning(
  isP0: boolean,
  emergencyWarning?: boolean | string | null,
): { en: string; hi: string } | null {
  const warn = typeof emergencyWarning === "string" ? emergencyWarning.trim() : "";
  const hasWarningFlag = emergencyWarning === true || warn.length > 0;
  if (!isP0 && !hasWarningFlag) {
    return null;
  }
  const enWarn =
    warn && !hasDevanagari(warn)
      ? warn
      : "Urgent safety risk detected: if someone is in immediate danger, please call 112 right away.";
  const hiWarn =
    warn && hasDevanagari(warn)
      ? warn
      : "आपातकालीन सुरक्षा जोखिम: यदि तत्काल खतरा है, तो कृपया तुरंत 112 पर कॉल करें।";
  return { en: enWarn, hi: hiWarn };
}

function buildBilingualMultiTicketSummary(
  items: Array<{
    trackingId: string;
    primaryDept: Dept;
    slaHours: number;
    folded: boolean;
    reopened: boolean;
    isP0: boolean;
    emergencyWarning?: boolean | string | null;
  }>,
): { text: string; text_i18n: { en: string; hi: string } } {
  const enLines = items.map((item) => {
    const deptEn = item.primaryDept.label_i18n?.en ?? item.primaryDept.label;
    const tag = item.folded ? "linked to nearby case" : item.reopened ? "re-opened & escalated" : "registered";
    return `• ${item.trackingId}: ${deptEn} (${tag}, ETA ${item.slaHours}h)`;
  });
  const hiLines = items.map((item) => {
    const deptHi = item.primaryDept.label_i18n?.hi ?? item.primaryDept.label;
    const tag = item.folded ? "समान मामले से जोड़ा गया" : item.reopened ? "पुनः खोला गया" : "दर्ज";
    return `• ${item.trackingId}: ${deptHi} (${tag}, अनुमानित समय ${item.slaHours} घंटे)`;
  });

  let enBase = `Multiple distinct issues noted. ${items.length} separate complaint tickets have been registered and routed:\n${enLines.join("\n")}`;
  let hiBase = `आपकी सभी अलग-अलग समस्याओं के लिए ${items.length} अलग शिकायत टिकट दर्ज कर संबंधित विभागों को भेज दिए गए हैं:\n${hiLines.join("\n")}`;

  const p0Item = items.find((item) => item.isP0 || item.emergencyWarning);
  if (p0Item) {
    const emergencySuffix = formatEmergencyWarning(p0Item.isP0, p0Item.emergencyWarning);
    if (emergencySuffix) {
      enBase = `${enBase}\n${emergencySuffix.en}`;
      hiBase = `${hiBase}\n${emergencySuffix.hi}`;
    }
  }

  return {
    text: enBase,
    text_i18n: { en: enBase, hi: hiBase },
  };
}

interface BuiltTicketOutcome {
  trackingId: string;
  masterCaseId?: string;
  primaryDept: Dept;
  slaHours: number;
  rawCitizenMsg?: string;
  emergencyWarning?: boolean | string | null;
  isP0: boolean;
  folded: boolean;
  reopened: boolean;
  triageConf: number;
  clearJur: boolean;
  ticketDetail: TicketDetail;
  receiptPart: Extract<MessagePart, { kind: "ticket_receipt" }>;
  statusUpdatePart?: Extract<MessagePart, { kind: "status_update" }>;
}

function buildTicketOutcomeArtifacts(params: {
  outcome: AgentDispatchOutcome;
  rawStatus: string;
  threadId: string;
  nowIso: string;
  conversationId: string;
  cartridgeId: string;
  fallbackTitle?: string;
}): BuiltTicketOutcome {
  const { outcome, rawStatus, threadId, nowIso, conversationId, cartridgeId, fallbackTitle } = params;
  const masterCaseId =
    outcome.master_case_id ??
    outcome.routing_decision?.master_case_id ??
    outcome.dispatch_result?.master_case_id ??
    undefined;
  const trackingId = masterCaseId ?? outcome.dispatch_result?.ticket_id ?? threadId;

  const deptName =
    outcome.routing_decision?.department ??
    outcome.triage_output?.department ??
    "General Grievance Desk";
  const primaryDept = toDept(deptName);
  const serviceName = outcome.routing_decision?.service ?? outcome.triage_output?.service ?? undefined;
  const secondaryDepartments: Dept[] =
    serviceName &&
    formatDisplayLabel(serviceName).toLowerCase() !== primaryDept.label.toLowerCase()
      ? [toDept(serviceName)]
      : [];

  const slaHours = outcome.routing_decision?.sla_hours ?? outcome.triage_output?.sla_hours ?? 48;
  const eta: Eta = { value: slaHours, unit: "hours" };
  const totalReporters =
    outcome.unique_reporter_count ?? outcome.dispatch_result?.unique_reporter_count ?? 1;
  const corroborating = totalReporters > 1 ? totalReporters - 1 : undefined;
  const actionUpper = (outcome.case_action ?? "").toUpperCase();
  const folded = actionUpper.includes("FOLD") || actionUpper.includes("MERGE");
  const reopened = actionUpper.includes("REOPEN");
  const escalationLevel =
    outcome.escalation_level ??
    outcome.routing_decision?.escalation_level ??
    outcome.dispatch_result?.escalation_level ??
    0;
  const isP0 = Boolean(
    outcome.is_p0_emergency ||
      outcome.routing_decision?.is_p0_emergency ||
      outcome.dispatch_result?.is_p0_emergency,
  );
  const normalizedStatus = normalizeTicketStatus({
    rawStatus,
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
    cartridgeId,
    escalation,
    timeline: [
      {
        at: nowIso,
        status: normalizedStatus,
        note: outcome.dispatch_result?.queue_name
          ? `Assigned queue: ${outcome.dispatch_result.queue_name}`
          : undefined,
      },
    ],
    conversationId,
    summary:
      outcome.triage_output?.issue_summary ??
      outcome.issue_description ??
      outcome.issue_title ??
      fallbackTitle,
  };

  const receiptPart: Extract<MessagePart, { kind: "ticket_receipt" }> = {
    kind: "ticket_receipt",
    decision: DecisionEvidenceSchema.safeParse(outcome.dispatch_result?.metadata?.decision).data,
    trackingId,
    ...(masterCaseId ? { masterIncidentId: masterCaseId } : {}),
    primaryDepartment: primaryDept,
    secondaryDepartments,
    eta,
    status: normalizedStatus,
    ...(corroborating ? { corroboratingCitizens: corroborating } : {}),
    ...(folded ? { folded: true } : {}),
    audioUrl: buildMockAudioDataUrl("receipt"),
  };

  const statusUpdatePart: Extract<MessagePart, { kind: "status_update" }> | undefined =
    reopened || escalationLevel >= 2 || isP0
      ? {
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
        }
      : undefined;

  return {
    trackingId,
    masterCaseId,
    primaryDept,
    slaHours,
    rawCitizenMsg: outcome.dispatch_result?.citizen_message ?? undefined,
    emergencyWarning: outcome.dispatch_result?.emergency_112_warning,
    isP0,
    folded,
    reopened,
    triageConf: outcome.triage_output?.confidence ?? 1.0,
    clearJur: outcome.triage_output?.jurisdiction_clear ?? true,
    ticketDetail,
    receiptPart,
    statusUpdatePart,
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

  const rawDocuments = fd.getAll("documents");
  const documents: BufferedFile[] = [];
  for (let i = 0; i < rawDocuments.length; i++) {
    const item = rawDocuments[i];
    if (item instanceof File) {
      documents.push(
        await fileToBuffered(item, item.name || `document_${i + 1}`, item.type || "application/octet-stream"),
      );
    }
  }

  const rawAudio = fd.get("audio");
  const audio =
    rawAudio instanceof File ? await fileToBuffered(rawAudio, "voice.webm", "audio/webm") : null;

  return { text, meta, images, documents, audio };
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

  const headers = new Headers(init.headers);
  headers.set("authorization", "Bearer " + (process.env.BACKEND_SERVICE_TOKEN ?? ""));
  headers.set("x-portal-role", "CITIZEN_SERVICE");
  return fetch(url, { ...init, headers, redirect: "error", signal: controller.signal }).finally(() => {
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

    if (
      !parsed.text &&
      parsed.images.length === 0 &&
      parsed.documents.length === 0 &&
      !parsed.audio &&
      !parsed.meta.device_geo
    ) {
      throw new AppError({
        status: 400,
        code: "VALIDATION_ERROR",
        messageKey: "errors.validation",
        message: "Message must contain text, photo, document, audio, or location",
      });
    }

    const threadMessages = store.messages.get(conversationId) ?? [];
    const hasTerminalOutcome = threadMessages.some(
      (msg) =>
        msg.role === "agent" &&
        msg.parts.some(
          (p) =>
            p.kind === "ticket_receipt" ||
            p.kind === "review_pending" ||
            p.kind === "redirect",
        ),
    );
    const pendingFollowupClarifier = threadMessages
      .flatMap((m) => m.parts)
      .find(
        (p): p is Extract<MessagePart, { kind: "clarifier" }> =>
          isMessagePartKind(p, "clarifier") &&
          !p.answered &&
          (p.interruptId.startsWith("followup_") || p.interruptId.startsWith("res_feedback_")),
      );

    if (hasTerminalOutcome && !parsed.meta.interrupt_id && !pendingFollowupClarifier) {
      throw new AppError({
        status: 409,
        code: "CONVERSATION_COMPLETED",
        messageKey: "chat.conversationCompletedError",
        message: "This complaint is already registered. Please start a new complaint.",
      });
    }

    let clarifierMissingSlots: string[] = [];
    let followupTarget: { caseId: string; requestId?: string } | undefined;
    let resolutionFeedbackTarget: { caseId: string } | undefined;

    const effectiveInterruptId = parsed.meta.interrupt_id ?? pendingFollowupClarifier?.interruptId;
    if (effectiveInterruptId) {
      let matchedPart: Extract<MessagePart, { kind: "clarifier" }> | undefined;
      for (const msg of threadMessages) {
        for (const part of msg.parts) {
          if (part.kind === "clarifier" && part.interruptId === effectiveInterruptId) {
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
      if (effectiveInterruptId.startsWith("res_feedback_")) {
        const match = /^res_feedback_([^_]+)_/.exec(effectiveInterruptId);
        const caseId = matchedPart?.caseId ?? match?.[1];
        if (caseId) {
          resolutionFeedbackTarget = { caseId };
        }
      } else if (effectiveInterruptId.startsWith("followup_")) {
        const match = /^followup_([^_]+)_(.+)$/.exec(effectiveInterruptId);
        const caseId = matchedPart?.caseId ?? match?.[1];
        const reqId = match?.[2];
        if (caseId) {
          followupTarget = { caseId, ...(reqId ? { requestId: reqId } : {}) };
        }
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
    for (const doc of parsed.documents) {
      userParts.push({
        kind: "document",
        url: doc.dataUrl,
        name: doc.name,
        mimeType: doc.mimeType,
        sizeBytes: doc.bytes.byteLength,
      });
    }
    if (parsed.audio) {
      userParts.push({ kind: "audio", url: parsed.audio.dataUrl, durationMs: 0 });
    }
    if (userParts.length === 0 && parsed.meta.device_geo) {
      const accuracyLabel =
        parsed.meta.device_geo.accuracy_m !== undefined
          ? ` (±${Math.round(parsed.meta.device_geo.accuracy_m)}m)`
          : "";
      userParts.push({
        kind: "text",
        text: `Current GPS location shared${accuracyLabel}`,
        text_i18n: {
          en: `Current GPS location shared${accuracyLabel}`,
          hi: `वर्तमान जीपीएस स्थान साझा किया गया${accuracyLabel}`,
        },
      });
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
    if (
      parsed.text &&
      !GREETING_ONLY_TITLE_RE.test(parsed.text) &&
      isDefaultOrGreetingTitle(convRecord.summary.title)
    ) {
      convRecord.summary.title = truncateCleanTitle(parsed.text);
    } else if (
      convRecord.summary.title === "New request" ||
      convRecord.summary.title === "नई बातचीत"
    ) {
      convRecord.summary.title = parsed.meta.locale === "en" ? "New complaint" : "नई शिकायत";
      convRecord.summary.title_i18n = { en: "New complaint", hi: "नई शिकायत" };
    }
    convRecord.summary.last_message_preview =
      parsed.text || (parsed.meta.device_geo ? "Location shared" : "Attachment sent");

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
      followupTarget,
      resolutionFeedbackTarget,
      effectiveInterruptId,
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
    followupTarget?: { caseId: string; requestId?: string };
    resolutionFeedbackTarget?: { caseId: string };
    effectiveInterruptId?: string;
    signal?: AbortSignal;
  }): Promise<void> {
    try {
      if (params.resolutionFeedbackTarget) {
        await this.callResolutionFeedbackEndpoint(params, params.resolutionFeedbackTarget);
        return;
      }
      if (params.followupTarget) {
        await this.callFollowupEndpoint(params, params.followupTarget);
        return;
      }

      let agentResponse: AgentThreadResponse;
      const resumeThreadId = params.existingThreadId;

      if (params.effectiveInterruptId && resumeThreadId) {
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
        type: "message",
        id: `evt_${crypto.randomUUID().slice(0, 8)}`,
        message: params.progressMessage,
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
      if (!geo) fd.set("location_source", "profile");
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
    for (const doc of parsed.documents) {
      const docBlob = new Blob([doc.bytes], { type: doc.mimeType });
      fd.append("media_files", docBlob, doc.name);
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
    const isLocationClarifier = missingSlots.some((s) =>
      /loc|ward|gp|block|area|jurisdiction/i.test(s),
    );
    const geo = parsed.meta.device_geo ?? parsed.meta.exif_gps;
    const hasBinaryMedia =
      parsed.images.length > 0 || parsed.documents.length > 0 || parsed.audio !== null;

    let res: Response;
    if (hasBinaryMedia) {
      const fd = new FormData();
      if (parsed.text) {
        fd.set("text", parsed.text);
        if (isLocationClarifier && parsed.text.length <= 120) {
          fd.set("ward_or_gp", parsed.text);
        }
      }
      if (geo) {
        fd.set("lat", String(geo.lat));
        fd.set("lon", String(geo.lng));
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
      for (const doc of parsed.documents) {
        const docBlob = new Blob([doc.bytes], { type: doc.mimeType });
        fd.append("media_files", docBlob, doc.name);
      }
      res = await fetchWithTimeout(
        `${this.baseUrl}/api/v1/citizen/grievances/${encodeURIComponent(threadId)}/clarify/upload`,
        { method: "POST", body: fd },
        UPLOAD_TIMEOUT_MS,
        signal,
      );
    } else {
      const reply: Record<string, unknown> = {};
      if (parsed.text) {
        reply.text = parsed.text;
        if (isLocationClarifier && parsed.text.length <= 120) {
          reply.ward_or_gp = parsed.text;
        }
      }
      if (geo) {
        reply.location = {
          lat: geo.lat,
          lon: geo.lng,
          ...(geo.accuracy_m !== undefined ? { accuracy_m: geo.accuracy_m } : {}),
          source: parsed.meta.device_geo ? "device_gps" : "exif",
        };
      }
      res = await fetchWithTimeout(
        `${this.baseUrl}/api/v1/citizen/grievances/${encodeURIComponent(threadId)}/clarify`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ reply }),
        },
        UPLOAD_TIMEOUT_MS,
        signal,
      );
    }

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

    const lastCitizenTurn = [...(res.conversation_history ?? [])].reverse().find((item) => item.role === "citizen");
    const needsEmergencyAdvice = Boolean(res.emergency_warning || res.is_p0_emergency ||
      res.dispatches?.some((outcome) => outcome.is_p0_emergency) ||
      hasEmergencyHint(lastCitizenTurn?.text ?? lastCitizenTurn?.content ?? ""));
    const hasAdvice = thread.some((message) => message.parts.some((part) =>
      isMessagePartKind(part, "text") && part.safety_notice === "emergency_112",
    ));
    if (needsEmergencyAdvice && !hasAdvice) {
      const advice: ChatMessage = {
        id: `msg_${crypto.randomUUID().slice(0, 10)}`,
        conversation_id: conversationId,
        role: "agent",
        created_at: nowIso,
        status: "delivered",
        parts: [{
          kind: "text",
          safety_notice: "emergency_112",
          text: "If someone is in immediate danger, move to a safe place if possible and call 112 now. You do not need to finish this complaint first. This app does not call or alert emergency services for you.",
          text_i18n: {
            en: "If someone is in immediate danger, move to a safe place if possible and call 112 now. You do not need to finish this complaint first. This app does not call or alert emergency services for you.",
            hi: "यदि किसी को तुरंत खतरा है, तो संभव हो तो सुरक्षित जगह पर जाएं और अभी 112 पर कॉल करें। पहले शिकायत पूरी करना ज़रूरी नहीं है। यह ऐप आपकी ओर से आपातकालीन सेवा को कॉल या सूचना नहीं देता है।",
          },
        }],
      };
      thread.push(advice);
      store.messages.set(conversationId, thread);
      emitStoreSseEvent(conversationId, { type: "message", id: `evt_${crypto.randomUUID().slice(0, 8)}`, message: advice });
    }

    if (res.status === "REDIRECTED" && res.redirect_card) {
      const card = res.redirect_card;
      progressMessage.status = "delivered";
      const label = card.url === "tel:112" ? { en: "Call 112", hi: "112 पर फ़ोन करें" } : { en: "Open portal", hi: "पोर्टल खोलें" };
      progressMessage.parts = [{
        kind: "redirect", code: card.category, title: "Where to get help",
        title_i18n: { en: "Where to get help", hi: "यहाँ मदद लें" },
        body: card.en, body_i18n: { en: card.en, hi: card.hi },
        ...(card.url ? { cta: { label: label.en, label_i18n: label, href: card.url } } : {}),
      }];
      if (convRecord) {
        convRecord.summary.pending_interrupt_id = undefined;
        convRecord.summary.last_message_preview = locale === "hi" ? card.hi : card.en;
      }
      emitStoreSseEvent(conversationId, { type: "message", id: crypto.randomUUID(), message: progressMessage });
      return;
    }

    const interruptType = res.pending_interrupt?.interrupt_type?.toUpperCase() ?? "";
    const isActiveClarification =
      res.status === "INTERRUPTED_ACTIVE_CLARIFICATION" ||
      interruptType === "ACTIVE_CLARIFICATION";

    if (isActiveClarification) {
      const steps = buildPipelineSteps(2);
      progressMessage.status = "delivered";
      progressMessage.parts = [{ kind: "pipeline_progress", steps }];
      emitStoreSseEvent(conversationId, {
        type: "message",
        id: `evt_${crypto.randomUUID().slice(0, 8)}`,
        message: progressMessage,
      });

      const slot = res.pending_interrupt?.missing_slots?.[0] ?? "issue_details";
      const rawPrompt =
        res.pending_interrupt?.prompt ??
        "Hello! How can I assist you with a civic issue today?";
      const clarifierText = buildBilingualClarifier(
        rawPrompt,
        slot,
        res.pending_interrupt?.prompt_i18n,
      );
      const notedPoints =
        res.pending_interrupt?.noted_points?.length
          ? res.pending_interrupt.noted_points
          : res.noted_points?.length
            ? res.noted_points
            : undefined;
      const interruptId = `${res.thread_id}:${crypto.randomUUID().slice(0, 6)}`;

      if (convRecord) {
        convRecord.summary.pending_interrupt_id = interruptId;
        convRecord.summary.updated_at = nowIso;
        convRecord.summary.last_message_preview = clarifierText.question.slice(0, 60);
        const derivedTitle = deriveIssueChatTitle(res, locale);
        if (derivedTitle) {
          convRecord.summary.title = derivedTitle.title;
          convRecord.summary.title_i18n = derivedTitle.title_i18n;
        }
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
            ...(notedPoints ? { notedPoints } : {}),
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
        type: "message",
        id: `evt_${crypto.randomUUID().slice(0, 8)}`,
        message: progressMessage,
      });

      if (convRecord) {
        convRecord.summary.pending_interrupt_id = undefined;
        convRecord.summary.updated_at = nowIso;
        const derivedTitle = deriveIssueChatTitle(res, locale);
        if (derivedTitle) {
          convRecord.summary.title = derivedTitle.title;
          convRecord.summary.title_i18n = derivedTitle.title_i18n;
        }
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

    const rawOutcomes: AgentDispatchOutcome[] =
      res.dispatches && res.dispatches.length > 0
        ? res.dispatches
        : [
            {
              master_case_id: res.master_case_id,
              case_action: res.case_action,
              is_p0_emergency: res.is_p0_emergency,
              escalation_level: res.escalation_level,
              unique_reporter_count: res.unique_reporter_count,
              priority_score: res.priority_score,
              triage_output: res.triage_output,
              routing_decision: res.routing_decision,
              dispatch_result: res.dispatch_result,
            },
          ];

    const cartridgeId = convRecord?.summary.cartridge_id ?? "up-jansunwai-1076";
    const builtOutcomes: BuiltTicketOutcome[] = [];
    const seenTrackingIds = new Set<string>();
    for (const outcome of rawOutcomes) {
      const built = buildTicketOutcomeArtifacts({
        outcome,
        rawStatus: res.status,
        threadId: res.thread_id,
        nowIso,
        conversationId,
        cartridgeId,
        fallbackTitle: convRecord?.summary.title,
      });
      if (seenTrackingIds.has(built.trackingId)) continue;
      seenTrackingIds.add(built.trackingId);
      builtOutcomes.push(built);
      const existing = store.tickets.get(built.trackingId);
      const ticketKey = existing && existing.ownerUserId !== userId
        ? `${userId}:${built.trackingId}`
        : built.trackingId;
      store.tickets.set(ticketKey, { ownerUserId: userId, detail: built.ticketDetail });
    }

    const firstBuilt = builtOutcomes[0];
    const textPayload =
      builtOutcomes.length === 1 && firstBuilt
        ? buildBilingualTicketSummary({
            trackingId: firstBuilt.trackingId,
            dept: firstBuilt.primaryDept,
            slaHours: firstBuilt.slaHours,
            rawCitizenMsg: firstBuilt.rawCitizenMsg,
            emergencyWarning: firstBuilt.emergencyWarning,
            isP0: firstBuilt.isP0,
            folded: firstBuilt.folded,
            reopened: firstBuilt.reopened,
          })
        : buildBilingualMultiTicketSummary(builtOutcomes);

    const parts: MessagePart[] = [
      {
        kind: "text",
        text: textPayload.text,
        text_i18n: textPayload.text_i18n,
        lang: locale,
        audioUrl: buildMockAudioDataUrl("receipt"),
      },
      ...builtOutcomes.map((item) => item.receiptPart),
      ...builtOutcomes.flatMap((item) => (item.statusUpdatePart ? [item.statusUpdatePart] : [])),
    ];

    if (convRecord && firstBuilt) {
      convRecord.summary.pending_interrupt_id = undefined;
      convRecord.summary.updated_at = nowIso;
      convRecord.summary.last_message_preview =
        builtOutcomes.length === 1
          ? `${firstBuilt.trackingId} · ${firstBuilt.primaryDept.label}`
          : `${builtOutcomes.map((b) => b.trackingId).join(", ")} · ${builtOutcomes.map((b) => b.primaryDept.label).filter((v, i, a) => a.indexOf(v) === i).join(" & ")}`;
      const derivedTitle = deriveIssueChatTitle(
        res,
        locale,
        firstBuilt.primaryDept,
        builtOutcomes.map((b) => b.primaryDept),
      );
      if (derivedTitle) {
        convRecord.summary.title = derivedTitle.title;
        convRecord.summary.title_i18n = derivedTitle.title_i18n;
      }
    }

    if (res.pending_secondary_reviews?.length) {
      parts.push({kind:"review_pending", note:"Another issue in this report is waiting for an officer to check it.",
        note_i18n:{en:"Another issue in this report is waiting for an officer to check it.",hi:"आपकी बताई दूसरी समस्या की जाँच अधिकारी करेंगे।"}});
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

    for (const item of builtOutcomes) {
      if (item.masterCaseId && (item.triageConf < 0.85 || !item.clearJur)) {
        const auditCaseId = item.masterCaseId;
        setTimeout(() => {
          void this.triggerDelayedAgentAudit(auditCaseId, userId);
        }, 3000);
      }
    }
  }

  private async triggerDelayedAgentAudit(caseId: string, userId: string): Promise<void> {
    try {
      const res = await fetchWithTimeout(
        `${this.baseUrl}/api/v1/official/cases/${encodeURIComponent(caseId)}/agent-audit`,
        {
          method: "POST",
          headers: { "content-type": "application/json", "x-citizen-id": userId },
          body: JSON.stringify({ operator_id: "agent-auditor", force_check: false }),
        },
        60_000,
      );
      if (!res.ok) return;
      const json = (await res.json()) as {
        created_request?: unknown;
        case?: unknown;
      };
      if (json.case) {
        const parsedCase = AgentOfficialCaseSchema.safeParse(json.case);
        if (parsedCase.success) syncOfficialCaseToPortalStore(parsedCase.data);
      }
      if (json.created_request) {
        const parsedReq = AgentCaseFollowupSchema.safeParse(json.created_request);
        if (parsedReq.success) {
          reopenCitizenChatForInfoRequest({
            caseId,
            requestId: parsedReq.data.request_id,
            requestedBy: "agent",
            promptEn: parsedReq.data.prompt,
            promptHi: parsedReq.data.prompt_hi ?? parsedReq.data.prompt,
            requestedItems: parsedReq.data.requested_items,
          });
        }
      }
    } catch {
      // Best-effort asynchronous completeness check
    }
  }

  private async callFollowupEndpoint(
    params: {
      userId: string;
      conversationId: string;
      progressMessage: ChatMessage;
      parsed: ParsedUploadPayload;
      signal?: AbortSignal;
    },
    target: { caseId: string; requestId?: string },
  ): Promise<void> {
    const fd = new FormData();
    fd.set("citizen_id", params.userId);
    if (params.parsed.text) fd.set("text", params.parsed.text);
    if (target.requestId) fd.set("request_id", target.requestId);
    const geo = params.parsed.meta.device_geo ?? params.parsed.meta.exif_gps;
    if (geo) {
      fd.set("lat", String(geo.lat));
      fd.set("lon", String(geo.lng));
    }
    if (params.parsed.meta.locale) {
      fd.set("language_hint", params.parsed.meta.locale);
    }
    if (params.parsed.audio) {
      const audioBlob = new Blob([params.parsed.audio.bytes], { type: params.parsed.audio.mimeType });
      fd.set("audio_file", audioBlob, params.parsed.audio.name);
    }
    for (const img of params.parsed.images) {
      const imgBlob = new Blob([img.bytes], { type: img.mimeType });
      fd.append("media_files", imgBlob, img.name);
    }
    for (const doc of params.parsed.documents) {
      const docBlob = new Blob([doc.bytes], { type: doc.mimeType });
      fd.append("media_files", docBlob, doc.name);
    }

    const res = await fetchWithTimeout(
      `${this.baseUrl}/api/v1/citizen/cases/${encodeURIComponent(target.caseId)}/followup`,
      { method: "POST", body: fd },
      UPLOAD_TIMEOUT_MS,
      params.signal,
    );
    if (!res.ok) {
      throw new AppError({
        status: res.status === 429 ? 429 : 502,
        code: res.status === 429 ? "RATE_LIMITED" : "UPSTREAM_ERROR",
        messageKey: res.status === 429 ? "errors.rateLimited" : "errors.serviceUnavailable",
        message: `Agent followup returned HTTP ${res.status}`,
      });
    }

    const json = (await res.json()) as { case?: unknown };
    if (json.case) {
      const parsedCase = AgentOfficialCaseSchema.safeParse(json.case);
      if (parsedCase.success) syncOfficialCaseToPortalStore(parsedCase.data);
    }

    markNotificationsForCaseRead(params.userId, target.caseId);

    const store = getMockStore();
    const nowIso = new Date().toISOString();
    params.progressMessage.status = "delivered";
    params.progressMessage.parts = [
      { kind: "pipeline_progress", steps: buildPipelineSteps("all_done") },
    ];
    emitStoreSseEvent(params.conversationId, {
      type: "message",
      id: `evt_${crypto.randomUUID().slice(0, 8)}`,
      message: params.progressMessage,
    });

    const enConfirm = `Thank you! Your requested information has been attached to complaint ${target.caseId} and forwarded to the assigned official desk.`;
    const hiConfirm = `धन्यवाद! आपके द्वारा दी गई जानकारी/दस्तावेज़ शिकायत ${target.caseId} में जोड़ दिए गए हैं और संबंधित अधिकारी को भेज दिए गए हैं।`;

    const confirmMsg: ChatMessage = {
      id: `msg_${crypto.randomUUID().slice(0, 10)}`,
      conversation_id: params.conversationId,
      role: "agent",
      created_at: nowIso,
      status: "delivered",
      parts: [
        {
          kind: "text",
          text: enConfirm,
          text_i18n: { en: enConfirm, hi: hiConfirm },
          lang: params.parsed.meta.locale,
        },
      ],
    };

    const thread = store.messages.get(params.conversationId) ?? [];
    for (const msg of thread) {
      for (const p of msg.parts) {
        if (isMessagePartKind(p, "clarifier") && !p.answered && p.interruptId.startsWith("followup_")) {
          p.answered = true;
        }
      }
    }
    thread.push(confirmMsg);
    store.messages.set(params.conversationId, thread);
    const convRecord = store.conversations.get(params.conversationId);
    if (convRecord) {
      convRecord.summary.pending_interrupt_id = undefined;
      convRecord.summary.updated_at = nowIso;
      convRecord.summary.last_message_preview = `${target.caseId} · Follow-up sent`;
    }
    emitStoreSseEvent(params.conversationId, {
      type: "message",
      id: `evt_${crypto.randomUUID().slice(0, 8)}`,
      message: confirmMsg,
    });
  }

  private async callResolutionFeedbackEndpoint(
    params: {
      userId: string;
      conversationId: string;
      progressMessage: ChatMessage;
      parsed: ParsedUploadPayload;
      signal?: AbortSignal;
    },
    target: { caseId: string },
  ): Promise<void> {
    const classified = classifyResolutionDecision(params.parsed.text);
    const hasAttachments =
      params.parsed.images.length > 0 ||
      params.parsed.documents.length > 0 ||
      Boolean(params.parsed.audio);

    const effectiveDecision =
      classified.decision === "AMBIGUOUS" && hasAttachments ? "REOPEN" : classified.decision;

    let escalatedToDm = false;
    let routedToOperator: string | undefined;
    let updatedUrgency: string | undefined;
    let updatedScore: number | undefined;
    let blockedByDmLock = false;

    if (effectiveDecision !== "AMBIGUOUS") {
      if (hasAttachments) {
        const fd = new FormData();
        fd.set("citizen_id", params.userId);
        if (params.parsed.text) fd.set("text", params.parsed.text);
        if (params.parsed.meta.locale) fd.set("language_hint", params.parsed.meta.locale);
        if (params.parsed.audio) {
          const audioBlob = new Blob([params.parsed.audio.bytes], {
            type: params.parsed.audio.mimeType,
          });
          fd.set("audio_file", audioBlob, params.parsed.audio.name);
        }
        for (const img of params.parsed.images) {
          const imgBlob = new Blob([img.bytes], { type: img.mimeType });
          fd.append("media_files", imgBlob, img.name);
        }
        for (const doc of params.parsed.documents) {
          const docBlob = new Blob([doc.bytes], { type: doc.mimeType });
          fd.append("media_files", docBlob, doc.name);
        }
        await fetchWithTimeout(
          `${this.baseUrl}/api/v1/citizen/cases/${encodeURIComponent(target.caseId)}/followup`,
          { method: "POST", body: fd },
          UPLOAD_TIMEOUT_MS,
          params.signal,
        ).catch(() => {});
      }

      const res = await fetchWithTimeout(
        `${this.baseUrl}/api/v1/citizen/cases/${encodeURIComponent(target.caseId)}/resolution-feedback`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            decision: effectiveDecision,
            comment:
              classified.comment ??
              (hasAttachments ? params.parsed.text || "Verification attachment uploaded" : undefined),
            citizen_id: params.userId,
            language_hint: params.parsed.meta.locale,
          }),
        },
        LOOKUP_TIMEOUT_MS,
        params.signal,
      );
      if (res.status === 409) {
        if ((await res.json().catch(() => null))?.detail === "LINKED_REPORTS_OPEN") {
          throw new AppError({ status: 409, code: "LINKED_REPORTS_OPEN", messageKey: "complaints.linkedReportsOpen" });
        }
        blockedByDmLock = true;
      } else if (!res.ok) {
        throw new AppError({
          status: res.status === 429 ? 429 : 502,
          code: res.status === 429 ? "RATE_LIMITED" : "UPSTREAM_ERROR",
          messageKey: res.status === 429 ? "errors.rateLimited" : "errors.serviceUnavailable",
          message: `Agent resolution-feedback returned HTTP ${res.status}`,
        });
      } else {
        const json = (await res.json()) as {
          case?: unknown;
          verification?: { escalated_to_dm?: boolean; routed_to_operator?: string };
        };
        escalatedToDm = Boolean(json.verification?.escalated_to_dm);
        routedToOperator = json.verification?.routed_to_operator;
        if (json.case) {
          const parsedCase = AgentOfficialCaseSchema.safeParse(json.case);
          if (parsedCase.success) {
            syncOfficialCaseToPortalStore(parsedCase.data);
            updatedUrgency = parsedCase.data.urgency ? String(parsedCase.data.urgency) : undefined;
            updatedScore = parsedCase.data.urgency_score ?? undefined;
          }
        }
      }
    }

    params.progressMessage.status = "delivered";
    params.progressMessage.parts = [
      { kind: "pipeline_progress", steps: buildPipelineSteps("all_done") },
    ];
    emitStoreSseEvent(params.conversationId, {
      type: "message",
      id: `evt_${crypto.randomUUID().slice(0, 8)}`,
      message: params.progressMessage,
    });

    applyCitizenResolutionDecisionToStore({
      userId: params.userId,
      conversationId: params.conversationId,
      caseId: target.caseId,
      decision: effectiveDecision,
      comment: classified.comment,
      locale: params.parsed.meta.locale,
      escalatedToDm,
      routedToOperator,
      urgency: updatedUrgency,
      urgencyScore: updatedScore,
      blockedByDmLock,
    });
  }

  private async fetchOfficialCase(
    caseId: string,
    userId: string,
    signal?: AbortSignal,
  ): Promise<AgentOfficialCase | null> {
    try {
      const res = await fetchWithTimeout(
        `${this.baseUrl}/api/v1/official/cases/${encodeURIComponent(caseId)}`,
        { method: "GET", headers: { "x-citizen-id": userId } },
        LOOKUP_TIMEOUT_MS,
        signal,
      );
      if (!res.ok) return null;
      const json = (await res.json()) as unknown;
      const parsed = AgentOfficialCaseSchema.safeParse(json);
      if (parsed.success) {
        const rep = parsed.data.metadata?.resolution_report as
          | { report_en?: string; report_hi?: string; resolution_notes?: string; round?: number }
          | undefined;
        const cv = parsed.data.metadata?.citizen_verification as
          | { status?: string; round?: number; reopen_count?: number }
          | undefined;
        const dmClosed = Boolean(
          parsed.data.metadata?.dm_closed ||
            String(cv?.status ?? "").toUpperCase() === "DM_FINAL_CLOSED",
        );
        if (
          parsed.data.status.toUpperCase() === "CLOSED" &&
          rep &&
          (rep.report_en || rep.report_hi)
        ) {
          notifyCitizenOfResolutionReport({
            caseId: parsed.data.case_id,
            resolutionNotes: rep.resolution_notes ?? "",
            reportEn: rep.report_en ?? rep.report_hi ?? "",
            reportHi: rep.report_hi ?? rep.report_en ?? "",
            department: parsed.data.department ?? undefined,
            round: rep.round ?? cv?.round ?? 1,
            verificationStatus: cv?.status,
            reopenCount: cv?.reopen_count ?? 0,
            dmClosed,
          });
        }
        return parsed.data;
      }
      return null;
    } catch {
      return null;
    }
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
      owned.map(async ([, record]) => {
        const remoteId = record.detail.masterIncidentId ?? record.detail.trackingId;
        const remote = await this.fetchOfficialCase(remoteId, me.user_id, ctx.signal);
        if (remote) {
          syncOfficialCaseToPortalStore(remote);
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
    if (record?.ownerUserId === me.user_id) {
      matchedKey = trackingId;
    } else {
      record = undefined;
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
    const remote = await this.fetchOfficialCase(remoteId, me.user_id, ctx.signal);
    if (remote) {
      syncOfficialCaseToPortalStore(remote);
      return (
        store.tickets.get(matchedKey)?.detail ?? mergeOfficialCaseIntoTicket(record.detail, remote)
      );
    }

    return record.detail;
  }

  async closeTicket(accessToken: string, trackingId: string, ctx: BackendRequestContext): Promise<TicketDetail> {
    // getTicket checks ownership against the authenticated portal session.
    const ticket = await this.getTicket(accessToken, trackingId, ctx);
    const me = await this.mock.getMe(accessToken, ctx);
    const caseId = ticket.masterIncidentId ?? ticket.trackingId;
    if (caseId.startsWith("P0-")) {
      throw new AppError({ status: 409, code: "CONFLICT", messageKey: "complaints.closeEmergencyUnavailable" });
    }
    if (ticket.status === "closed") return ticket;

    let response: Response;
    try {
      response = await fetchWithTimeout(
        `${this.baseUrl}/api/v1/citizen/cases/${encodeURIComponent(caseId)}/resolution-feedback`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ decision: "SATISFIED", citizen_id: me.user_id, comment: "Citizen marked the issue resolved." }),
        },
        LOOKUP_TIMEOUT_MS,
        ctx.signal,
      );
    } catch {
      throw new AppError({ status: 503, code: "SERVER_ERROR", messageKey: "complaints.closeError" });
    }
    if (!response.ok) {
      if (response.status === 409 && (await response.json().catch(() => null))?.detail === "LINKED_REPORTS_OPEN") {
        throw new AppError({ status: 409, code: "LINKED_REPORTS_OPEN", messageKey: "complaints.linkedReportsOpen" });
      }
      throw new AppError({ status: response.status, code: "SERVER_ERROR", messageKey: "complaints.closeError" });
    }
    const result = z.object({ case: AgentOfficialCaseSchema }).parse(await response.json());
    if (result.case.status.toUpperCase() !== "CLOSED") {
      throw new AppError({ status: 502, code: "SERVER_ERROR", messageKey: "complaints.closeError" });
    }
    syncOfficialCaseToPortalStore(result.case);
    clearClosedCaseRequests(caseId);
    return this.getTicket(accessToken, trackingId, ctx);
  }

  listNotifications(
    accessToken: string,
    _ctx: BackendRequestContext,
  ): Promise<NotificationsListResponse> {
    return this.mockImpl.listNotifications(accessToken);
  }

  markNotificationsRead(
    accessToken: string,
    params: { notificationId?: string; conversationId?: string; all?: boolean },
    _ctx: BackendRequestContext,
  ): Promise<NotificationsListResponse> {
    return this.mockImpl.markNotificationsRead(accessToken, params);
  }
}
