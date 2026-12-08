"use client";

import * as React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, FileText, Users } from "lucide-react";
import { useTranslations } from "next-intl";
import { z } from "zod";
import { CaseReportsSchema, type CaseReport } from "@/core/api/caseReports";
import { apiFetch } from "@/core/api/http";
import { briefComplaintTitle } from "@/core/official/complaintText";
import { usePortalPreferences } from "@/shared/hooks/usePortalPreferences";
import { Badge } from "@/shared/ui/Badge";
import { Button } from "@/shared/ui/Button";

export function CaseReportsButton({ count, onOpen, triggerRef }: {
  count: number; onOpen: () => void; triggerRef?: React.Ref<HTMLButtonElement>;
}) {
  const t = useTranslations("official");
  return (
    <Button ref={triggerRef} variant="outline" size="sm" onClick={onOpen} aria-label={t("viewReportSummaries", { count })}>
      <Users className="size-4" aria-hidden="true" />{t("reportersLabel")} · {count}
    </Button>
  );
}

function ReportStatus({ report }: { report: CaseReport }) {
  const t = useTranslations("official");
  if (report.kind === "original") return <Badge variant="default">{t("reportKind.original")}</Badge>;
  if (report.closed_at) return <Badge variant="success">{t("report.closed")}</Badge>;
  if (report.review_started_at) return <Badge variant="info">{t("report.inReview")}</Badge>;
  return <Badge variant="warning">{t("report.open")}</Badge>;
}

function ReportIntake({ report }: { report: CaseReport }) {
  const t = useTranslations("official.report");
  const d = report.details;
  const fields = [
    [t("department"), d?.department], [t("service"), d?.service?.replaceAll("_", " ")],
    [t("queue"), d?.queue?.replaceAll("_", " ")], [t("area"), d?.ward_or_gp], [t("landmark"), d?.landmark],
    [t("gps"), d?.lat != null && d.lon != null ? [d.lat, d.lon].join(", ") : null],
    [t("urgency"), [d?.urgency, d?.urgency_score != null ? d.urgency_score + "/100" : null].filter(Boolean).join(" · ")],
    [t("sla"), d?.sla_hours != null ? t("hours", { count: d.sla_hours }) : null], [t("channel"), d?.channel],
  ].filter(([, value]) => value);
  const narratives = [
    [t("citizenText"), d?.citizen_text], [t("description"), d?.description], [t("summary"), report.summary],
  ].filter(([, value], i, all) => value && all.findIndex(([, other]) => other?.trim() === value.trim()) === i);
  return (
    <div className="space-y-5">
      <section aria-label={t("description")} className="space-y-3">
        {narratives.map(([label, text]) => <div key={label}><h3 className="text-sm font-semibold text-ink-secondary">{label}</h3>
          <p className="mt-1 whitespace-pre-wrap break-words leading-relaxed">{text}</p></div>)}
        {!d && <p className="text-sm text-ink-secondary">{t("legacy")}</p>}
      </section>
      {Boolean(d?.attachments?.length || d?.transcript || d?.media_description) && (
        <section className="space-y-2 border-t border-border-subtle pt-4">
          <h3 className="font-semibold">{t("attachments")}</h3>
          {d?.attachments?.map((a, i) => <p key={i} className="break-words text-sm">{t(a.type)}{a.name && " · " + a.name}</p>)}
          {[[t("transcript"), d?.transcript], [t("media"), d?.media_description]].map(([label, value]) => value && (
            <div key={label}><h4 className="text-sm font-medium text-ink-secondary">{label}</h4>
              <p className="whitespace-pre-wrap break-words">{value}</p></div>))}
        </section>
      )}
      {fields.length > 0 && (
        <section className="space-y-3 border-t border-border-subtle pt-4">
          <h3 className="font-semibold">{t("routing")}</h3>
          <dl className="grid gap-3 sm:grid-cols-2">{fields.map(([label, value]) => (
            <div key={label}><dt className="text-xs font-semibold text-ink-secondary">{label}</dt><dd className="break-words">{value}</dd></div>
          ))}</dl>
        </section>
      )}
      {d?.rationale && <div><h3 className="text-sm font-semibold text-ink-secondary">{t("rationale")}</h3>
        <p className="whitespace-pre-wrap break-words">{d.rationale}</p></div>}
    </div>
  );
}

export function CaseReportsView({ caseId, count, canReview, onBack, sessionKey }: {
  caseId: string; count: number; canReview: boolean; onBack: () => void; sessionKey: string;
}) {
  const t = useTranslations();
  const locale = usePortalPreferences((s) => s.locale);
  const queryClient = useQueryClient();
  const queryKey = ["official-case-reports", caseId, sessionKey];
  const url = `/api/official/cases/${encodeURIComponent(caseId)}/reports`;
  const reports = useQuery({ queryKey, queryFn: ({ signal }) => apiFetch(url, CaseReportsSchema, { signal }), staleTime: 0 });
  const [selected, setSelected] = React.useState<string | null>(null);
  const [notes, setNotes] = React.useState("");
  const [confirm, setConfirm] = React.useState(false);
  const heading = React.useRef<HTMLHeadingElement>(null);
  const lastTrigger = React.useRef<string | null>(null);
  React.useEffect(() => {
    const target = !selected && lastTrigger.current ? document.getElementById(lastTrigger.current) : null;
    (target ?? heading.current)?.focus();
  }, [selected]);
  const update = useMutation({
    mutationFn: ({ id, action, note }: { id: string; action: "review" | "close"; note?: string }) =>
      apiFetch(`${url}/${encodeURIComponent(id)}/${action}`, z.object({}), {
        method: "POST", ...(action === "close" ? { body: { resolution_notes: note } } : {}),
      }),
    onSuccess: async () => {
      setConfirm(false);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey }),
        queryClient.invalidateQueries({ queryKey: ["official-case-detail", caseId] }),
        queryClient.invalidateQueries({ queryKey: ["official-overview"] }),
      ]);
    },
  });
  const rows = reports.data?.reports ?? [];
  const keyOf = (r: CaseReport) => r.report_id ?? "original";
  const current = rows.find((r) => keyOf(r) === selected);
  const pending = rows.filter((r) => r.kind !== "original" && !r.closed_at).length;
  const fmt = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });
  function openReport(r: CaseReport) {
    update.reset();
    setNotes("");
    setConfirm(false);
    lastTrigger.current = "open-report-" + keyOf(r);
    setSelected(keyOf(r));
    if (canReview && r.kind !== "original" && r.report_id && !r.closed_at && !r.review_started_at) {
      update.mutate({ id: r.report_id, action: "review" });
    }
  }
  return (
    <section className="mx-auto max-w-4xl space-y-3">
      <Button variant="ghost" size="sm" onClick={current ? () => { setSelected(null); update.reset(); } : onBack}>
        <ArrowLeft className="size-4" aria-hidden="true" />{t(current ? "official.report.backList" : "official.report.backMaster")}
      </Button>
      <div className="overflow-hidden rounded-2xl border border-border-subtle bg-surface shadow-xs">
        <header className="space-y-2 border-b border-border-subtle bg-surface-muted/50 p-4 sm:p-6">
          <p className="break-all text-sm text-ink-secondary">{t("official.report.master")} · <span className="font-mono">{caseId}</span></p>
          <h2 ref={heading} tabIndex={-1} className="scroll-mt-28 break-words text-xl font-bold">
            {current ? briefComplaintTitle(current.summary || current.details?.citizen_text || current.details?.description) || t("official.reportKind." + current.kind) : t("official.reportSummariesTitle")}
          </h2>
          {current ? <div className="flex flex-wrap items-center gap-3 text-sm text-ink-secondary">
            <ReportStatus report={current} />
            <span className="break-all font-mono">{current.details?.ticket_id ?? current.report_id}</span>
            <time dateTime={current.created_at}>{fmt.format(new Date(current.created_at))}</time>
          </div> : <p className="text-sm text-ink-secondary">{t("official.reportSummariesHelp", { count })}</p>}
        </header>
        {reports.isError && <div role="alert" className="p-4">{t("official.reportSummariesError")} <Button variant="ghost" onClick={() => void reports.refetch()}>{t("app.retry")}</Button></div>}
        {current ? <div className="space-y-5 p-4 sm:p-6">
          <ReportIntake report={current} />
          {current.kind === "original" ? <Button variant="outline" onClick={onBack}>{t("official.report.backMaster")}</Button> : (
            <section className="space-y-3 rounded-xl border border-border-subtle bg-canvas p-4">
              <h3 className="font-semibold">{t("official.report.review")}</h3>
              {current.review_started_by && current.review_started_at && <p className="text-sm">{t("official.report.startedBy", { officer: current.review_started_by, time: fmt.format(new Date(current.review_started_at)) })}</p>}
              {current.closed_at ? <>
                <p role="status" className="text-sm font-semibold text-success">{current.closed_by
                  ? t("official.report.closedBy", { officer: current.closed_by, time: fmt.format(new Date(current.closed_at)) })
                  : t("official.report.legacyClosure", { time: fmt.format(new Date(current.closed_at)) })}</p>
                {current.resolution_notes && <div><h4 className="text-sm font-semibold">{t("official.report.resolution")}</h4>
                  <p className="whitespace-pre-wrap break-words">{current.resolution_notes}</p></div>}
              </> : canReview && current.report_id && <>
                <label className="block text-sm font-semibold" htmlFor="linked-resolution">{t("official.report.resolution")}</label>
                <textarea id="linked-resolution" rows={3} maxLength={1500} value={notes} onChange={(e) => { setNotes(e.target.value); setConfirm(false); }}
                  className="w-full rounded-lg border border-border-strong bg-surface p-3" placeholder={t("official.report.noteHelp")} />
                {confirm ? <div className="flex flex-wrap gap-2">
                  <Button disabled={update.isPending} onClick={() => update.mutate({ id: current.report_id!, action: "close", note: notes.trim() })}>{t("official.report.confirm")}</Button>
                  <Button variant="ghost" disabled={update.isPending} onClick={() => setConfirm(false)}>{t("app.cancel")}</Button>
                </div> : <Button variant="outline" disabled={update.isPending || notes.trim().length < 5} onClick={() => setConfirm(true)}>{t("official.report.close")}</Button>}
              </>}
              {update.isError && update.variables?.id === current.report_id && <p role="alert" className="text-sm text-danger">{t("official.report.updateError")}</p>}
            </section>
          )}
        </div> : <div className="p-4 sm:p-6">
          {reports.isLoading && <p role="status">{t("app.loading")}</p>}
          {reports.data && <>
            <p role="status" className="mb-3 text-sm font-semibold">{t("official.report.savedCount", { count: rows.length })}{(pending > 0 || rows.length >= count) && " · " + t("official.report.pending", { count: pending })}</p>
            {rows.length < count && <p className="mb-3 text-sm text-ink-secondary">{t("official.report.incomplete")}</p>}
            {rows.map((r) => <article key={keyOf(r)} className="flex flex-wrap items-center justify-between gap-3 border-t border-border-subtle py-4">
              <div className="min-w-0 flex-1 basis-56">
                <span className="text-xs font-semibold text-ink-secondary">{t("official.reportKind." + r.kind)} · {fmt.format(new Date(r.created_at))}</span>
                <h3 className="my-1 break-words font-semibold">{briefComplaintTitle(r.summary || r.details?.description) || r.details?.ticket_id || t("official.caseFile.complaint")}</h3>
                {r.kind !== "original" && <ReportStatus report={r} />}
              </div>
              <Button id={"open-report-" + keyOf(r)} size="sm" variant="outline" onClick={() => r.kind === "original" && !r.details ? onBack() : openReport(r)}>
                <FileText className="size-4" aria-hidden="true" />{t(canReview && r.kind !== "original" && !r.closed_at && !r.review_started_at ? "official.openAndReview" : "official.viewCase")}
              </Button>
            </article>)}
            {rows.length === 0 && <p>{t("official.reportSummariesEmpty")}</p>}
          </>}
        </div>}
      </div>
    </section>
  );
}
