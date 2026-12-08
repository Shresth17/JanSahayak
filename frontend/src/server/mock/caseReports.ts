import crypto from "node:crypto";
import { AppError } from "@/core/api/errors";
import { scrubStringPii } from "@/core/privacy/scrubber";
import { getMockStore } from "./db";

export function mockCaseReports(caseId: string) {
  const store = getMockStore();
  const records = [...store.tickets.entries()]
    .filter(([, { detail }]) => (detail.masterIncidentId ?? detail.trackingId) === caseId)
    .sort(([, a], [, b]) => a.detail.createdAt.localeCompare(b.detail.createdAt));
  return records.map(([key, { detail }], index) => {
    const reportId = crypto.createHash("sha256").update(JSON.stringify([caseId, key])).digest("hex");
    const closure = store.reportClosures.get(reportId);
    return {
      report_id: reportId,
      summary: scrubStringPii(detail.summary ?? ""),
      kind: index === 0 ? "original" as const : "merged" as const,
      created_at: detail.createdAt,
      closed_at: closure?.closed_at ?? null,
      closed_by: closure?.closed_by ?? null,
      review_started_at: closure?.review_started_at ?? null,
      review_started_by: closure?.review_started_by ?? null,
      resolution_notes: closure?.resolution_notes ?? null,
      details: {
        ticket_id: detail.trackingId, department: detail.primaryDepartment.label,
        sla_hours: detail.eta && detail.eta.value * (detail.eta.unit === "days" ? 24 : 1),
      },
    };
  });
}

export function assertMockReportsClosed(caseId: string) {
  if (mockCaseReports(caseId).some((r) => r.kind === "merged" && !r.closed_at)) {
    throw new AppError({ status: 409, code: "LINKED_REPORTS_OPEN", messageKey: "complaints.linkedReportsOpen" });
  }
}
