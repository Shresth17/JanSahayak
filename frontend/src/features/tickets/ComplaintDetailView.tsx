"use client";

import * as React from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, CheckCircle2, Clock, MessageSquare, Users } from "lucide-react";
import { useTranslations } from "next-intl";
import { apiFetch } from "@/core/api/http";
import { AppError } from "@/core/api/errors";
import { TicketDetailSchema, type PortalConfig } from "@/core/api/schemas";
import { formatEta } from "@/core/format/eta";
import { usePortalPreferences } from "@/shared/hooks/usePortalPreferences";
import { resolveLocalizedText } from "@/shared/i18n/registry";
import { Badge } from "@/shared/ui/Badge";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { Card, CardContent, CardHeader } from "@/shared/ui/Card";
import { formatPortalStatusLabel, getPortalStatusBadgeVariant } from "@/shared/ui/statusLabel";

export function ComplaintDetailView({
  trackingId,
  config,
}: {
  trackingId: string;
  config: PortalConfig;
}): React.ReactElement {
  const t = useTranslations();
  const locale = usePortalPreferences((s) => s.locale);
  const queryClient = useQueryClient();
  const [confirmClose, setConfirmClose] = React.useState(false);

  const closeMutation = useMutation({
    mutationFn: () => apiFetch(`/api/tickets/${encodeURIComponent(trackingId)}/close`, TicketDetailSchema, { method: "POST" }),
    onSuccess: (updated) => {
      queryClient.setQueryData(["ticket", trackingId], updated);
      setConfirmClose(false);
      void queryClient.invalidateQueries({ queryKey: ["tickets"] });
      void queryClient.invalidateQueries({ queryKey: ["conversations"] });
      void queryClient.invalidateQueries({ queryKey: ["citizen-notifications"] });
      void queryClient.invalidateQueries({ queryKey: ["official-overview"] });
    },
  });

  const { data: ticket, isLoading, error } = useQuery({
    queryKey: ["ticket", trackingId],
    queryFn: () =>
      apiFetch(`/api/tickets/${encodeURIComponent(trackingId)}`, TicketDetailSchema),
    staleTime: 0,
    refetchInterval: 4000,
  });

  const dateTimeFmt = React.useMemo(
    () => new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }),
    [locale],
  );

  if (isLoading) {
    return <p className="py-8 text-center text-sm text-ink-secondary">{t("app.loading")}</p>;
  }

  if (error || !ticket) {
    return (
      <div className="mx-auto max-w-xl py-8 space-y-4 text-center">
        <p className="text-sm text-danger">{t("errors.notFound")}</p>
        <Button asChild variant="outline">
          <Link href="/complaints">{t("complaints.backToList")}</Link>
        </Button>
      </div>
    );
  }

  const etaText =
    ticket.eta && config.showEta ? formatEta(ticket.eta, (k, vals) => t(k, vals)) : null;

  const activeStep = ticket.escalation?.steps[ticket.escalation.currentIndex];

  return (
    <div className="mx-auto max-w-2xl space-y-5 py-2">
      <div className="flex items-center justify-between gap-2">
        <Button asChild variant="ghost" size="sm">
          <Link href="/complaints">
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            <span>{t("complaints.backToList")}</span>
          </Link>
        </Button>
        {ticket.conversationId ? (
          <Button asChild variant="outline" size="sm">
            <Link href={`/c/${encodeURIComponent(ticket.conversationId)}`}>
              <MessageSquare className="h-4 w-4" aria-hidden="true" />
              <span>{t("nav.chat")}</span>
            </Link>
          </Button>
        ) : null}
      </div>

      <Card>
        <CardHeader className="mb-5 space-y-3 rounded-t-2xl border-b border-border-subtle bg-surface-muted/60">
          {ticket.summary && <p className="break-words text-lg font-semibold text-ink">{ticket.summary}</p>}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-xs font-medium text-ink-muted">{t("chat.cards.trackingId")}</p>
              <h1 className="break-all font-mono text-xl font-bold text-ink">{ticket.trackingId}</h1>
            </div>
            <div className="flex flex-wrap gap-1.5">
              <Badge variant={getPortalStatusBadgeVariant(ticket.status)}>
                {formatPortalStatusLabel(ticket.status, t)}
              </Badge>
              {ticket.verificationState === "dm_closed" || ticket.reopenLocked ? (
                <Badge variant="success">{t("complaints.verificationDmLockedBadge")}</Badge>
              ) : ticket.verificationState === "satisfied" ? (
                <Badge variant="success">{t("complaints.verificationSatisfiedBadge")}</Badge>
              ) : ticket.verificationState === "verifying" ? (
                <Badge variant="info">{t("complaints.verificationVerifyingBadge")}</Badge>
              ) : ticket.verificationState === "escalated_dm" ? (
                <Badge variant="danger">{t("complaints.verificationDmEscalatedBadge")}</Badge>
              ) : ticket.verificationState === "pending" ? (
                <Badge variant="warning">{t("complaints.verificationPendingBadge")}</Badge>
              ) : null}
              {ticket.reopened ? (
                <Badge variant="warning">{t("complaints.reopenedBadge")}</Badge>
              ) : null}
            </div>
          </div>

          {ticket.masterIncidentId ? (
            <p className="text-xs text-ink-secondary">
              <span className="font-semibold">{t("chat.cards.masterIncident")}:</span>{" "}
              <span className="font-mono">{ticket.masterIncidentId}</span>
            </p>
          ) : null}
        </CardHeader>

        <CardContent className="space-y-5">
          {ticket.resolutionReport && (ticket.resolutionReport.en || ticket.resolutionReport.hi) ? (
            <div className="space-y-2 rounded-xl border border-success/40 bg-success-soft/30 p-3.5 text-sm">
              <p className="font-bold text-ink">{t("complaints.resolutionReportTitle")}</p>
              <p className="whitespace-pre-line text-ink-secondary">
                {locale === "hi"
                  ? ticket.resolutionReport.hi || ticket.resolutionReport.en
                  : ticket.resolutionReport.en || ticket.resolutionReport.hi}
              </p>
              {(ticket.verificationState === "pending" ||
                ticket.verificationState === "verifying") &&
              !ticket.reopenLocked &&
              ticket.conversationId ? (
                <div className="pt-1">
                  <Button asChild size="sm" variant="primary">
                    <Link href={`/c/${encodeURIComponent(ticket.conversationId)}`}>
                      <MessageSquare className="h-4 w-4" aria-hidden="true" />
                      <span>{t("complaints.confirmResolutionInChat")}</span>
                    </Link>
                  </Button>
                </div>
              ) : null}
            </div>
          ) : null}

          {ticket.reopened ? (
            <div className="rounded-xl bg-warning-soft px-3.5 py-2.5 text-sm font-medium text-warning">
              {t("chat.cards.escalatedNotice")}
            </div>
          ) : null}

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <p className="text-xs font-medium text-ink-muted">{t("chat.cards.primaryTeam")}</p>
              <Badge variant="primary">
                {ticket.primaryDepartment.label_i18n
                  ? resolveLocalizedText(ticket.primaryDepartment.label_i18n, locale) ||
                    ticket.primaryDepartment.label
                  : ticket.primaryDepartment.label}
              </Badge>
            </div>

            {etaText ? (
              <div className="space-y-1.5">
                <p className="text-xs font-medium text-ink-muted">{t("chat.cards.etaLabel")}</p>
                <p className="inline-flex items-center gap-1.5 text-sm font-semibold text-ink">
                  <Clock className="h-4 w-4 text-primary" aria-hidden="true" />
                  <span>{etaText}</span>
                </p>
              </div>
            ) : null}
          </div>

          {ticket.secondaryDepartments.length > 0 ? (
            <div className="space-y-1.5">
              <p className="text-xs font-medium text-ink-muted">{t("chat.cards.jointWith")}</p>
              <div className="flex flex-wrap gap-1.5">
                {ticket.secondaryDepartments.map((dept) => (
                  <Badge key={dept.id} variant="default">
                    {dept.label_i18n
                      ? resolveLocalizedText(dept.label_i18n, locale) || dept.label
                      : dept.label}
                  </Badge>
                ))}
              </div>
            </div>
          ) : null}

          {ticket.corroboratingCitizens !== undefined && ticket.corroboratingCitizens > 0 ? (
            <div className="flex items-center gap-2 rounded-xl bg-surface-muted px-3.5 py-2.5 text-sm text-ink-secondary">
              <Users className="h-4 w-4 text-primary shrink-0" aria-hidden="true" />
              <span>{t("chat.cards.corroborating", { count: ticket.corroboratingCitizens })}</span>
            </div>
          ) : null}

          {ticket.status !== "closed" ? (
            <section className="space-y-3 rounded-xl border border-border-subtle bg-surface-muted/50 p-4" aria-labelledby="citizen-close-title">
              <div>
                <h2 id="citizen-close-title" className="font-bold text-ink">{t("complaints.closeTitle")}</h2>
                <p className="mt-1 text-sm leading-6 text-ink-secondary">{t("complaints.closeHelp")}</p>
              </div>
              {(ticket.masterIncidentId ?? ticket.trackingId).startsWith("P0-") ? (
                <p className="text-sm text-ink-secondary">{t("complaints.closeEmergencyUnavailable")}</p>
              ) : confirmClose ? (
                <div className="space-y-3">
                  <p className="text-sm font-semibold text-ink">{t("complaints.closeConfirmation")}</p>
                  <div className="flex flex-wrap gap-2">
                    <Button onClick={() => closeMutation.mutate()} disabled={closeMutation.isPending}>
                      {closeMutation.isPending ? t("complaints.closing") : t("complaints.confirmClose")}
                    </Button>
                    <Button variant="outline" onClick={() => { setConfirmClose(false); closeMutation.reset(); }} disabled={closeMutation.isPending}>{t("app.cancel")}</Button>
                  </div>
                  {closeMutation.isError ? (
                    <Alert tone="danger">{closeMutation.error instanceof AppError && ["complaints.closeEmergencyUnavailable", "complaints.linkedReportsOpen"].includes(closeMutation.error.messageKey) ? t(closeMutation.error.messageKey) : t("complaints.closeError")}</Alert>
                  ) : null}
                </div>
              ) : (
                <Button variant="outline" onClick={() => setConfirmClose(true)}>{t("complaints.closeAction")}</Button>
              )}
            </section>
          ) : null}

          {ticket.escalation && ticket.escalation.steps.length > 0 ? (
            <div className="space-y-3 border-t border-border-subtle pt-4">
              <div className="space-y-1">
                <h2 className="text-base font-bold text-ink">{t("complaints.escalationTitle")}</h2>
                {activeStep ? (
                  <p className="text-sm text-ink-secondary">
                    {t("complaints.escalationStep", {
                      current: ticket.escalation.currentIndex + 1,
                      total: ticket.escalation.steps.length,
                      label: activeStep.label_i18n
                        ? resolveLocalizedText(activeStep.label_i18n, locale) || activeStep.label
                        : activeStep.label,
                    })}
                    {activeStep.due
                      ? ` — ${t("complaints.dueIn", {
                          eta: formatEta(activeStep.due, (k, vals) => t(k, vals)),
                        })}`
                      : ""}
                  </p>
                ) : null}
              </div>

              <ol className="space-y-2 border-s-2 border-border-subtle ps-4">
                {ticket.escalation.steps.map((step, idx) => (
                  <li key={step.id} className="flex flex-wrap items-center gap-2 text-sm">
                    <Badge
                      variant={
                        step.state === "current"
                          ? "primary"
                          : step.state === "done"
                            ? "success"
                            : "default"
                      }
                    >
                      {idx + 1}
                    </Badge>
                    <span
                      className={
                        step.state === "current" ? "font-bold text-ink" : "text-ink-secondary"
                      }
                    >
                      {step.label_i18n
                        ? resolveLocalizedText(step.label_i18n, locale) || step.label
                        : step.label}
                    </span>
                    {step.due ? (
                      <span className="text-xs text-ink-muted">
                        ({t("complaints.dueIn", {
                          eta: formatEta(step.due, (k, vals) => t(k, vals)),
                        })})
                      </span>
                    ) : null}
                  </li>
                ))}
              </ol>
            </div>
          ) : null}

          <div className="space-y-3 border-t border-border-subtle pt-4">
            <h2 className="text-base font-bold text-ink">{t("complaints.timelineTitle")}</h2>
            <ol className="space-y-2.5">
              {ticket.timeline.map((entry, idx) => (
                <li key={`${entry.at}_${idx}`} className="flex items-start gap-2.5 text-sm">
                  <CheckCircle2
                    className="mt-0.5 h-4 w-4 shrink-0 text-success"
                    aria-hidden="true"
                  />
                  <div>
                    <p className="font-semibold text-ink">
                      {formatPortalStatusLabel(entry.status, t)}
                    </p>
                    {entry.note ? <p className="text-ink-secondary">{entry.note}</p> : null}
                    <p className="text-xs text-ink-muted">
                      {dateTimeFmt.format(new Date(entry.at))}
                    </p>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
