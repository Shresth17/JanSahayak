import { DecisionEvidenceSchema } from "@/core/api/schemas";
import { cookies } from "next/headers";
import { OFFICIAL_COOKIE_NAME } from "@/core/session/cookies";
import { verifyOfficialToken } from "./officialAuth";
import crypto from "node:crypto";
import { z } from "zod";
import { briefComplaintTitle } from "@/core/official/complaintText";
import { AppError } from "@/core/api/errors";
import { evaluateDemoGuard } from "@/core/config/env";
import { CaseReportsSchema } from "@/core/api/caseReports";
import { assertMockReportsClosed, mockCaseReports } from "./mock/caseReports";
import type { OfficialSession } from "./officialAuth";
import { emitStoreSseEvent, getMockStore } from "./mock/db";
import {
  AgentCaseFollowupSchema,
  AgentOfficialCaseSchema,
  normalizeTicketStatus,
  notifyCitizenOfResolutionReport,
  reopenCitizenChatForInfoRequest,
  syncOfficialCaseToPortalStore,
  toDept,
  type AgentOfficialCase,
} from "./officialSync";

export const OfficialStatusValueSchema = z.enum([
  "OPEN",
  "IN_PROGRESS",
  "CLOSED",
  "REOPENED_L2",
  "ESCALATED_DM",
]);
export type OfficialStatusValue = z.infer<typeof OfficialStatusValueSchema>;

export const OfficialActorRoleSchema = z.enum(["DEPARTMENT_OFFICER", "DM", "ADMIN"]);

export const OfficialCaseStatusPatchSchema = z
  .object({
    status: OfficialStatusValueSchema,
    operator_id: z.string().min(1).default("official-desk-1"),
    actor_role: OfficialActorRoleSchema.default("DEPARTMENT_OFFICER"),
    resolution_notes: z.string().max(1500).optional(),
  })
  .superRefine((val, ctx) => {
    if (val.status === "CLOSED" && (val.resolution_notes ?? "").trim().length < 5) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["resolution_notes"],
        message: "Resolution notes (at least 5 characters) are required before marking a complaint Resolved.",
      });
    }
  });

export const OfficialNoteRequestSchema = z.object({
  operator_id: z.string().min(1).default("official-desk-1"),
  actor_role: OfficialActorRoleSchema.default("DEPARTMENT_OFFICER"),
  note: z.string().trim().min(2).max(1500),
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

export const OfficialFollowupRequestSchema = z.object({
  operator_id: z.string().min(1).default("official-desk-1"),
  prompt: z.string().min(2).max(1500),
  requested_items: z.array(z.string()).default([]),
  let_agent_refine: z.boolean().default(true),
});

const OFFICIAL_TIMEOUT_MS = 45_000;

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
    const session = verifyOfficialToken((await cookies()).get(OFFICIAL_COOKIE_NAME)?.value);
    if (!session) throw new AppError({ status: 401, code: "UNAUTHORIZED", messageKey: "errors.unauthorized" });
    const headers = new Headers(init?.headers);
    headers.set("authorization", "Bearer " + (process.env.BACKEND_SERVICE_TOKEN ?? ""));
    headers.set("x-portal-role", session.role);
    headers.set("x-portal-department", session.department);
    headers.set("x-portal-operator", session.operator_id);
    let body = init?.body;
    if (typeof body === "string" && headers.get("content-type") === "application/json") {
      const payload = JSON.parse(body);
      body = JSON.stringify({ ...payload, operator_id: session.operator_id, actor_role: session.role });
    }
    const res = await fetch(url, { ...init, body, headers, redirect: "error", signal: controller.signal });
    if (!res.ok) {
      let detail = `Official API returned HTTP ${res.status}`;
      try {
        const errBody = (await res.json()) as { detail?: string };
        if (errBody?.detail) detail = String(errBody.detail);
      } catch {
        // Use HTTP status fallback
      }
      if (res.status === 409 && detail === "LINKED_REPORTS_OPEN") {
        throw new AppError({ status: 409, code: detail, messageKey: "complaints.linkedReportsOpen" });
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

const QUEUE_PAGE_SIZE = 20;
type QueueFilters = { caseGroup?: "active" | "resolved"; department?: string; status?: string; search?: string; page?: number };

function mockMasterCases(): AgentOfficialCase[] {
  const cases = new Map<string, AgentOfficialCase>();
  for (const { detail: d } of getMockStore().tickets.values()) {
    const id = d.masterIncidentId ?? d.trackingId;
    if (cases.has(id)) continue;
    const deptLabel = d.primaryDepartment.label;
    const urg = d.reopened ? "P1" : "P2";
    cases.set(id, {
      case_id: id,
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
      closed_at: d.status === "closed" ? [...d.timeline].reverse().find((event) => event.status === "closed")?.at : null,
      updated_at: d.timeline[d.timeline.length - 1]?.at ?? d.createdAt,
    });
  }
  return [...cases.values()];
}

function buildMockOverview(params: QueueFilters) {
  const allCases = mockMasterCases();
  const byDepartment: Record<string, number> = {};
  const byUrgency: Record<string, number> = { P0: 0, P1: 0, P2: 0, P3: 0 };
  for (const item of allCases) {
    const department = item.department ?? "";
    byDepartment[department] = (byDepartment[department] ?? 0) + 1;
    const tier = String(item.urgency);
    byUrgency[tier] = (byUrgency[tier] ?? 0) + 1;
  }
  const search = params.search?.trim().toLowerCase();

  const scoped = allCases.filter((c) => {
    if (params.department && (c.department ?? "").toLowerCase() !== params.department.toLowerCase()) {
      return false;
    }
    return !search || [c.case_id, c.issue_summary, c.department, c.service, c.ward_or_gp]
      .some((value) => value?.toLowerCase().includes(search));
  });
  const resolvedTotal = scoped.filter((c) => c.status === "CLOSED").length;
  const filtered = scoped.filter((c) =>
    (!params.caseGroup || (c.status === "CLOSED") === (params.caseGroup === "resolved")) &&
    (!params.status || c.status === params.status.toUpperCase())
  ).sort((a, b) => {
    if (params.caseGroup === "resolved") {
      return (b.closed_at ?? "").localeCompare(a.closed_at ?? "") ||
        (b.updated_at ?? "").localeCompare(a.updated_at ?? "") || a.case_id.localeCompare(b.case_id);
    }
    return Number(a.status === "CLOSED") - Number(b.status === "CLOSED") ||
    (b.urgency_score ?? 0) - (a.urgency_score ?? 0) ||
    (b.unique_reporter_count ?? 1) - (a.unique_reporter_count ?? 1) ||
    (b.updated_at ?? "").localeCompare(a.updated_at ?? "") || a.case_id.localeCompare(b.case_id);
  });
  const totalPages = Math.max(1, Math.ceil(filtered.length / QUEUE_PAGE_SIZE));
  const page = Math.min(params.page ?? 1, totalPages);
  const offset = (page - 1) * QUEUE_PAGE_SIZE;

  return {
    page, page_size: QUEUE_PAGE_SIZE, total: filtered.length, total_pages: totalPages,
    active_total: scoped.length - resolvedTotal, resolved_total: resolvedTotal,
    under_review_count: scoped.filter((item) => item.status === "IN_PROGRESS").length,
    mode: "mock" as const,
    dashboard: {
      total_master_cases: allCases.length,
      active_master_cases: allCases.filter((c) => c.status !== "CLOSED").length,
      reopened_l2_cases: allCases.filter(
        (c) => c.status === "REOPENED_L2" || c.status === "ESCALATED_DM",
      ).length,
      dm_escalated_cases: allCases.filter((c) => c.status === "ESCALATED_DM").length,
      p0_incidents: 0,
      total_dispatches: getMockStore().tickets.size,
      by_department: byDepartment,
      by_urgency: byUrgency,
    },
    cases: filtered.slice(offset, offset + QUEUE_PAGE_SIZE).map((item, i) => ({ ...item, rank: offset + i + 1 })),
    p0_incidents: [],
    hitl_queue: [],
    dm_audit_feed: [],
    audit_ledger: [],
  };
}

function queueEntry(item: AgentOfficialCase) {
  return {
    case_id: item.case_id,
    closed_at: item.closed_at,
    issue_summary: briefComplaintTitle(item.issue_summary),
    rank: item.rank,
    department: item.department,
    service: item.service,
    ward_or_gp: item.ward_or_gp,
    status: item.status,
    escalation_level: item.escalation_level,
    urgency: item.urgency,
    urgency_score: item.urgency_score,
    ranking_breakdown: item.ranking_breakdown,
  };
}

export async function getOfficialOverview(params: QueueFilters & { simulateDays?: number }) {
  const { mode, apiBaseUrl } = requireAgentBaseUrl();
  if (mode === "mock") {
    const overview = buildMockOverview(params);
    return { ...overview, cases: overview.cases.map(queueEntry) };
  }

  const sp = new URLSearchParams({ page: String(params.page ?? 1), limit: String(QUEUE_PAGE_SIZE), summary_only: "true" });
  if (params.caseGroup) sp.set("case_group", params.caseGroup);
  if (params.search) sp.set("search", params.search);
  if (params.department) sp.set("department", params.department);
  if (params.status) sp.set("status", params.status);
  if (params.simulateDays && params.simulateDays > 0) {
    sp.set("simulate_days", String(params.simulateDays));
  }

  const [dashboard, casesRes, hitlRes, auditRes] = await Promise.all([
    fetchBackendJson<Record<string, unknown>>(`${apiBaseUrl}/api/v1/official/dashboard`),
    fetchBackendJson<{ cases: unknown[]; page: number; page_size: number; total: number; total_pages: number; active_total: number; resolved_total: number; under_review_count: number; p0_incidents: unknown[] }>(
      `${apiBaseUrl}/api/v1/official/cases?${sp.toString()}`,
    ),
    fetchBackendJson<{ count?: number; items?: unknown[] }>(
      `${apiBaseUrl}/api/v1/official/hitl/queue`,
    ).catch(() => ({ count: 0, items: [] })),
    fetchBackendJson<{ dm_audit_feed?: unknown[]; audit_ledger?: unknown[] }>(
      `${apiBaseUrl}/api/v1/official/audit-feed?limit=50`,
    ).catch(() => ({ dm_audit_feed: [], audit_ledger: [] })),
  ]);

  const cases = (casesRes.cases ?? [])
    .map((item) => AgentOfficialCaseSchema.safeParse(item))
    .filter((r) => r.success)
    .map((r) => r.data);

  return {
    mode,
    dashboard,
    cases: cases.map(queueEntry),
    active_total: casesRes.active_total, resolved_total: casesRes.resolved_total,
    page: casesRes.page, page_size: casesRes.page_size, total: casesRes.total,
    total_pages: casesRes.total_pages, under_review_count: casesRes.under_review_count,
    p0_incidents: casesRes.p0_incidents ?? [],
    hitl_queue: hitlRes.items ?? [],
    dm_audit_feed: auditRes.dm_audit_feed ?? [],
    audit_ledger: auditRes.audit_ledger ?? [],
  };
}

function checkCaseDepartment(department: string | null | undefined, session: OfficialSession) {
  if (session.role === "DEPARTMENT_OFFICER" &&
      department?.trim().toLowerCase() !== session.department.trim().toLowerCase()) {
    throw new AppError({ status: 403, code: "FORBIDDEN", messageKey: "errors.forbidden" });
  }
}

async function getAuthorizedAgentCase(url: string, session: OfficialSession) {
  const remote = AgentOfficialCaseSchema.parse(await fetchBackendJson<unknown>(url));
  checkCaseDepartment(remote.department, session);
  return remote;
}

export async function getOfficialCaseDetail(caseId: string, session: OfficialSession, simulateDays = 0) {
  const { mode, apiBaseUrl } = requireAgentBaseUrl();
  if (mode === "mock") {
    const item = mockMasterCases().find((c) => c.case_id === caseId);
    if (!item) throw new AppError({ status: 404, code: "NOT_FOUND", messageKey: "errors.notFound" });
    checkCaseDepartment(item.department, session);
    return { ...item, open_report_count: mockCaseReports(caseId).filter((r) => r.kind === "merged" && !r.closed_at).length };
  }
  const url = new URL(`${apiBaseUrl}/api/v1/official/cases/${encodeURIComponent(caseId)}`);
  if (simulateDays > 0) url.searchParams.set("simulate_days", String(simulateDays));
  return getAuthorizedAgentCase(url.toString(), session);
}

function authorizedMockReports(caseId: string, session: OfficialSession) {
  const reports = mockCaseReports(caseId);
  const first = reports[0];
  if (!first) throw new AppError({ status: 404, code: "NOT_FOUND", messageKey: "errors.notFound" });
  checkCaseDepartment(first.details.department, session);
  return reports;
}

export async function getOfficialCaseReports(caseId: string, session: OfficialSession) {
  const { mode, apiBaseUrl } = requireAgentBaseUrl();
  if (mode === "mock") return { reports: authorizedMockReports(caseId, session) };
  const url = `${apiBaseUrl}/api/v1/official/cases/${encodeURIComponent(caseId)}`;
  await getAuthorizedAgentCase(url, session);
  return CaseReportsSchema.parse(await fetchBackendJson<unknown>(`${url}/reports`));
}

export async function updateOfficialReportReview(
  caseId: string, reportId: string, session: OfficialSession, action: "review" | "close", notes?: string,
) {
  const { mode, apiBaseUrl } = requireAgentBaseUrl();
  if (mode === "mock") {
    const report = authorizedMockReports(caseId, session).find((r) => r.report_id === reportId && r.kind === "merged");
    if (!report) throw new AppError({ status: 404, code: "NOT_FOUND", messageKey: "errors.notFound" });
    const locked = [...getMockStore().tickets.values()].some(({ detail }) =>
      (detail.masterIncidentId ?? detail.trackingId) === caseId &&
      (detail.reopenLocked || detail.verificationState === "escalated_dm" || detail.verificationState === "dm_closed")
    );
    if (locked && session.role !== "DM") throw new AppError({ status: 403, code: "FORBIDDEN", messageKey: "errors.forbidden" });
    if (!report.closed_at) {
      const now = new Date().toISOString();
      getMockStore().reportClosures.set(reportId, {
        review_started_at: report.review_started_at ?? now,
        review_started_by: report.review_started_by ?? session.operator_id,
        ...(action === "close" ? { closed_at: now, closed_by: session.operator_id, resolution_notes: notes } : {}),
      });
    }
    return action === "close" ? { closed: true } : { reviewed: true };
  }
  const url = `${apiBaseUrl}/api/v1/official/cases/${encodeURIComponent(caseId)}`;
  await getAuthorizedAgentCase(url, session);
  return fetchBackendJson(`${url}/reports/${encodeURIComponent(reportId)}/${action}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ operator_id: session.operator_id, actor_role: session.role, resolution_notes: notes }),
  });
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

  if (nextStatus === "CLOSED") assertMockReportsClosed(record.detail.masterIncidentId ?? record.detail.trackingId);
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

export async function openOfficialCase(caseId: string, session: OfficialSession) {
  const operatorId = session.operator_id;
  const { mode, apiBaseUrl } = requireAgentBaseUrl();
  if (mode === "mock") {
    const existing = await getOfficialCaseDetail(caseId, session);
    if (existing.status === "OPEN") {
      return updateMockCaseStatus(
        caseId,
        "IN_PROGRESS",
        operatorId,
        "Opened by official desk for review",
      );
    }
    return { case: existing, transitionedToReview: false };
  }

  let parsedCase = await getOfficialCaseDetail(caseId, session);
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

async function pollResolutionReportAndNotify(
  apiBaseUrl: string,
  caseId: string,
  fallbackNotes: string,
  expectedRound = 1,
  department?: string,
): Promise<void> {
  const maxAttempts = 25;
  for (let i = 0; i < maxAttempts; i++) {
    await new Promise((resolve) => setTimeout(resolve, 1200));
    try {
      const raw = await fetchBackendJson<unknown>(
        `${apiBaseUrl}/api/v1/official/cases/${encodeURIComponent(caseId)}`,
      );
      const parsed = AgentOfficialCaseSchema.safeParse(raw);
      if (!parsed.success) continue;
      if (parsed.data.status.toUpperCase() !== "CLOSED") return;
      const reportRaw = parsed.data.metadata?.resolution_report as
        | { report_en?: string; report_hi?: string; resolution_notes?: string; round?: number }
        | undefined;
      const cvRaw = parsed.data.metadata?.citizen_verification as
        | { status?: string; round?: number; reopen_count?: number }
        | undefined;
      const reportRound = reportRaw?.round ?? 1;
      const dmClosed = Boolean(
        parsed.data.metadata?.dm_closed ||
          String(cvRaw?.status ?? "").toUpperCase() === "DM_FINAL_CLOSED",
      );
      if (
        reportRaw &&
        (reportRaw.report_en || reportRaw.report_hi) &&
        reportRound >= expectedRound
      ) {
        notifyCitizenOfResolutionReport({
          caseId,
          resolutionNotes: reportRaw.resolution_notes ?? fallbackNotes,
          reportEn: reportRaw.report_en ?? fallbackNotes,
          reportHi: reportRaw.report_hi ?? reportRaw.report_en ?? fallbackNotes,
          department: parsed.data.department ?? department,
          round: reportRound,
          verificationStatus: cvRaw?.status,
          reopenCount: cvRaw?.reopen_count ?? 0,
          dmClosed,
        });
        return;
      }
    } catch {
      // Keep polling cleanly until timeout
    }
  }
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
    if (payload.status === "CLOSED") {
      const notes = (payload.resolution_notes ?? "").trim();
      const dmClosed = payload.actor_role === "DM";
      notifyCitizenOfResolutionReport({
        caseId: res.case.case_id,
        resolutionNotes: notes,
        reportEn: `${dmClosed ? "District Magistrate (DM) Final Resolution — " : ""}Complaint ${res.case.case_id} (${res.case.department ?? "Department"}) has been resolved. Summary: ${notes}`,
        reportHi: `${dmClosed ? "जिलाधिकारी (DM) द्वारा अंतिम निस्तारण — " : ""}शिकायत ${res.case.case_id} (${res.case.department ?? "विभाग"}) का निस्तारण कर दिया गया है। विवरण: ${notes}`,
        department: res.case.department ?? undefined,
        dmClosed,
        verificationStatus: dmClosed ? "DM_FINAL_CLOSED" : "PENDING",
      });
    }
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

  if (payload.status === "CLOSED") {
    const cvRaw = parsedCase.metadata?.citizen_verification as { round?: number } | undefined;
    const expectedRound = Math.max(1, cvRaw?.round ?? 1);
    void pollResolutionReportAndNotify(
      apiBaseUrl,
      parsedCase.case_id,
      (payload.resolution_notes ?? "").trim(),
      expectedRound,
      parsedCase.department ?? undefined,
    );
  }

  const userPortalStatus = normalizeTicketStatus({
    rawStatus: parsedCase.status,
    escalationLevel: parsedCase.escalation_level ?? 0,
    isP0: (parsedCase.escalation_level ?? 0) >= 3,
    reopened: parsedCase.status.toUpperCase().includes("REOPEN"),
  });

  return { case: parsedCase, userPortalStatus };
}

export async function saveOfficialCaseNote(
  caseId: string,
  payload: z.infer<typeof OfficialNoteRequestSchema>,
) {
  const { mode, apiBaseUrl } = requireAgentBaseUrl();
  if (mode === "mock") {
    return updateMockCaseStatus(caseId, "IN_PROGRESS", payload.operator_id, payload.note);
  }
  const updatedRaw = await fetchBackendJson<unknown>(
    `${apiBaseUrl}/api/v1/official/cases/${encodeURIComponent(caseId)}/notes`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    },
  );
  const parsedCase = AgentOfficialCaseSchema.parse(updatedRaw);
  syncOfficialCaseToPortalStore(parsedCase);
  return { case: parsedCase };
}

function syncHitlDispatchToConversation(threadId: string, result: Record<string, unknown>) {
  const masterCaseId =
    typeof result.master_case_id === "string" ? result.master_case_id : undefined;
  if (!masterCaseId) return;

  const store = getMockStore();
  let matchedConvId: string | undefined;
  for (const [convId, tid] of store.agentThreadIdByConv.entries()) {
    if (tid === threadId || tid === result.parent_thread_id) {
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
        decision: DecisionEvidenceSchema.safeParse((result.dispatch_result as {metadata?:{decision?:unknown}} | undefined)?.metadata?.decision).data,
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

export async function requestCaseFollowup(
  caseId: string,
  payload: z.infer<typeof OfficialFollowupRequestSchema>,
) {
  const { mode, apiBaseUrl } = requireAgentBaseUrl();
  if (mode === "mock") {
    const reqId = `REQ-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
    const unlock = reopenCitizenChatForInfoRequest({
      caseId,
      requestId: reqId,
      requestedBy: "official",
      promptEn: payload.prompt,
      promptHi: payload.prompt,
      requestedItems: payload.requested_items,
    });
    return {
      request: {
        request_id: reqId,
        case_id: caseId,
        requested_by: "official",
        operator_id: payload.operator_id,
        prompt: payload.prompt,
        prompt_hi: payload.prompt,
        requested_items: payload.requested_items,
        status: "PENDING",
        citizen_attachments: [],
        created_at: new Date().toISOString(),
      },
      unlockedConversations: unlock.unlockedConversations.length,
    };
  }

  const raw = await fetchBackendJson<{ request: unknown; case: unknown }>(
    `${apiBaseUrl}/api/v1/official/cases/${encodeURIComponent(caseId)}/request-info`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    },
  );
  const parsedReq = AgentCaseFollowupSchema.parse(raw.request);
  const parsedCase = AgentOfficialCaseSchema.parse(raw.case);
  syncOfficialCaseToPortalStore(parsedCase);
  const unlock = reopenCitizenChatForInfoRequest({
    caseId: parsedCase.case_id,
    requestId: parsedReq.request_id,
    requestedBy: "official",
    promptEn: parsedReq.prompt,
    promptHi: parsedReq.prompt_hi ?? parsedReq.prompt,
    requestedItems: parsedReq.requested_items,
  });
  return {
    request: parsedReq,
    case: parsedCase,
    unlockedConversations: unlock.unlockedConversations.length,
  };
}

export async function runAgentCaseAudit(
  caseId: string,
  operatorId = "agent-auditor",
) {
  const { mode, apiBaseUrl } = requireAgentBaseUrl();
  if (mode === "mock") {
    return {
      needs_followup: false,
      rationale: "Mock mode skips live LLM audit.",
      created_request: null,
    };
  }

  const raw = await fetchBackendJson<{
    needs_followup: boolean;
    rationale?: string | null;
    created_request?: unknown;
    case: unknown;
  }>(
    `${apiBaseUrl}/api/v1/official/cases/${encodeURIComponent(caseId)}/agent-audit`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ operator_id: operatorId, force_check: true }),
    },
  );
  const parsedCase = AgentOfficialCaseSchema.parse(raw.case);
  syncOfficialCaseToPortalStore(parsedCase);

  if (raw.created_request) {
    const parsedReq = AgentCaseFollowupSchema.parse(raw.created_request);
    reopenCitizenChatForInfoRequest({
      caseId: parsedCase.case_id,
      requestId: parsedReq.request_id,
      requestedBy: "agent",
      promptEn: parsedReq.prompt,
      promptHi: parsedReq.prompt_hi ?? parsedReq.prompt,
      requestedItems: parsedReq.requested_items,
    });
    return {
      needs_followup: Boolean(raw.needs_followup),
      rationale: raw.rationale ?? null,
      created_request: parsedReq,
      case: parsedCase,
    };
  }

  return {
    needs_followup: Boolean(raw.needs_followup),
    rationale: raw.rationale ?? null,
    created_request: null,
    case: parsedCase,
  };
}


export async function verifyVisualIncident(id: string, decision: "verified" | "dismissed" | "resolved") {
  const { apiBaseUrl } = requireAgentBaseUrl();
  return fetchBackendJson(apiBaseUrl + "/api/v1/official/incidents/" + encodeURIComponent(id) + "/verify?decision=" + decision, { method: "POST" });
}
