"use client";

import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { Users, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { Dialog } from "radix-ui";
import { z } from "zod";
import { apiFetch } from "@/core/api/http";
import { usePortalPreferences } from "@/shared/hooks/usePortalPreferences";
import { Button } from "@/shared/ui/Button";

const ReportsSchema = z.object({ reports: z.array(z.object({
  summary: z.string(),
  kind: z.enum(["original", "merged", "recurrence"]),
  created_at: z.string(),
})) });

export function CaseReportsButton({ caseId, count }: { caseId: string; count: number }): React.ReactElement {
  const [open, setOpen] = React.useState(false);
  const t = useTranslations();
  const locale = usePortalPreferences((s) => s.locale);
  const reports = useQuery({
    queryKey: ["official-case-reports", caseId],
    queryFn: () => apiFetch(`/api/official/cases/${encodeURIComponent(caseId)}/reports`, ReportsSchema),
    enabled: open,
    staleTime: 0,
  });

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>
        <button type="button" className="inline-flex min-h-10 items-center gap-1.5 rounded-lg px-2 text-sm font-semibold text-primary underline underline-offset-4 hover:bg-primary/10" aria-label={t("official.viewReportSummaries", { count })}>
          <Users className="h-4 w-4" aria-hidden="true" />
          <span>{t("official.reportersLabel")}: {count}</span>
        </button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/50" />
        <Dialog.Content className="fixed start-1/2 top-1/2 z-50 flex max-h-[85dvh] w-[min(92vw,36rem)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-border-subtle bg-surface shadow-xl">
          <div className="flex items-start justify-between gap-3 border-b border-border-subtle p-5">
            <div>
              <Dialog.Title className="text-lg font-bold text-ink">{t("official.reportSummariesTitle")}</Dialog.Title>
              <Dialog.Description className="mt-1 text-sm text-ink-secondary">{t("official.reportSummariesHelp", { count })}</Dialog.Description>
            </div>
            <Dialog.Close asChild><button type="button" aria-label={t("app.close")} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg hover:bg-surface-muted"><X className="h-5 w-5" /></button></Dialog.Close>
          </div>
          <div className="space-y-3 overflow-y-auto p-5">
            {reports.isLoading ? <p className="text-sm text-ink-secondary">{t("app.loading")}</p> : null}
            {reports.isError ? <div className="space-y-3"><p className="text-sm text-danger">{t("official.reportSummariesError")}</p><Button size="sm" variant="outline" onClick={() => void reports.refetch()}>{t("app.retry")}</Button></div> : null}
            {reports.data?.reports.length === 0 ? <p className="text-sm text-ink-secondary">{t("official.reportSummariesEmpty")}</p> : null}
            {reports.data?.reports.map((report, index) => (
              <article key={`${report.kind}-${report.created_at}-${index}`} className="rounded-xl border border-border-subtle bg-canvas p-4">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-semibold text-ink-secondary">
                  <span>{t(`official.reportKind.${report.kind}`)} · {index + 1}</span>
                  <time dateTime={report.created_at}>{Number.isNaN(Date.parse(report.created_at)) ? report.created_at : new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(report.created_at))}</time>
                </div>
                <p className="mt-2 whitespace-pre-wrap text-sm leading-6 text-ink">{report.summary}</p>
              </article>
            ))}
            {reports.data ? <p className="text-xs leading-5 text-ink-muted">{t("official.reportSummariesHistoryNote")}</p> : null}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
