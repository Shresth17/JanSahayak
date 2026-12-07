import crypto from "node:crypto";
import { z } from "zod";
import type { Dept, Escalation, Eta, TicketDetail } from "@/core/api/schemas";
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

export const AgentOfficialCaseSchema = z
  .object({
    case_id: z.string(),
    department: z.string().nullish(),
    service: z.string().nullish(),
    issue_summary: z.string().nullish(),
    urgency: z.union([z.string(), z.number()]).nullish(),
    urgency_score: z.number().nullish(),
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
  if (upper === "REOPENED_L2" || upper.includes("REOPEN")) {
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
  const isReopened = Boolean(existing.reopened || upperRemote.includes("REOPEN"));
  const status = normalizeTicketStatus({
    rawStatus: remote.status,
    escalationLevel,
    isP0: escalationLevel >= 3,
    reopened: isReopened,
  });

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
