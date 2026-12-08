"use client";

import * as React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Users, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { Dialog } from "radix-ui";
import { z } from "zod";
import { CaseReportsSchema } from "@/core/api/caseReports";
import { AppError } from "@/core/api/errors";
import { apiFetch } from "@/core/api/http";
import { usePortalPreferences } from "@/shared/hooks/usePortalPreferences";
import { Button } from "@/shared/ui/Button";

type Report = z.infer<typeof CaseReportsSchema>["reports"][number];

function ReportDetails({ report }: { report: Report }) {
  const t = useTranslations("official.report");
  const d = report.details;
  if (!d) return <p className="mt-2 text-sm text-ink-secondary">{t("legacy")}</p>;
  const fields = [
    [t("attachments"), d.attachments?.map((a) => a.name ? `${t(a.type)} · ${a.name}` : t(a.type)).join(", ")],
    [t("ticket"), d.ticket_id],
    [t("queue"), d.queue?.replaceAll("_", " ")],
    [t("department"), d.department],
    [t("service"), d.service?.replaceAll("_", " ")],
    [t("area"), d.ward_or_gp],
    [t("landmark"), d.landmark],
    [t("gps"), d.lat != null && d.lon != null ? `${d.lat}, ${d.lon}` : undefined],
    [t("urgency"), [d.urgency, d.urgency_score != null ? `${d.urgency_score}/100` : undefined].filter(Boolean).join(" · ")],
    [t("sla"), d.sla_hours != null ? t("hours", { count: d.sla_hours }) : undefined],
    [t("channel"), d.channel?.replaceAll("_", " ")],
  ];
  const narratives = [
    [t("citizenText"), d.citizen_text], [t("description"), d.description],
    [t("transcript"), d.transcript], [t("media"), d.media_description], [t("rationale"), d.rationale],
  ];
  return (
    <dl className="mt-3 grid gap-x-5 gap-y-2 text-sm sm:grid-cols-2">
      {narratives.map(([label, value]) => value && (
        <div key={label} className="sm:col-span-2">
          <dt className="text-xs font-medium text-ink-secondary">{label}</dt>
          <dd className="whitespace-pre-wrap break-words leading-6">{value}</dd>
        </div>
      ))}
      {fields.map(([label, value]) => value && (
        <div key={label}><dt className="text-xs font-medium text-ink-secondary">{label}</dt><dd className="break-words">{value}</dd></div>
      ))}
    </dl>
  );
}

export function CaseReportsButton({ caseId, count, canReview = true }: { caseId: string; count: number; canReview?: boolean }): React.ReactElement {
  const [open, setOpen] = React.useState(false);
  const [confirmId, setConfirmId] = React.useState<string | null>(null);
  const t = useTranslations();
  const locale = usePortalPreferences((s) => s.locale);
  const queryClient = useQueryClient();
  const queryKey = ["official-case-reports", caseId];
  const url = `/api/official/cases/${encodeURIComponent(caseId)}/reports`;
  const reports = useQuery({
    queryKey,
    queryFn: () => apiFetch(url, CaseReportsSchema),
    enabled: open,
    staleTime: 0,
  });
  const close = useMutation({
    mutationFn: (id: string) => apiFetch(`${url}/${encodeURIComponent(id)}/close`, z.object({ closed: z.literal(true) }), { method: "POST" }),
    onSuccess: async () => {
      setConfirmId(null);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey }),
        queryClient.invalidateQueries({ queryKey: ["official-overview"] }),
        queryClient.invalidateQueries({ queryKey: ["official-case-detail", caseId] }),
      ]);
    },
  });
  const pending = reports.data?.reports.filter((r) => r.kind !== "original" && !r.closed_at).length;
  const formatTime = (value: string) => new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));

  return (
    <Dialog.Root open={open} onOpenChange={(next) => { setOpen(next); setConfirmId(null); close.reset(); }}>
      <Dialog.Trigger asChild>
        <button type="button" className="inline-flex min-h-10 items-center gap-1.5 rounded-lg px-2 text-sm font-semibold text-primary underline underline-offset-4 hover:bg-primary/10" aria-label={t("official.viewReportSummaries", { count })}>
          <Users className="h-4 w-4" aria-hidden="true" />
          <span>{t("official.reportersLabel")}: {count}</span>
        </button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/50" />
        <Dialog.Content className="fixed start-1/2 top-1/2 z-50 flex max-h-[85dvh] w-[min(94vw,46rem)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-border-subtle bg-surface shadow-xl">
          <div className="flex items-start justify-between gap-3 border-b border-border-subtle p-5">
            <div>
              <Dialog.Title className="text-lg font-bold text-ink">{t("official.reportSummariesTitle")} <span className="text-sm font-medium text-ink-secondary">{caseId}</span></Dialog.Title>
              <Dialog.Description className="mt-1 text-sm text-ink-secondary">{t("official.reportSummariesHelp", { count })}</Dialog.Description>
            </div>
            <Dialog.Close asChild><button type="button" aria-label={t("app.close")} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg hover:bg-surface-muted"><X className="h-5 w-5" /></button></Dialog.Close>
          </div>
          <div className="space-y-3 overflow-y-auto p-5">
            {reports.isLoading ? <p className="text-sm text-ink-secondary">{t("app.loading")}</p> : null}
            {reports.isError ? <div className="space-y-3"><p className="text-sm text-danger">{t("official.reportSummariesError")}</p><Button size="sm" variant="outline" onClick={() => void reports.refetch()}>{t("app.retry")}</Button></div> : null}
            {reports.data?.reports.length === 0 ? <p className="text-sm text-ink-secondary">{t("official.reportSummariesEmpty")}</p> : null}
            {pending != null && <p role="status" className="text-sm font-semibold text-ink">{t("official.report.pending", { count: pending })}</p>}
            {reports.data?.reports.map((report, index) => (
              <article key={report.report_id ?? "original"} className="rounded-xl border border-border-subtle bg-canvas p-4">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-semibold text-ink-secondary">
                  <span>{t(`official.reportKind.${report.kind}`)} · {index + 1}</span>
                  <time dateTime={report.created_at}>{formatTime(report.created_at)}</time>
                </div>
                <h3 className="mt-2 whitespace-pre-wrap break-words font-semibold text-ink">{report.summary || t("official.reportKind." + report.kind)}</h3>
                <ReportDetails report={report} />
                {report.kind !== "original" && (
                  <div className="mt-4 border-t border-border-subtle pt-3 text-sm">
                    {report.closed_at ? (
                      <p className="font-medium text-success">{report.closed_by
                        ? t("official.report.closedBy", { officer: report.closed_by, time: formatTime(report.closed_at) })
                        : t("official.report.legacyClosure", { time: formatTime(report.closed_at) })}</p>
                    ) : (
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="me-auto font-semibold">{t("official.report.open")}</span>
                        {canReview && report.report_id && (confirmId === report.report_id ? (
                          <>
                            <Button size="sm" disabled={close.isPending} onClick={() => close.mutate(report.report_id!)}>{t("official.report.confirm")}</Button>
                            <Button size="sm" variant="ghost" disabled={close.isPending} onClick={() => setConfirmId(null)}>{t("app.cancel")}</Button>
                          </>
                        ) : (
                          <Button size="sm" variant="outline" disabled={close.isPending} onClick={() => { close.reset(); setConfirmId(report.report_id); }}>{t("official.report.close")}</Button>
                        ))}
                      </div>
                    )}
                    {close.isError && close.variables === report.report_id && (
                      <p role="alert" className="mt-2 text-danger">{t(close.error instanceof AppError && close.error.status === 403 ? "errors.forbidden" : "official.report.closeError")}</p>
                    )}
                  </div>
                )}
              </article>
            ))}
            {reports.data ? <p className="text-xs leading-5 text-ink-muted">{t("official.reportSummariesHistoryNote")}</p> : null}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
