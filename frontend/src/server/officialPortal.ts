import crypto from "node:crypto";
import { z } from "zod";
import { AppError } from "@/core/api/errors";
import { evaluateDemoGuard } from "@/core/config/env";
import { emitStoreSseEvent, getMockStore } from "./mock/db";
import {
  AgentOfficialCaseSchema,
  normalizeTicketStatus,
  syncOfficialCaseToPortalStore,
  toDept,
  type AgentOfficialCase,
} from "./officialSync";

export const OfficialStatusValueSchema = z.enum(["OPEN", "IN_PROGRESS", "CLOSED", "REOPENED_L2"]);
export type OfficialStatusValue = z.infer<typeof OfficialStatusValueSchema>;

export const OfficialCaseStatusPatchSchema = z.object({
  status: OfficialStatusValueSchema,
  operator_id: z.string().min(1).default("official-desk-1"),
  resolution_notes: z.string().max(1000).optional(),
});

export const OfficialHitlResolveSchema = z.object({
  operator_id: z.string().min(1).default("official-desk-1"),
  action: z.enum(["confirm", "override"]).default("confirm"),
  department: z.string().optional(),
  service: z.string().optional(),
  urgency: z.enum(["P0", "P1", "P2", "P3"]).optional(),
  sla_hours: z.number().int().min(1).max(720).optional(),
  ward_or_gp: z.string().optional(),
  resolve_conflict: z.boolean().default(true),
  notes: z.string().max(1000).optional(),
});

export const OfficialManualTriageSchema = z.object({
  operator_id: z.string().min(1).default("official-desk-1"),
  triage_json: z.record(z.string(), z.unknown()),
  notes: z.string().max(1000).optional(),
});

const OFFICIAL_TIMEOUT_MS = 10_000;

function requireAgentBaseUrl(): { mode: "mock" | "agent" | "http"; apiBaseUrl: string } {
  const guard = evaluateDemoGuard();
  if ((guard.backendMode === "agent" || guard.backendMode === "http") && guard.apiBaseUrl) {
    return { mode: guard.backendMode, apiBaseUrl: guard.apiBaseUrl.replace(/\/$/, "") };
  }
  return { mode: "mock", apiBaseUrl: "" };
}

async function fetchBackendJson<T>(url: string, init?: RequestInit): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("Official upstream timed out")), OFFICIAL_TIMEOUT_MS);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    if (!res.ok) {
      let detail = `Official API returned HTTP ${res.status}`;
      try {
        const errBody = (await res.json()) as { detail?: string };
        if (errBody?.detail) detail = String(errBody.detail);
      } catch {
        // Use HTTP status fallback
      }
      throw new AppError({
        status: res.status >= 500 ? 502 : res.status,
        code: "UPSTREAM_ERROR",
        messageKey: "errors.serviceUnavailable",
        message: detail,
      });
    }
    return (await res.json()) as T;
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError({
      status: 502,
      code: "UPSTREAM_ERROR",
      messageKey: "errors.serviceUnavailable",
      message: err instanceof Error ? err.message : "Failed to reach Official API",
    });
  } finally {
    clearTimeout(timer);
  }
}

function toBackendStatusFromPortal(portalStatus: string): OfficialStatusValue {
  if (portalStatus === "under_review") return "IN_PROGRESS";
  if (portalStatus === "closed") return "CLOSED";
  if (portalStatus === "reopened_escalated") return "REOPENED_L2";
  return "OPEN";
}

function buildMockOverview(params: { department?: string; status?: string }) {
  const store = getMockStore();
  const byDepartment: Record<string, number> = {};
  const byUrgency: Record<string, number> = { P0: 0, P1: 0, P2: 0, P3: 0 };

  const allCases: AgentOfficialCase[] = Array.from(store.tickets.values()).map((entry, idx) => {
    const d = entry.detail;
    const deptLabel = d.primaryDepartment.label;
    byDepartment[deptLabel] = (byDepartment[deptLabel] ?? 0) + 1;
    const urg = d.reopened ? "P1" : "P2";
    byUrgency[urg] = (byUrgency[urg] ?? 0) + 1;

    return {
      case_id: d.masterIncidentId ?? d.trackingId,
      department: deptLabel,
      service: d.secondaryDepartments[0]?.label ?? "General Civic Service",
      issue_summary: d.summary ?? `Citizen complaint ${d.trackingId}`,
      urgency: urg,
      urgency_score: d.reopened ? 75 : 50,
      sla_hours: d.eta?.unit === "days" ? d.eta.value * 24 : (d.eta?.value ?? 48),
      status: toBackendStatusFromPortal(d.status),
      escalation_level: d.escalation?.currentIndex ?? 0,
      unique_reporter_count: (d.corroboratingCitizens ?? 0) + 1,
      assigned_queue: `${deptLabel.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}_DESK`,
      created_at: d.createdAt,
      updated_at: d.timeline[d.timeline.length - 1]?.at ?? d.createdAt,
      rank: idx + 1,
    };
  });

  const filtered = allCases.filter((c) => {
    if (params.department && (c.department ?? "").toLowerCase() !== params.department.toLowerCase()) {
      return false;
    }
    if (params.status && c.status.toUpperCase() !== params.status.toUpperCase()) {
      return false;
    }
    return true;
  });

  return {
    mode: "mock" as const,
    dashboard: {
      total_master_cases: allCases.length,
      active_master_cases: allCases.filter((c) => c.status !== "CLOSED").length,
      reopened_l2_cases: allCases.filter((c) => c.status === "REOPENED_L2").length,
      p0_incidents: 0,
      total_dispatches: allCases.length,
      by_department: byDepartment,
      by_urgency: byUrgency,
    },
    cases: filtered,
    p0_incidents: [],
    hitl_queue: [],
    audit_ledger: [],
  };
}

export async function getOfficialOverview(params: {
  department?: string;
  status?: string;
}) {
  const { mode, apiBaseUrl } = requireAgentBaseUrl();
  if (mode === "mock") {
    return buildMockOverview(params);
  }

  const sp = new URLSearchParams({ limit: "200" });
  if (params.department) sp.set("department", params.department);
  if (params.status) sp.set("status", params.status);

  const [dashboard, casesRes, hitlRes, auditRes] = await Promise.all([
    fetchBackendJson<Record<string, unknown>>(`${apiBaseUrl}/api/v1/official/dashboard`),
    fetchBackendJson<{ cases: unknown[]; p0_incidents?: unknown[] }>(
      `${apiBaseUrl}/api/v1/official/cases?${sp.toString()}`,
    ),
    fetchBackendJson<{ count?: number; items?: unknown[] }>(
      `${apiBaseUrl}/api/v1/official/hitl/queue`,
    ).catch(() => ({ count: 0, items: [] })),
    fetchBackendJson<{ audit_ledger?: unknown[] }>(
      `${apiBaseUrl}/api/v1/official/audit-feed?limit=50`,
    ).catch(() => ({ audit_ledger: [] })),
  ]);

  const cases = (casesRes.cases ?? [])
    .map((item) => AgentOfficialCaseSchema.safeParse(item))
    .filter((r) => r.success)
    .map((r) => r.data);

  return {
    mode,
    dashboard,
    cases,
    p0_incidents: casesRes.p0_incidents ?? [],
    hitl_queue: hitlRes.items ?? [],
    audit_ledger: auditRes.audit_ledger ?? [],
  };
}

function updateMockCaseStatus(
  caseId: string,
  nextStatus: OfficialStatusValue,
  operatorId: string,
  notes?: string,
): { case: AgentOfficialCase; transitionedToReview: boolean } {
  const store = getMockStore();
  let matchedKey: string | undefined;
  let record: { ownerUserId: string; detail: import("@/core/api/schemas").TicketDetail } | undefined;

  for (const [k, v] of store.tickets.entries()) {
    if (v.detail.trackingId === caseId || v.detail.masterIncidentId === caseId) {
      matchedKey = k;
      record = v;
      break;
    }
  }
  if (!matchedKey || !record) {
    throw new AppError({
      status: 404,
      code: "NOT_FOUND",
      messageKey: "errors.notFound",
      message: `Case ${caseId} not found`,
    });
  }

  const prevBackendStatus = toBackendStatusFromPortal(record.detail.status);
  const nowIso = new Date().toISOString();
  const normalized = normalizeTicketStatus({
    rawStatus: nextStatus,
    escalationLevel: record.detail.escalation?.currentIndex ?? 0,
    isP0: false,
    reopened: nextStatus === "REOPENED_L2",
  });

  const updatedDetail = {
    ...record.detail,
    status: normalized,
    timeline: [
      ...record.detail.timeline,
      {
        at: nowIso,
        status: normalized,
        note: notes ?? `Updated by ${operatorId}`,
      },
    ],
  };
  store.tickets.set(matchedKey, { ownerUserId: record.ownerUserId, detail: updatedDetail });

  const syntheticRemote: AgentOfficialCase = {
    case_id: record.detail.masterIncidentId ?? record.detail.trackingId,
    department: record.detail.primaryDepartment.label,
    status: nextStatus,
    sla_hours:
      record.detail.eta?.unit === "days"
        ? record.detail.eta.value * 24
        : (record.detail.eta?.value ?? 48),
    updated_at: nowIso,
    assigned_queue: `${record.detail.primaryDepartment.label.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}_DESK`,
  };
  syncOfficialCaseToPortalStore(syntheticRemote);

  return {
    case: syntheticRemote,
    transitionedToReview: prevBackendStatus === "OPEN" && nextStatus === "IN_PROGRESS",
  };
}

export async function openOfficialCase(caseId: string, operatorId = "official-desk-1") {
  const { mode, apiBaseUrl } = requireAgentBaseUrl();
  if (mode === "mock") {
    const store = getMockStore();
    let currentPortalStatus = "routed";
    for (const v of store.tickets.values()) {
      if (v.detail.trackingId === caseId || v.detail.masterIncidentId === caseId) {
        currentPortalStatus = v.detail.status;
        break;
      }
    }
    if (toBackendStatusFromPortal(currentPortalStatus) === "OPEN") {
      return updateMockCaseStatus(
        caseId,
        "IN_PROGRESS",
        operatorId,
        "Opened by official desk for review",
      );
    }
    const overview = buildMockOverview({});
    const existing = overview.cases.find((c) => c.case_id === caseId);
    if (!existing) {
      throw new AppError({
        status: 404,
        code: "NOT_FOUND",
        messageKey: "errors.notFound",
        message: `Case ${caseId} not found`,
      });
    }
    return { case: existing, transitionedToReview: false };
  }

  const rawCase = await fetchBackendJson<unknown>(
    `${apiBaseUrl}/api/v1/official/cases/${encodeURIComponent(caseId)}`,
  );
  let parsedCase = AgentOfficialCaseSchema.parse(rawCase);
  let transitionedToReview = false;

  if (parsedCase.status.toUpperCase() === "OPEN") {
    const updatedRaw = await fetchBackendJson<unknown>(
      `${apiBaseUrl}/api/v1/official/cases/${encodeURIComponent(caseId)}/status`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          status: "IN_PROGRESS",
          operator_id: operatorId,
          resolution_notes: "Opened by official desk for review",
        }),
      },
    );
    parsedCase = AgentOfficialCaseSchema.parse(updatedRaw);
    transitionedToReview = true;
  }

  syncOfficialCaseToPortalStore(parsedCase);
  const userPortalStatus = normalizeTicketStatus({
    rawStatus: parsedCase.status,
    escalationLevel: parsedCase.escalation_level ?? 0,
    isP0: (parsedCase.escalation_level ?? 0) >= 3,
    reopened: parsedCase.status.toUpperCase().includes("REOPEN"),
  });

  return {
    case: parsedCase,
    transitionedToReview,
    userPortalStatus,
  };
}

export async function updateOfficialCaseStatus(
  caseId: string,
  payload: z.infer<typeof OfficialCaseStatusPatchSchema>,
) {
  const { mode, apiBaseUrl } = requireAgentBaseUrl();
  if (mode === "mock") {
    const res = updateMockCaseStatus(
      caseId,
      payload.status,
      payload.operator_id,
      payload.resolution_notes,
    );
    return {
      case: res.case,
      userPortalStatus: normalizeTicketStatus({
        rawStatus: res.case.status,
        escalationLevel: 0,
        isP0: false,
        reopened: res.case.status === "REOPENED_L2",
      }),
    };
  }

  const updatedRaw = await fetchBackendJson<unknown>(
    `${apiBaseUrl}/api/v1/official/cases/${encodeURIComponent(caseId)}/status`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    },
  );
  const parsedCase = AgentOfficialCaseSchema.parse(updatedRaw);
  syncOfficialCaseToPortalStore(parsedCase);
  const userPortalStatus = normalizeTicketStatus({
    rawStatus: parsedCase.status,
    escalationLevel: parsedCase.escalation_level ?? 0,
    isP0: (parsedCase.escalation_level ?? 0) >= 3,
    reopened: parsedCase.status.toUpperCase().includes("REOPEN"),
  });

  return { case: parsedCase, userPortalStatus };
}

function syncHitlDispatchToConversation(threadId: string, result: Record<string, unknown>) {
  const masterCaseId =
    typeof result.master_case_id === "string" ? result.master_case_id : undefined;
  if (!masterCaseId) return;

  const store = getMockStore();
  let matchedConvId: string | undefined;
  for (const [convId, tid] of store.agentThreadIdByConv.entries()) {
    if (tid === threadId) {
      matchedConvId = convId;
      break;
    }
  }
  if (!matchedConvId) return;

  const convRecord = store.conversations.get(matchedConvId);
  if (!convRecord) return;

  const routing = (result.routing_decision ?? {}) as Record<string, unknown>;
  const triage = (result.triage_output ?? {}) as Record<string, unknown>;
  const deptName =
    (typeof routing.department === "string" && routing.department) ||
    (typeof triage.department === "string" && triage.department) ||
    "General Grievance Desk";
  const primaryDept = toDept(deptName);
  const slaHours =
    (typeof routing.sla_hours === "number" && routing.sla_hours) ||
    (typeof triage.sla_hours === "number" && triage.sla_hours) ||
    48;
  const nowIso = new Date().toISOString();

  if (!store.tickets.has(masterCaseId)) {
    store.tickets.set(masterCaseId, {
      ownerUserId: convRecord.ownerUserId,
      detail: {
        trackingId: masterCaseId,
        masterIncidentId: masterCaseId,
        status: "routed",
        createdAt: nowIso,
        primaryDepartment: primaryDept,
        secondaryDepartments: [],
        eta: { value: slaHours, unit: "hours" },
        cartridgeId: convRecord.summary.cartridge_id,
        conversationId: matchedConvId,
        summary: typeof triage.issue_summary === "string" ? triage.issue_summary : undefined,
        timeline: [{ at: nowIso, status: "routed", note: "Approved by officer desk" }],
      },
    });
  }

  const msg = {
    id: `msg_${crypto.randomUUID().slice(0, 10)}`,
    conversation_id: matchedConvId,
    role: "agent" as const,
    created_at: nowIso,
    status: "delivered" as const,
    parts: [
      {
        kind: "text" as const,
        text: `Officer review completed. Complaint ${masterCaseId} has been routed to ${primaryDept.label}.`,
        text_i18n: {
          en: `Officer review completed. Complaint ${masterCaseId} has been routed to ${primaryDept.label}.`,
          hi: `अधिकारी समीक्षा पूरी हुई। आपकी शिकायत ${masterCaseId} अब ${primaryDept.label_i18n?.hi ?? primaryDept.label} को भेज दी गई है।`,
        },
      },
      {
        kind: "ticket_receipt" as const,
        trackingId: masterCaseId,
        masterIncidentId: masterCaseId,
        primaryDepartment: primaryDept,
        secondaryDepartments: [],
        eta: { value: slaHours, unit: "hours" as const },
        status: "routed",
      },
    ],
  };

  const thread = store.messages.get(matchedConvId) ?? [];
  thread.push(msg);
  store.messages.set(matchedConvId, thread);
  convRecord.summary.updated_at = nowIso;
  convRecord.summary.last_message_preview = `${masterCaseId} · ${primaryDept.label}`;
  emitStoreSseEvent(matchedConvId, {
    type: "message",
    id: `evt_${crypto.randomUUID().slice(0, 8)}`,
    message: msg,
  });
}

export async function resolveOfficialHitl(
  threadId: string,
  payload: z.infer<typeof OfficialHitlResolveSchema>,
) {
  const { mode, apiBaseUrl } = requireAgentBaseUrl();
  if (mode === "mock") {
    throw new AppError({
      status: 400,
      code: "VALIDATION_ERROR",
      messageKey: "errors.validation",
      message: "HITL queue actions require live backend mode",
    });
  }
  const result = await fetchBackendJson<Record<string, unknown>>(
    `${apiBaseUrl}/api/v1/official/hitl/${encodeURIComponent(threadId)}/resolve`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    },
  );
  syncHitlDispatchToConversation(threadId, result);
  return result;
}

export async function submitOfficialManualTriage(
  threadId: string,
  payload: z.infer<typeof OfficialManualTriageSchema>,
) {
  const { mode, apiBaseUrl } = requireAgentBaseUrl();
  if (mode === "mock") {
    throw new AppError({
      status: 400,
      code: "VALIDATION_ERROR",
      messageKey: "errors.validation",
      message: "HITL manual triage requires live backend mode",
    });
  }
  const result = await fetchBackendJson<Record<string, unknown>>(
    `${apiBaseUrl}/api/v1/official/hitl/${encodeURIComponent(threadId)}/triage`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    },
  );
  syncHitlDispatchToConversation(threadId, result);
  return result;
}
