"use client";

import * as React from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, FileText, Users } from "lucide-react";
import { useTranslations } from "next-intl";
import { apiFetch } from "@/core/api/http";
import { TicketsListResponseSchema, type PortalConfig } from "@/core/api/schemas";
import { formatEta } from "@/core/format/eta";
import { usePortalPreferences } from "@/shared/hooks/usePortalPreferences";
import { resolveLocalizedText } from "@/shared/i18n/registry";
import { Badge } from "@/shared/ui/Badge";
import { Button } from "@/shared/ui/Button";
import { Card, CardContent } from "@/shared/ui/Card";
import { formatPortalStatusLabel, getPortalStatusBadgeVariant } from "@/shared/ui/statusLabel";

const STATUS_FILTERS = ["all", "routed", "under_review", "reopened_escalated", "closed"] as const;

export function ComplaintsListView({ config }: { config: PortalConfig }): React.ReactElement {
  const t = useTranslations();
  const locale = usePortalPreferences((s) => s.locale);
  const [statusFilter, setStatusFilter] = React.useState<string>("all");

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["tickets", statusFilter],
    queryFn: () => {
      const qs = statusFilter !== "all" ? `?status=${encodeURIComponent(statusFilter)}` : "";
      return apiFetch(`/api/tickets${qs}`, TicketsListResponseSchema);
    },
    staleTime: 0,
    refetchInterval: 4000,
  });

  const items = data?.items ?? [];
  const dateFmt = React.useMemo(
    () => new Intl.DateTimeFormat(locale, { dateStyle: "medium" }),
    [locale],
  );

  return (
    <div className="mx-auto max-w-4xl space-y-5 py-2">
      <div className="civic-panel flex flex-wrap items-center justify-between gap-4 rounded-2xl p-5 sm:p-7">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold">{t("complaints.title")}</h1>
          <p className="text-base leading-relaxed">{t("complaints.subtitle")}</p>
        </div>
        <Button asChild variant="outline" size="md"><Link href="/">{t("complaints.startChat")}</Link></Button>
      </div>

      <div className="flex flex-wrap gap-2" role="group" aria-label={t("complaints.title")}>
        {STATUS_FILTERS.map((st) => (
          <Button
            key={st}
            size="sm"
            variant={statusFilter === st ? "primary" : "outline"}
            aria-pressed={statusFilter === st}
            onClick={() => setStatusFilter(st)}
          >
            {st === "all" ? t("complaints.filterAll") : formatPortalStatusLabel(st, t)}
          </Button>
        ))}
      </div>

      {isLoading ? (
        <p className="py-8 text-center text-sm text-ink-secondary">{t("app.loading")}</p>
      ) : isError && !data ? (
        <Card><CardContent className="flex flex-col items-center gap-3 py-10 text-center"><p className="text-sm text-ink-secondary">{t("complaints.loadError")}</p><Button variant="outline" onClick={() => void refetch()}>{t("app.retry")}</Button></CardContent></Card>
      ) : items.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center gap-3 py-10 text-center">
            <FileText className="h-10 w-10 text-ink-muted" aria-hidden="true" />
            <h2 className="text-lg font-bold text-ink">{statusFilter === "all" ? t("complaints.emptyTitle") : t("complaints.emptyFilterTitle")}</h2>
            <p className="max-w-sm text-sm text-ink-secondary">{statusFilter === "all" ? t("complaints.emptyBody") : t("complaints.emptyFilterBody")}</p>
            {statusFilter !== "all" ? <Button variant="outline" onClick={() => setStatusFilter("all")}>{t("complaints.filterAll")}</Button> : null}
            <Button asChild className="mt-2">
              <Link href="/">{t("complaints.startChat")}</Link>
            </Button>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {items.map((ticket) => {
            const etaText =
              ticket.eta && config.showEta
                ? formatEta(ticket.eta, (k, vals) => t(k, vals))
                : null;
            return (
              <Card key={ticket.trackingId}>
                <CardContent className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0 space-y-1.5">
                      <h2 className="break-words text-base font-bold text-ink">
                        {ticket.primaryDepartment.label_i18n
                          ? resolveLocalizedText(ticket.primaryDepartment.label_i18n, locale) ||
                            ticket.primaryDepartment.label
                          : ticket.primaryDepartment.label}
                      </h2>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="break-all font-mono text-sm text-ink-secondary">
                        {t("chat.cards.trackingId")} · {ticket.trackingId}
                      </span>
                      <Badge variant={getPortalStatusBadgeVariant(ticket.status)}>
                        {formatPortalStatusLabel(ticket.status, t)}
                      </Badge>
                      {ticket.reopened ? (
                        <Badge variant="warning">{t("complaints.reopenedBadge")}</Badge>
                      ) : null}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 text-xs text-ink-secondary">

                      {ticket.secondaryDepartments.map((d) => (
                        <Badge key={d.id} variant="default">
                          {d.label_i18n
                            ? resolveLocalizedText(d.label_i18n, locale) || d.label
                            : d.label}
                        </Badge>
                      ))}
                      {etaText ? <span>· {etaText}</span> : null}
                      <span>· {dateFmt.format(new Date(ticket.createdAt))}</span>
                    </div>

                    {ticket.corroboratingCitizens ? (
                      <p className="inline-flex items-center gap-1 text-xs text-ink-muted">
                        <Users className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>
                          {t("chat.cards.corroborating", { count: ticket.corroboratingCitizens })}
                        </span>
                      </p>
                    ) : null}
                  </div>

                  <Button asChild variant="outline" size="md" className="shrink-0">
                    <Link href={`/complaints/${encodeURIComponent(ticket.trackingId)}`}>
                      <span>{t("complaints.viewDetails")}</span>
                      <ArrowRight className="h-4 w-4" aria-hidden="true" />
                    </Link>
                  </Button>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
