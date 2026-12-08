import crypto from "node:crypto";
import { z } from "zod";
import {
  isMessagePartKind,
  type ChatMessage,
  type Dept,
  type Escalation,
  type Eta,
  type PortalNotification,
  type TicketDetail,
} from "@/core/api/schemas";
import { emitStoreSseEvent, getMockStore } from "./mock/db";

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

export const AgentFollowupAttachmentSchema = z
  .object({
    filename: z.string().optional(),
    media_type: z.string().optional(),
    mime_type: z.string().nullish(),
    file_path: z.string().nullish(),
    caption: z.string().nullish(),
  })
  .passthrough();

export const AgentCaseFollowupSchema = z
  .object({
    request_id: z.string(),
    case_id: z.string(),
    requested_by: z.string(),
    operator_id: z.string(),
    prompt: z.string(),
    prompt_hi: z.string().optional(),
    requested_items: z.array(z.string()).default([]),
    status: z.string(),
    citizen_reply_text: z.string().nullish(),
    citizen_attachments: z.array(AgentFollowupAttachmentSchema).default([]),
    created_at: z.string(),
    fulfilled_at: z.string().nullish(),
  })
  .passthrough();

export const AgentOfficialCaseSchema = z
  .object({
    case_id: z.string(),
    department: z.string().nullish(),
    service: z.string().nullish(),
    issue_summary: z.string().nullish(),
    urgency: z.union([z.string(), z.number()]).nullish(),
    urgency_score: z.number().nullish(),
    ranking_breakdown: z.record(z.string(),z.number()).optional(),
    base_urgency_score: z.number().nullish(),
    daily_urgency_escalation: z.boolean().nullish(),
    daily_urgency_increment: z.number().nullish(),
    escalation_reason: z.string().nullish(),
    days_unseen: z.number().nullish(),
    daily_urgency_added: z.number().nullish(),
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
    followups: z.array(AgentCaseFollowupSchema).nullish(),
    work_started_at: z.string().nullish(),
    created_at: z.string().nullish(),
    updated_at: z.string().nullish(),
    closed_at: z.string().nullish(),
    rank: z.number().int().positive().nullish(),
  })
  .passthrough();

export type AgentOfficialCase = z.infer<typeof AgentOfficialCaseSchema>;

export function hasDevanagari(text: string): boolean {
  return /[\u0900-\u097F]/.test(text);
}

export function stripDevanagari(text: string): string {
  return text.replace(/[\u0900-\u097F।]+/g, "").replace(/\s{2,}/g, " ").trim();
}

export function toHindiDeptLabel(englishDept: string): string {
  if (hasDevanagari(englishDept)) return englishDept;
  for (const [pattern, hiLabel] of DEPT_HI_KEYWORDS) {
    if (pattern.test(englishDept)) {
      return hiLabel;
    }
  }
  return englishDept;
}

export function formatDisplayLabel(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed.includes("_") || /\s/.test(trimmed)) return trimmed;
  return trimmed
    .split("_")
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(" ");
}

export function toDept(label: string): Dept {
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

export function buildEscalationLadder(escalationLevel: number, slaHours: number): Escalation {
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

export function normalizeTicketStatus(params: {
  rawStatus: string;
  escalationLevel: number;
  isP0: boolean;
  reopened: boolean;
}): string {
  const upper = params.rawStatus.toUpperCase();
  if (upper === "CLOSED" || upper === "RESOLVED") {
    return "closed";
  }
  if (upper === "REOPENED_L2" || upper === "ESCALATED_DM" || upper.includes("REOPEN")) {
    return "reopened_escalated";
  }
  if (upper === "IN_PROGRESS" || upper.includes("HITL") || upper.includes("REVIEW")) {
    return "under_review";
  }
  if (params.reopened || params.escalationLevel >= 2 || params.isP0) {
    return "reopened_escalated";
  }
  return "routed";
}

export function mergeOfficialCaseIntoTicket(
  existing: TicketDetail,
  remote: AgentOfficialCase,
): TicketDetail {
  const escalationLevel = remote.escalation_level ?? 0;
  const slaHours = remote.sla_hours ?? existing.eta?.value ?? 48;
  const remoteReporters = remote.unique_reporter_count ?? 1;
  const corroborating = remoteReporters > 1 ? remoteReporters - 1 : existing.corroboratingCitizens;
  const dept = remote.department ? toDept(remote.department) : existing.primaryDepartment;
  const upperRemote = remote.status.toUpperCase();
  const isReopened = Boolean(
    existing.reopened || upperRemote.includes("REOPEN") || upperRemote === "ESCALATED_DM",
  );
  const status = normalizeTicketStatus({
    rawStatus: remote.status,
    escalationLevel,
    isP0: escalationLevel >= 3,
    reopened: isReopened,
  });

  const remoteCv = remote.metadata?.citizen_verification as
    | { status?: string; reopen_count?: number }
    | undefined;
  let verificationState = existing.verificationState;
  const rawV = String(remoteCv?.status ?? "").toUpperCase();
  if (rawV === "DM_FINAL_CLOSED" || remote.metadata?.dm_closed) verificationState = "dm_closed";
  else if (rawV === "SATISFIED") verificationState = "satisfied";
  else if (rawV === "VERIFYING") verificationState = "verifying";
  else if (rawV === "ESCALATED_DM" || upperRemote === "ESCALATED_DM") verificationState = "escalated_dm";
  else if (rawV === "REOPENED" || upperRemote.includes("REOPEN")) verificationState = "reopened";
  else if (rawV === "PENDING" && upperRemote === "CLOSED") verificationState = "pending";

  const reopenLocked = Boolean(
    remote.metadata?.reopen_locked || remote.metadata?.dm_closed || existing.reopenLocked,
  );
  const reopenCount =
    typeof remoteCv?.reopen_count === "number" ? remoteCv.reopen_count : existing.reopenCount;

  const remoteRep = remote.metadata?.resolution_report as
    | { report_en?: string; report_hi?: string; generated_at?: string }
    | undefined;
  const resolutionReport =
    remoteRep && (remoteRep.report_en || remoteRep.report_hi)
      ? {
          en: remoteRep.report_en,
          hi: remoteRep.report_hi,
          generatedAt: remoteRep.generated_at,
        }
      : existing.resolutionReport;

  const timeline = [...existing.timeline];
  const updatedAt = remote.updated_at ?? new Date().toISOString();
  const lastEntry = timeline[timeline.length - 1];
  if (!lastEntry || lastEntry.status !== status) {
    const isActiveReview =
      upperRemote === "IN_PROGRESS" || upperRemote.includes("REVIEW") || upperRemote.includes("HITL");
    timeline.push({
      at: updatedAt,
      status,
      note: remote.assigned_queue
        ? isActiveReview
          ? `Under review by desk: ${remote.assigned_queue}`
          : `Queue: ${remote.assigned_queue}`
        : isActiveReview
          ? "Opened by official desk for review"
          : undefined,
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
    ...(verificationState ? { verificationState } : {}),
    ...(reopenLocked ? { reopenLocked: true } : {}),
    ...(reopenCount !== undefined ? { reopenCount } : {}),
    ...(resolutionReport ? { resolutionReport } : {}),
    timeline,
  };
}

/**
 * Syncs an official case's latest status and department across the citizen
 * portal's in-memory ticket store and chat receipt messages, notifying live SSE listeners.
 */
export function syncOfficialCaseToPortalStore(remote: AgentOfficialCase): void {
  const store = getMockStore();
  const caseId = remote.case_id;
  const escalationLevel = remote.escalation_level ?? 0;
  const dept = remote.department ? toDept(remote.department) : undefined;
  const normalizedStatus = normalizeTicketStatus({
    rawStatus: remote.status,
    escalationLevel,
    isP0: escalationLevel >= 3,
    reopened: remote.status.toUpperCase().includes("REOPEN"),
  });

  for (const [key, record] of store.tickets.entries()) {
    if (record.detail.trackingId === caseId || record.detail.masterIncidentId === caseId) {
      const merged = mergeOfficialCaseIntoTicket(record.detail, remote);
      store.tickets.set(key, { ownerUserId: record.ownerUserId, detail: merged });
    }
  }

  for (const [convId, thread] of store.messages.entries()) {
    for (const msg of thread) {
      let msgChanged = false;
      const updatedParts = msg.parts.map((part) => {
        if (
          part.kind === "ticket_receipt" &&
          (part.trackingId === caseId || part.masterIncidentId === caseId)
        ) {
          if (part.status !== normalizedStatus) {
            msgChanged = true;
            return {
              ...part,
              status: normalizedStatus,
              ...(dept ? { primaryDepartment: dept } : {}),
            };
          }
        }
        return part;
      });
      if (msgChanged) {
        msg.parts = updatedParts;
        const conv = store.conversations.get(convId);
        if (conv) {
          conv.summary.updated_at = new Date().toISOString();
        }
        emitStoreSseEvent(convId, {
          type: "message",
          id: `evt_${crypto.randomUUID().slice(0, 8)}`,
          message: msg,
        });
      }
    }
  }
}

/** Resolve obsolete requests for the closed case without changing other cases in a conversation. */
export function clearClosedCaseRequests(caseId: string): void {
  const store = getMockStore();
  for (const [conversationId, messages] of store.messages) {
    const resolved = new Set<string>();
    for (const message of messages) {
      let changed = false;
      for (const part of message.parts) {
        if (isMessagePartKind(part, "clarifier") && !part.answered &&
          (part.caseId === caseId || part.interruptId.startsWith(`followup_${caseId}_`) || part.interruptId.startsWith(`res_feedback_${caseId}_`))) {
          part.answered = true;
          resolved.add(part.interruptId);
          const interrupt = store.interrupts.get(part.interruptId);
          if (interrupt) {
            interrupt.resolved = true;
            interrupt.resolvedAt = new Date().toISOString();
          }
          changed = true;
        }
      }
      if (changed) emitStoreSseEvent(conversationId, { type: "message", id: `evt_${crypto.randomUUID().slice(0, 8)}`, message });
    }
    const conversation = store.conversations.get(conversationId);
    if (conversation?.summary.pending_interrupt_id && resolved.has(conversation.summary.pending_interrupt_id)) {
      conversation.summary.pending_interrupt_id = undefined;
      conversation.summary.updated_at = new Date().toISOString();
    }
  }
  for (const notifications of store.notifications.values()) {
    for (const notification of notifications) {
      if (notification.tracking_id === caseId) notification.read = true;
    }
  }
}

/**
 * Unlocks/re-opens every citizen conversation linked to `caseId` by injecting an
 * unanswered agent clarifier demanding the requested details/documents and creating
 * a persistent citizen notification.
 */
export function reopenCitizenChatForInfoRequest(params: {
  caseId: string;
  requestId: string;
  requestedBy: "official" | "agent";
  promptEn: string;
  promptHi?: string;
  requestedItems?: string[];
}): { unlockedConversations: string[]; createdNotifications: PortalNotification[] } {
  const store = getMockStore();
  const nowIso = new Date().toISOString();
  const promptEn = params.promptEn.trim();
  const promptHi = (params.promptHi ?? "").trim() || promptEn;
  const interruptId = `followup_${params.caseId}_${params.requestId}`;
  const slot =
    params.requestedItems && params.requestedItems.length > 0
      ? params.requestedItems.join(", ")
      : "followup_info";

  const targetConvs = new Map<string, string>();
  for (const entry of store.tickets.values()) {
    if (
      (entry.detail.trackingId === params.caseId || entry.detail.masterIncidentId === params.caseId) &&
      entry.detail.conversationId
    ) {
      targetConvs.set(entry.detail.conversationId, entry.ownerUserId);
    }
  }

  for (const [convId, thread] of store.messages.entries()) {
    if (targetConvs.has(convId)) continue;
    const hasReceipt = thread.some((msg) =>
      msg.parts.some(
        (p) =>
          p.kind === "ticket_receipt" &&
          (p.trackingId === params.caseId || p.masterIncidentId === params.caseId),
      ),
    );
    if (hasReceipt) {
      const convRecord = store.conversations.get(convId);
      if (convRecord) targetConvs.set(convId, convRecord.ownerUserId);
    }
  }

  const unlockedConversations: string[] = [];
  const createdNotifications: PortalNotification[] = [];

  for (const [convId, ownerUserId] of targetConvs.entries()) {
    const thread = store.messages.get(convId) ?? [];
    const alreadyExists = thread.some((msg) =>
      msg.parts.some((p) => p.kind === "clarifier" && p.interruptId === interruptId),
    );
    if (!alreadyExists) {
      for (const msg of thread) {
        for (const p of msg.parts) {
          if (isMessagePartKind(p, "clarifier") && !p.answered && p.interruptId.startsWith("followup_")) {
            p.answered = true;
          }
        }
      }
      const demandMessage: ChatMessage = {
        id: `msg_${crypto.randomUUID().slice(0, 10)}`,
        conversation_id: convId,
        role: "agent",
        created_at: nowIso,
        status: "delivered",
        parts: [
          {
            kind: "clarifier",
            interruptId,
            slot,
            question: promptEn,
            question_i18n: { en: promptEn, hi: promptHi },
            requestedBy: params.requestedBy,
            caseId: params.caseId,
            answered: false,
          },
        ],
      };
      thread.push(demandMessage);
      store.messages.set(convId, thread);

      const convRecord = store.conversations.get(convId);
      if (convRecord) {
        convRecord.summary.pending_interrupt_id = interruptId;
        convRecord.summary.updated_at = nowIso;
        convRecord.summary.last_message_preview = promptEn.slice(0, 60);
      }

      emitStoreSseEvent(convId, {
        type: "message",
        id: `evt_${crypto.randomUUID().slice(0, 8)}`,
        message: demandMessage,
      });
    }
    unlockedConversations.push(convId);

    const userNotifs = store.notifications.get(ownerUserId) ?? [];
    const hasNotif = userNotifs.some((n) => n.request_id === params.requestId && n.conversation_id === convId);
    if (!hasNotif) {
      const titleEn =
        params.requestedBy === "official"
          ? `Official requested details for ${params.caseId}`
          : `Agent needs more info for ${params.caseId}`;
      const titleHi =
        params.requestedBy === "official"
          ? `अधिकारी ने शिकायत ${params.caseId} के लिए विवरण माँगा है`
          : `एजेंट को शिकायत ${params.caseId} के लिए अतिरिक्त जानकारी चाहिए`;
      const notif: PortalNotification = {
        id: `notif_${crypto.randomUUID().slice(0, 10)}`,
        conversation_id: convId,
        tracking_id: params.caseId,
        request_id: params.requestId,
        requested_by: params.requestedBy,
        title: titleEn,
        title_i18n: { en: titleEn, hi: titleHi },
        message: promptEn,
        message_i18n: { en: promptEn, hi: promptHi },
        read: false,
        created_at: nowIso,
      };
      userNotifs.unshift(notif);
      store.notifications.set(ownerUserId, userNotifs);
      createdNotifications.push(notif);
    }
  }

  return { unlockedConversations, createdNotifications };
}

export function markNotificationsForCaseRead(userId: string, caseId: string): void {
  const store = getMockStore();
  const list = store.notifications.get(userId);
  if (!list) return;
  for (const item of list) {
    if (item.tracking_id === caseId) {
      item.read = true;
    }
  }
}

export const RESOLUTION_REPLY_OPTIONS = {
  satisfied: {
    en: "Satisfied with Resolution",
    hi: "समाधान से संतुष्ट हूँ",
  },
  needsTime: {
    en: "Need Time to Verify Work",
    hi: "जांच के लिए समय चाहिए",
  },
  reopen: {
    en: "Not Satisfied — Reopen Case",
    hi: "असंतुष्ट — शिकायत पुनः खोलें",
  },
} as const;

export type ResolutionDecision = "SATISFIED" | "REOPEN" | "NEEDS_TIME";

export function buildResolutionFeedbackClarifier(params: {
  caseId: string;
  interruptId: string;
  deferred?: boolean;
  reopenCount?: number;
}): Extract<ChatMessage["parts"][number], { kind: "clarifier" }> {
  const secondWarningEn =
    !params.deferred && (params.reopenCount ?? 0) >= 1
      ? " Note: This is the official's second closure — if you remain unsatisfied and reopen again, the case will escalate directly to the District Magistrate (DM)."
      : "";
  const secondWarningHi =
    !params.deferred && (params.reopenCount ?? 0) >= 1
      ? " (नोट: यह अधिकारी द्वारा दूसरी बार निस्तारण है — यदि आप फिर असंतुष्ट हैं और पुनः खोलते हैं, तो मामला सीधे जिलाधिकारी (DM) को भेजा जाएगा।)"
      : "";
  const questionEn = params.deferred
    ? `When you finish verifying complaint ${params.caseId} yourself on-site, please confirm whether you are satisfied or want to reopen the case:`
    : `Have you verified the resolved work for complaint ${params.caseId}? Let us know whether you are satisfied with the resolution, want to reopen the complaint, or need time to verify the work yourself before giving your feedback.${secondWarningEn}`;
  const questionHi = params.deferred
    ? `जब आप शिकायत ${params.caseId} के कार्य की स्वयं जांच पूरी कर लें, तो कृपया बताएं कि आप संतुष्ट हैं या मामला पुनः खोलना चाहते हैं:`
    : `क्या आपने शिकायत ${params.caseId} के समाधान कार्य की जांच कर ली है? कृपया बताएं कि आप समाधान से संतुष्ट हैं, शिकायत को पुनः खोलना चाहते हैं, या अपनी प्रतिक्रिया देने से पहले स्वयं जांच के लिए समय चाहते हैं।${secondWarningHi}`;

  const quickRepliesEn = params.deferred
    ? [RESOLUTION_REPLY_OPTIONS.satisfied.en, RESOLUTION_REPLY_OPTIONS.reopen.en]
    : [
        RESOLUTION_REPLY_OPTIONS.satisfied.en,
        RESOLUTION_REPLY_OPTIONS.needsTime.en,
        RESOLUTION_REPLY_OPTIONS.reopen.en,
      ];
  const quickRepliesHi = params.deferred
    ? [RESOLUTION_REPLY_OPTIONS.satisfied.hi, RESOLUTION_REPLY_OPTIONS.reopen.hi]
    : [
        RESOLUTION_REPLY_OPTIONS.satisfied.hi,
        RESOLUTION_REPLY_OPTIONS.needsTime.hi,
        RESOLUTION_REPLY_OPTIONS.reopen.hi,
      ];

  return {
    kind: "clarifier",
    interruptId: params.interruptId,
    slot: "resolution_feedback",
    requestedBy: "resolution",
    caseId: params.caseId,
    question: questionEn,
    question_i18n: { en: questionEn, hi: questionHi },
    quickReplies: quickRepliesEn,
    quickReplies_i18n: { en: quickRepliesEn, hi: quickRepliesHi },
    answered: false,
  };
}

/**
 * Classifies a citizen's button tap or free-text reply on a post-resolution verification check.
 */
export function classifyResolutionDecision(rawText: string): {
  decision: ResolutionDecision | "AMBIGUOUS";
  comment?: string;
} {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { decision: "AMBIGUOUS" };
  }

  let comment: string | undefined;
  let core = trimmed;
  const colonIdx = trimmed.indexOf(":");
  if (colonIdx > 0) {
    const prefix = trimmed.slice(0, colonIdx).trim();
    const suffix = trimmed.slice(colonIdx + 1).trim();
    if (
      prefix === RESOLUTION_REPLY_OPTIONS.satisfied.en ||
      prefix === RESOLUTION_REPLY_OPTIONS.satisfied.hi ||
      prefix === RESOLUTION_REPLY_OPTIONS.needsTime.en ||
      prefix === RESOLUTION_REPLY_OPTIONS.needsTime.hi ||
      prefix === RESOLUTION_REPLY_OPTIONS.reopen.en ||
      prefix === RESOLUTION_REPLY_OPTIONS.reopen.hi
    ) {
      core = prefix;
      comment = suffix || undefined;
    }
  }

  if (
    core === RESOLUTION_REPLY_OPTIONS.reopen.en ||
    core === RESOLUTION_REPLY_OPTIONS.reopen.hi ||
    /not\s+satisfied|unsatisfied|re[-\s]?open|असंतुष्ट|पुनः\s*खोल|फिर\s*से\s*खोल|नहीं\s*(हुआ|सुधरा|बना)|still\s+(broken|leaking|open|pending|blocked|dirty|damaged)|incomplete|dubara|phir\s*se|nahi\s*hua/i.test(
      trimmed,
    )
  ) {
    return { decision: "REOPEN", comment: comment ?? (core === trimmed ? undefined : trimmed) ?? (core !== RESOLUTION_REPLY_OPTIONS.reopen.en && core !== RESOLUTION_REPLY_OPTIONS.reopen.hi ? trimmed : undefined) };
  }

  if (
    core === RESOLUTION_REPLY_OPTIONS.needsTime.en ||
    core === RESOLUTION_REPLY_OPTIONS.needsTime.hi ||
    /need\s*time|verify\s*(work|myself|first|later)|time\s*to\s*(check|verify|inspect)|check\s*later|tomorrow|कल|जांच\s*के\s*लिए\s*समय|समय\s*चाहिए|खुद\s*देख|स्वयं\s*जांच|बाद\s*में\s*बताऊं|dekh\s*ke|waqt|samay/i.test(
      trimmed,
    )
  ) {
    return { decision: "NEEDS_TIME", comment: comment ?? (core !== RESOLUTION_REPLY_OPTIONS.needsTime.en && core !== RESOLUTION_REPLY_OPTIONS.needsTime.hi ? trimmed : undefined) };
  }

  if (
    core === RESOLUTION_REPLY_OPTIONS.satisfied.en ||
    core === RESOLUTION_REPLY_OPTIONS.satisfied.hi ||
    /\bsatisfied\b|happy\s+with|well\s+done|resolved\s+well|fixed\s+now|yes\s*(thank|fixed|done|ok)|संतुष्ट|ठीक\s*हो\s*गया|धन्यवाद|सही\s*है|बढ़िया|काम\s*हो\s*गया/i.test(
      trimmed,
    )
  ) {
    return { decision: "SATISFIED", comment: comment ?? (core !== RESOLUTION_REPLY_OPTIONS.satisfied.en && core !== RESOLUTION_REPLY_OPTIONS.satisfied.hi ? trimmed : undefined) };
  }

  return { decision: "AMBIGUOUS", comment: trimmed };
}

/**
 * Delivers the AI-generated Complaint Resolution Report + closure notification +
 * post-resolution satisfaction/reopen/verify-time prompt to linked citizen chats.
 */
export function notifyCitizenOfResolutionReport(params: {
  caseId: string;
  resolutionNotes: string;
  reportEn: string;
  reportHi: string;
  department?: string;
  round?: number;
  verificationStatus?: string;
  reopenCount?: number;
  dmClosed?: boolean;
}): void {
  const store = getMockStore();
  const nowIso = new Date().toISOString();
  const reportEn = params.reportEn.trim();
  const reportHi = params.reportHi.trim() || reportEn;
  const round = Math.max(1, params.round ?? 1);
  const msgId = round > 1 ? `msg_res_${params.caseId}_r${round}` : `msg_res_${params.caseId}`;
  const reqId = round > 1 ? `RES-${params.caseId}-R${round}` : `RES-${params.caseId}`;
  const feedbackInterruptId = `res_feedback_${params.caseId}_r${round}`;
  const vUpper = String(params.verificationStatus ?? "").toUpperCase();
  const isDmFinal = Boolean(params.dmClosed || vUpper === "DM_FINAL_CLOSED");

  const targetConvs = new Map<string, string>();
  for (const [key, entry] of store.tickets.entries()) {
    if (entry.detail.trackingId === params.caseId || entry.detail.masterIncidentId === params.caseId) {
      if (entry.detail.conversationId) {
        targetConvs.set(entry.detail.conversationId, entry.ownerUserId);
      }
      const nextTimeline = [...entry.detail.timeline];
      const alreadyHasReport = nextTimeline.some(
        (t) => t.status === "closed" && t.note === reportEn,
      );
      if (!alreadyHasReport) {
        nextTimeline.push({
          at: nowIso,
          status: "closed",
          note: reportEn,
        });
      }
      const nextVState = isDmFinal
        ? "dm_closed"
        : vUpper === "SATISFIED"
          ? "satisfied"
          : vUpper === "VERIFYING"
            ? "verifying"
            : vUpper === "ESCALATED_DM"
              ? "escalated_dm"
              : vUpper === "REOPENED"
                ? "reopened"
                : "pending";
      store.tickets.set(key, {
        ownerUserId: entry.ownerUserId,
        detail: {
          ...entry.detail,
          status: "closed",
          summary: entry.detail.summary ?? reportEn,
          verificationState: nextVState,
          ...(isDmFinal ? { reopenLocked: true } : {}),
          ...(params.reopenCount !== undefined ? { reopenCount: params.reopenCount } : {}),
          resolutionReport: {
            en: reportEn,
            hi: reportHi,
            generatedAt: nowIso,
          },
          timeline: nextTimeline,
        },
      });
    }
  }

  for (const [convId, thread] of store.messages.entries()) {
    if (targetConvs.has(convId)) continue;
    const hasReceipt = thread.some((msg) =>
      msg.parts.some(
        (p) =>
          p.kind === "ticket_receipt" &&
          (p.trackingId === params.caseId || p.masterIncidentId === params.caseId),
      ),
    );
    if (hasReceipt) {
      const convRecord = store.conversations.get(convId);
      if (convRecord) targetConvs.set(convId, convRecord.ownerUserId);
    }
  }

  for (const [convId, ownerUserId] of targetConvs.entries()) {
    const thread = store.messages.get(convId) ?? [];
    if (!thread.some((m) => m.id === msgId)) {
      // Close out any older round's resolution feedback card
      for (const existingMsg of thread) {
        for (const p of existingMsg.parts) {
          if (
            isMessagePartKind(p, "clarifier") &&
            p.interruptId.startsWith(`res_feedback_${params.caseId}`)
          ) {
            p.answered = true;
          }
        }
      }

      const enHeader = isDmFinal
        ? `Final Resolution by District Magistrate (DM) — Complaint ${params.caseId} (Permanently Closed · Cannot Be Reopened):\n${reportEn}`
        : `Complaint ${params.caseId} Resolved — Resolution Report:\n${reportEn}`;
      const hiHeader = isDmFinal
        ? `जिलाधिकारी (DM) द्वारा अंतिम निस्तारण — शिकायत ${params.caseId} (स्थायी रूप से बंद · पुनः नहीं खोली जा सकती):\n${reportHi}`
        : `शिकायत ${params.caseId} का निस्तारण हो गया है — समाधान रिपोर्ट:\n${reportHi}`;
      const shouldAskFeedback =
        !isDmFinal &&
        (!params.verificationStatus || vUpper === "PENDING");

      const parts: ChatMessage["parts"] = [
        {
          kind: "text",
          text: enHeader,
          text_i18n: { en: enHeader, hi: hiHeader },
        },
        {
          kind: "status_update",
          trackingId: params.caseId,
          from: isDmFinal ? "reopened_escalated" : "under_review",
          to: "closed",
          note: reportEn,
          note_i18n: { en: reportEn, hi: reportHi },
        },
      ];
      if (shouldAskFeedback) {
        parts.push(
          buildResolutionFeedbackClarifier({
            caseId: params.caseId,
            interruptId: feedbackInterruptId,
            reopenCount: params.reopenCount,
          }),
        );
      }

      const reportMessage: ChatMessage = {
        id: msgId,
        conversation_id: convId,
        role: "agent",
        created_at: nowIso,
        status: "delivered",
        parts,
      };

      thread.push(reportMessage);
      store.messages.set(convId, thread);

      const convRecord = store.conversations.get(convId);
      if (convRecord) {
        convRecord.summary.updated_at = nowIso;
        convRecord.summary.last_message_preview = isDmFinal
          ? `${params.caseId} · DM Final Closed`
          : shouldAskFeedback
            ? `${params.caseId} · Confirm resolution`
            : `${params.caseId} · Resolved`;
        convRecord.summary.pending_interrupt_id = shouldAskFeedback
          ? feedbackInterruptId
          : undefined;
      }

      emitStoreSseEvent(convId, {
        type: "message",
        id: `evt_${crypto.randomUUID().slice(0, 8)}`,
        message: reportMessage,
      });
    }

    const userNotifs = store.notifications.get(ownerUserId) ?? [];
    if (!userNotifs.some((n) => n.request_id === reqId && n.conversation_id === convId)) {
      const titleEn = isDmFinal
        ? `DM Final Decision: Complaint ${params.caseId} Permanently Closed`
        : `Complaint ${params.caseId} Resolved — Report Ready (Confirm Resolution)`;
      const titleHi = isDmFinal
        ? `जिलाधिकारी (DM) अंतिम निर्णय: शिकायत ${params.caseId} स्थायी रूप से बंद`
        : `शिकायत ${params.caseId} निस्तारित — रिपोर्ट उपलब्ध (कृपया पुष्टि करें)`;
      const msgEn = isDmFinal
        ? `${reportEn} — Closed permanently by the District Magistrate (DM).`
        : `${reportEn} — Please confirm whether you are satisfied, need time to verify the work, or want to reopen the case.`;
      const msgHi = isDmFinal
        ? `${reportHi} — जिलाधिकारी (DM) द्वारा स्थायी रूप से बंद किया गया।`
        : `${reportHi} — कृपया बताएं कि आप संतुष्ट हैं, कार्य जांचने के लिए समय चाहते हैं, या शिकायत पुनः खोलना चाहते हैं।`;
      userNotifs.unshift({
        id: `notif_${crypto.randomUUID().slice(0, 10)}`,
        conversation_id: convId,
        tracking_id: params.caseId,
        request_id: reqId,
        requested_by: "resolution",
        title: titleEn,
        title_i18n: { en: titleEn, hi: titleHi },
        message: msgEn,
        message_i18n: { en: msgEn, hi: msgHi },
        read: false,
        created_at: nowIso,
      });
      store.notifications.set(ownerUserId, userNotifs);
    }
  }
}

/**
 * Applies a citizen post-resolution decision (SATISFIED / NEEDS_TIME / REOPEN)
 * consistently to in-memory ticket state, conversation clarifiers, notifications,
 * and returns the localized agent reply message (plus emits SSE).
 */
export function applyCitizenResolutionDecisionToStore(params: {
  userId: string;
  conversationId: string;
  caseId: string;
  decision: ResolutionDecision | "AMBIGUOUS";
  comment?: string;
  locale?: string;
  escalatedToDm?: boolean;
  routedToOperator?: string;
  urgency?: string;
  urgencyScore?: number;
  blockedByDmLock?: boolean;
}): ChatMessage {
  const store = getMockStore();
  const nowIso = new Date().toISOString();
  const thread = store.messages.get(params.conversationId) ?? [];
  const convRecord = store.conversations.get(params.conversationId);

  if (params.decision === "AMBIGUOUS") {
    const retryId = `res_feedback_${params.caseId}_retry_${crypto.randomUUID().slice(0, 6)}`;
    const clarifier = buildResolutionFeedbackClarifier({
      caseId: params.caseId,
      interruptId: retryId,
    });
    const clarifyEn = `Please select one of the options below for complaint ${params.caseId}: confirm you are Satisfied, let us know you Need Time to Verify the work yourself, or click Reopen Case if the issue remains.`;
    const clarifyHi = `कृपया शिकायत ${params.caseId} के लिए नीचे दिए विकल्पों में से एक चुनें: 'समाधान से संतुष्ट हूँ', 'जांच के लिए समय चाहिए', या 'असंतुष्ट — शिकायत पुनः खोलें'।`;
    const msg: ChatMessage = {
      id: `msg_${crypto.randomUUID().slice(0, 10)}`,
      conversation_id: params.conversationId,
      role: "agent",
      created_at: nowIso,
      status: "delivered",
      parts: [
        {
          kind: "text",
          text: clarifyEn,
          text_i18n: { en: clarifyEn, hi: clarifyHi },
          ...(params.locale ? { lang: params.locale } : {}),
        },
        clarifier,
      ],
    };
    thread.push(msg);
    store.messages.set(params.conversationId, thread);
    if (convRecord) {
      convRecord.summary.pending_interrupt_id = retryId;
      convRecord.summary.updated_at = nowIso;
    }
    emitStoreSseEvent(params.conversationId, {
      type: "message",
      id: `evt_${crypto.randomUUID().slice(0, 8)}`,
      message: msg,
    });
    return msg;
  }

  for (const m of thread) {
    for (const p of m.parts) {
      if (
        isMessagePartKind(p, "clarifier") &&
        p.interruptId.startsWith(`res_feedback_${params.caseId}`)
      ) {
        p.answered = true;
      }
    }
  }
  markNotificationsForCaseRead(params.userId, params.caseId);

  if (params.blockedByDmLock) {
    const enLocked = `Complaint ${params.caseId} was resolved and permanently closed by the District Magistrate (DM). It cannot be reopened again.`;
    const hiLocked = `शिकायत ${params.caseId} को जिलाधिकारी (DM) द्वारा निस्तारित कर स्थायी रूप से बंद कर दिया गया है। इसे अब पुनः नहीं खोला जा सकता।`;
    const msg: ChatMessage = {
      id: `msg_${crypto.randomUUID().slice(0, 10)}`,
      conversation_id: params.conversationId,
      role: "agent",
      created_at: nowIso,
      status: "delivered",
      parts: [
        {
          kind: "text",
          text: enLocked,
          text_i18n: { en: enLocked, hi: hiLocked },
          ...(params.locale ? { lang: params.locale } : {}),
        },
      ],
    };
    thread.push(msg);
    store.messages.set(params.conversationId, thread);
    if (convRecord) {
      convRecord.summary.pending_interrupt_id = undefined;
      convRecord.summary.updated_at = nowIso;
    }
    emitStoreSseEvent(params.conversationId, {
      type: "message",
      id: `evt_${crypto.randomUUID().slice(0, 8)}`,
      message: msg,
    });
    return msg;
  }

  if (params.decision === "NEEDS_TIME") {
    for (const [key, entry] of store.tickets.entries()) {
      if (entry.detail.trackingId === params.caseId || entry.detail.masterIncidentId === params.caseId) {
        store.tickets.set(key, {
          ownerUserId: entry.ownerUserId,
          detail: {
            ...entry.detail,
            verificationState: "verifying",
            timeline: [
              ...entry.detail.timeline,
              {
                at: nowIso,
                status: entry.detail.status,
                note: params.comment
                  ? `Citizen requested time to verify work: ${params.comment}`
                  : "Citizen requested time to self-verify resolution work",
              },
            ],
          },
        });
      }
    }

    const deferredInterruptId = `res_feedback_${params.caseId}_deferred_${crypto.randomUUID().slice(0, 6)}`;
    const enText = `Understood! Take your time to inspect and verify the resolution work for complaint ${params.caseId} yourself. Whenever you are ready to give your final verdict, choose Satisfied or Reopen below.`;
    const hiText = `बिल्कुल ठीक है! आप शिकायत ${params.caseId} के समाधान कार्य की स्वयं जांच करने के लिए समय ले सकते हैं। जांच पूरी होने के बाद जब भी तैयार हों, नीचे से 'संतुष्ट हूँ' या 'शिकायत पुनः खोलें' चुनें।`;

    const msg: ChatMessage = {
      id: `msg_${crypto.randomUUID().slice(0, 10)}`,
      conversation_id: params.conversationId,
      role: "agent",
      created_at: nowIso,
      status: "delivered",
      parts: [
        {
          kind: "text",
          text: enText,
          text_i18n: { en: enText, hi: hiText },
          ...(params.locale ? { lang: params.locale } : {}),
        },
        buildResolutionFeedbackClarifier({
          caseId: params.caseId,
          interruptId: deferredInterruptId,
          deferred: true,
        }),
      ],
    };
    thread.push(msg);
    store.messages.set(params.conversationId, thread);
    if (convRecord) {
      convRecord.summary.pending_interrupt_id = deferredInterruptId;
      convRecord.summary.updated_at = nowIso;
      convRecord.summary.last_message_preview = `${params.caseId} · Self-verification in progress`;
    }
    emitStoreSseEvent(params.conversationId, {
      type: "message",
      id: `evt_${crypto.randomUUID().slice(0, 8)}`,
      message: msg,
    });
    return msg;
  }

  if (params.decision === "REOPEN") {
    const isDmEsc = Boolean(params.escalatedToDm);
    for (const [key, entry] of store.tickets.entries()) {
      if (entry.detail.trackingId === params.caseId || entry.detail.masterIncidentId === params.caseId) {
        store.tickets.set(key, {
          ownerUserId: entry.ownerUserId,
          detail: {
            ...entry.detail,
            status: "reopened_escalated",
            reopened: true,
            verificationState: isDmEsc ? "escalated_dm" : "reopened",
            timeline: [
              ...entry.detail.timeline,
              {
                at: nowIso,
                status: "reopened_escalated",
                note: isDmEsc
                  ? `Escalated to District Magistrate (DM) after 2nd negative review${params.comment ? `: ${params.comment}` : ""}`
                  : params.comment
                    ? `Reopened to ${params.routedToOperator ?? "resolving official"}: ${params.comment}`
                    : `Reopened with higher urgency to ${params.routedToOperator ?? "resolving official"}`,
              },
            ],
          },
        });
      }
    }

    for (const m of thread) {
      let receiptChanged = false;
      m.parts = m.parts.map((part) => {
        if (
          part.kind === "ticket_receipt" &&
          (part.trackingId === params.caseId || part.masterIncidentId === params.caseId)
        ) {
          receiptChanged = true;
          return { ...part, status: "reopened_escalated" };
        }
        return part;
      });
      if (receiptChanged) {
        emitStoreSseEvent(params.conversationId, {
          type: "message",
          id: `evt_${crypto.randomUUID().slice(0, 8)}`,
          message: m,
        });
      }
    }

    const reasonEn = params.comment ? ` Noted reason: "${params.comment}".` : "";
    const reasonHi = params.comment ? ` दर्ज कारण: "${params.comment}"।` : "";
    const urgText = params.urgency
      ? `${params.urgency}${params.urgencyScore !== undefined ? ` · ${params.urgencyScore}/100` : ""}`
      : "higher priority";
    const enText = isDmEsc
      ? `Because you remain unsatisfied after the official's 2nd closure, complaint ${params.caseId} has been escalated to the District Magistrate (DM) at highest urgency (${urgText}) for direct action.${reasonEn}`
      : `Complaint ${params.caseId} has been reopened with higher urgency (${urgText}) and routed directly back to the resolving official desk (${params.routedToOperator ?? "assigned officer"}) so they see your negative feedback and fix the issue.${reasonEn}`;
    const hiText = isDmEsc
      ? `चूंकि दूसरी बार निस्तारण के बाद भी आप संतुष्ट नहीं हैं, शिकायत ${params.caseId} को उच्चतम प्राथमिकता (${urgText}) पर सीधे जिलाधिकारी (DM) को कार्रवाई के लिए भेज दिया गया है।${reasonHi}`
      : `शिकायत ${params.caseId} को बढ़ी हुई प्राथमिकता (${urgText}) के साथ पुनः खोल दिया गया है और वापस उसी निस्तारण करने वाले अधिकारी (${params.routedToOperator ?? "संबंधित अधिकारी"}) को भेज दिया गया है।${reasonHi}`;
    const noteEn = isDmEsc
      ? `Escalated to DM after 2nd rejection${params.comment ? `: ${params.comment}` : ""}`
      : params.comment
        ? `Reopened to resolving official: ${params.comment}`
        : "Reopened to resolving official with higher urgency";
    const noteHi = isDmEsc
      ? `दूसरी बार असंतुष्टि पर जिलाधिकारी (DM) को भेजा गया${params.comment ? `: ${params.comment}` : ""}`
      : params.comment
        ? `अधिकारी को पुनः भेजा गया: ${params.comment}`
        : "उच्च प्राथमिकता के साथ संबंधित अधिकारी को पुनः भेजा गया";

    const msg: ChatMessage = {
      id: `msg_${crypto.randomUUID().slice(0, 10)}`,
      conversation_id: params.conversationId,
      role: "agent",
      created_at: nowIso,
      status: "delivered",
      parts: [
        {
          kind: "text",
          text: enText,
          text_i18n: { en: enText, hi: hiText },
          ...(params.locale ? { lang: params.locale } : {}),
        },
        {
          kind: "status_update",
          trackingId: params.caseId,
          from: "closed",
          to: "reopened_escalated",
          escalated: true,
          note: noteEn,
          note_i18n: { en: noteEn, hi: noteHi },
        },
      ],
    };
    thread.push(msg);
    store.messages.set(params.conversationId, thread);
    if (convRecord) {
      convRecord.summary.pending_interrupt_id = undefined;
      convRecord.summary.updated_at = nowIso;
      convRecord.summary.last_message_preview = isDmEsc
        ? `${params.caseId} · Escalated to DM`
        : `${params.caseId} · Reopened (${urgText})`;
    }
    emitStoreSseEvent(params.conversationId, {
      type: "message",
      id: `evt_${crypto.randomUUID().slice(0, 8)}`,
      message: msg,
    });
    return msg;
  }

  // SATISFIED
  for (const [key, entry] of store.tickets.entries()) {
    if (entry.detail.trackingId === params.caseId || entry.detail.masterIncidentId === params.caseId) {
      store.tickets.set(key, {
        ownerUserId: entry.ownerUserId,
        detail: {
          ...entry.detail,
          status: "closed",
          verificationState: "satisfied",
          timeline: [
            ...entry.detail.timeline,
            {
              at: nowIso,
              status: "closed",
              note: params.comment
                ? `Citizen verified & satisfied: ${params.comment}`
                : "Citizen confirmed satisfaction with resolution",
            },
          ],
        },
      });
    }
  }

  const enText = `Thank you for your confirmation! Complaint ${params.caseId} is marked Verified & Closed by Citizen. We are glad the issue was resolved to your satisfaction.`;
  const hiText = `पुष्टि करने के लिए धन्यवाद! शिकायत ${params.caseId} को अब 'नागरिक द्वारा सत्यापित व बंद' के रूप में दर्ज कर लिया गया है। हमें खुशी है कि आपकी समस्या का संतोषजनक समाधान हुआ।`;

  const msg: ChatMessage = {
    id: `msg_${crypto.randomUUID().slice(0, 10)}`,
    conversation_id: params.conversationId,
    role: "agent",
    created_at: nowIso,
    status: "delivered",
    parts: [
      {
        kind: "text",
        text: enText,
        text_i18n: { en: enText, hi: hiText },
        ...(params.locale ? { lang: params.locale } : {}),
      },
    ],
  };
  thread.push(msg);
  store.messages.set(params.conversationId, thread);
  if (convRecord) {
    convRecord.summary.pending_interrupt_id = undefined;
    convRecord.summary.updated_at = nowIso;
    convRecord.summary.last_message_preview = `${params.caseId} · Verified & Closed`;
  }
  emitStoreSseEvent(params.conversationId, {
    type: "message",
    id: `evt_${crypto.randomUUID().slice(0, 8)}`,
    message: msg,
  });
  return msg;
}
