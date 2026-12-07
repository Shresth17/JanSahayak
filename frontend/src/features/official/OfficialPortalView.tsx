"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  Clock,
  ExternalLink,
  Eye,
  Layers,
  LogOut,
  MapPin,
  RefreshCw,
  ShieldCheck,
  Users,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { z } from "zod";
import { AppError } from "@/core/api/errors";
import { apiFetch } from "@/core/api/http";
import { usePortalConfig } from "@/shared/hooks/usePortalConfig";
import { usePortalPreferences } from "@/shared/hooks/usePortalPreferences";
import { Alert } from "@/shared/ui/Alert";
import { Badge, type BadgeProps } from "@/shared/ui/Badge";
import { Button } from "@/shared/ui/Button";
import { Card, CardContent, CardHeader } from "@/shared/ui/Card";
import { LanguageSwitcher } from "@/shared/ui/LanguageSwitcher";
import { formatPortalStatusLabel, getPortalStatusBadgeVariant } from "@/shared/ui/statusLabel";
import { cn } from "@/shared/utils/cn";

const OfficialCaseSchema = z.object({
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
  sla_hours: z.number().nullish(),
  status: z.string(),
  escalation_level: z.number().nullish(),
  ward_or_gp: z.string().nullish(),
  lat: z.number().nullish(),
  lon: z.number().nullish(),
  unique_reporter_count: z.number().nullish(),
  priority_score: z.number().nullish(),
  assigned_queue: z.string().nullish(),
  work_started_at: z.string().nullish(),
  created_at: z.string().nullish(),
  updated_at: z.string().nullish(),
  closed_at: z.string().nullish(),
  rank: z.number().nullish(),
});

type OfficialCase = z.infer<typeof OfficialCaseSchema>;

const HitlItemSchema = z
  .object({
    thread_id: z.string(),
    interrupt_type: z.string(),
    master_case_id: z.string().nullish(),
    interrupt: z.record(z.string(), z.unknown()).optional(),
  })
  .passthrough();

type HitlItem = z.infer<typeof HitlItemSchema>;

const AuditEntrySchema = z
  .object({
    entry_id: z.string().optional(),
    thread_id: z.string().optional(),
    case_id: z.string().nullish(),
    node_name: z.string().optional(),
    action: z.string().optional(),
    details: z.record(z.string(), z.unknown()).optional(),
    created_at: z.string().optional(),
  })
  .passthrough();

const OfficialOverviewSchema = z.object({
  mode: z.string(),
  dashboard: z
    .object({
      total_master_cases: z.number().default(0),
      active_master_cases: z.number().default(0),
      reopened_l2_cases: z.number().default(0),
      p0_incidents: z.number().default(0),
      total_dispatches: z.number().default(0),
      by_department: z.record(z.string(), z.number()).default({}),
      by_urgency: z.record(z.string(), z.number()).default({}),
    })
    .default({
      total_master_cases: 0,
      active_master_cases: 0,
      reopened_l2_cases: 0,
      p0_incidents: 0,
      total_dispatches: 0,
      by_department: {},
      by_urgency: {},
    }),
  cases: z.array(OfficialCaseSchema).default([]),
  p0_incidents: z.array(z.record(z.string(), z.unknown())).default([]),
  hitl_queue: z.array(HitlItemSchema).default([]),
  audit_ledger: z.array(AuditEntrySchema).default([]),
});

const OpenCaseResponseSchema = z.object({
  case: OfficialCaseSchema,
  transitionedToReview: z.boolean().default(false),
  userPortalStatus: z.string().optional(),
});

const UpdateStatusResponseSchema = z.object({
  case: OfficialCaseSchema,
  userPortalStatus: z.string().optional(),
});

const HitlResolveResponseSchema = z.record(z.string(), z.unknown());

const OfficialMeSchema = z.object({
  operator_id: z.string(),
  department: z.string(),
});

function backendToPortalStatus(rawStatus: string, escalationLevel = 0): string {
  const upper = rawStatus.toUpperCase();
  if (upper === "CLOSED" || upper === "RESOLVED") return "closed";
  if (upper === "REOPENED_L2" || upper.includes("REOPEN")) return "reopened_escalated";
  if (upper === "IN_PROGRESS" || upper.includes("HITL") || upper.includes("REVIEW")) {
    return "under_review";
  }
  if (escalationLevel >= 2) return "reopened_escalated";
  return "routed";
}

function urgencyBadgeVariant(urgency: string | number | null | undefined): BadgeProps["variant"] {
  const u = String(urgency ?? "").toUpperCase();
  if (u === "P0") return "danger";
  if (u === "P1") return "warning";
  if (u === "P2") return "info";
  return "default";
}

function formatServiceName(raw: string | null | undefined): string {
  if (!raw) return "General Civic Request";
  if (!raw.includes("_") || /\s/.test(raw)) return raw;
  return raw
    .split("_")
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(" ");
}

export function OfficialPortalView(): React.ReactElement {
  const router = useRouter();
  const t = useTranslations();
  const queryClient = useQueryClient();
  const locale = usePortalPreferences((s) => s.locale);
  const { data: config } = usePortalConfig();

  const [activeTab, setActiveTab] = React.useState<"cases" | "hitl">("cases");
  const [selectedDept, setSelectedDept] = React.useState<string>("all");
  const [selectedStatus, setSelectedStatus] = React.useState<string>("all");
  const [selectedCaseId, setSelectedCaseId] = React.useState<string | null>(null);
  const [notes, setNotes] = React.useState<string>("");
  const [banner, setBanner] = React.useState<{
    tone: "success" | "info" | "danger";
    text: string;
  } | null>(null);

  const meQuery = useQuery({
    queryKey: ["official-me"],
    queryFn: () => apiFetch("/api/official/auth/me", OfficialMeSchema),
    retry: false,
  });

  React.useEffect(() => {
    if (meQuery.error instanceof AppError && meQuery.error.status === 401) {
      router.replace("/official/login");
    }
  }, [meQuery.error, router]);

  const overviewQuery = useQuery({
    queryKey: ["official-overview", selectedDept, selectedStatus],
    enabled: Boolean(meQuery.data),
    queryFn: () => {
      const sp = new URLSearchParams();
      if (selectedDept !== "all") sp.set("department", selectedDept);
      if (selectedStatus !== "all") sp.set("status", selectedStatus);
      const qs = sp.toString() ? `?${sp.toString()}` : "";
      return apiFetch(`/api/official/overview${qs}`, OfficialOverviewSchema);
    },
    staleTime: 0,
    refetchInterval: 5000,
  });

  React.useEffect(() => {
    if (overviewQuery.error instanceof AppError && overviewQuery.error.status === 401) {
      router.replace("/official/login");
    }
  }, [overviewQuery.error, router]);

  const openCaseMutation = useMutation({
    mutationFn: (caseId: string) =>
      apiFetch(`/api/official/cases/${encodeURIComponent(caseId)}/open`, OpenCaseResponseSchema, {
        method: "POST",
        body: {},
      }),
    onSuccess: (res) => {
      setSelectedCaseId(res.case.case_id);
      if (res.transitionedToReview) {
        setBanner({ tone: "success", text: t("official.transitionNotice") });
      }
      void queryClient.invalidateQueries({ queryKey: ["official-overview"] });
      void queryClient.invalidateQueries({ queryKey: ["tickets"] });
      void queryClient.invalidateQueries({ queryKey: ["ticket"] });
    },
    onError: (err) => {
      setBanner({
        tone: "danger",
        text: err instanceof Error ? err.message : t("errors.server"),
      });
    },
  });

  const updateStatusMutation = useMutation({
    mutationFn: (vars: {
      caseId: string;
      status: "OPEN" | "IN_PROGRESS" | "CLOSED" | "REOPENED_L2";
      notes?: string;
    }) =>
      apiFetch(
        `/api/official/cases/${encodeURIComponent(vars.caseId)}/status`,
        UpdateStatusResponseSchema,
        {
          method: "POST",
          body: {
            status: vars.status,
            operator_id: "official-desk-1",
            ...(vars.notes?.trim() ? { resolution_notes: vars.notes.trim() } : {}),
          },
        },
      ),
    onSuccess: () => {
      setNotes("");
      setBanner({ tone: "success", text: t("official.statusUpdated") });
      void queryClient.invalidateQueries({ queryKey: ["official-overview"] });
      void queryClient.invalidateQueries({ queryKey: ["tickets"] });
      void queryClient.invalidateQueries({ queryKey: ["ticket"] });
    },
    onError: (err) => {
      setBanner({
        tone: "danger",
        text: err instanceof Error ? err.message : t("errors.server"),
      });
    },
  });

  const resolveHitlMutation = useMutation({
    mutationFn: (vars: { threadId: string; action: "confirm" | "override" }) =>
      apiFetch(
        `/api/official/hitl/${encodeURIComponent(vars.threadId)}/resolve`,
        HitlResolveResponseSchema,
        {
          method: "POST",
          body: { operator_id: "official-desk-1", action: vars.action },
        },
      ),
    onSuccess: () => {
      setBanner({ tone: "success", text: t("official.statusUpdated") });
      void queryClient.invalidateQueries({ queryKey: ["official-overview"] });
      void queryClient.invalidateQueries({ queryKey: ["tickets"] });
    },
    onError: (err) => {
      setBanner({
        tone: "danger",
        text: err instanceof Error ? err.message : t("errors.server"),
      });
    },
  });

  const data = overviewQuery.data;
  const cases = data?.cases ?? [];
  const dashboard = data?.dashboard;
  const hitlQueue = data?.hitl_queue ?? [];
  const auditLedger = data?.audit_ledger ?? [];

  const departments = Object.entries(dashboard?.by_department ?? {}).sort(
    (a, b) => b[1] - a[1],
  );
  const underReviewCount = cases.filter((c) => c.status.toUpperCase() === "IN_PROGRESS").length;

  const selectedCase: OfficialCase | undefined = cases.find((c) => c.case_id === selectedCaseId);
  const selectedCaseAudit = selectedCase
    ? auditLedger.filter((entry) => entry.case_id === selectedCase.case_id)
    : [];

  const dateTimeFmt = React.useMemo(
    () => new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }),
    [locale],
  );

  const handleLogout = async () => {
    try {
      await apiFetch("/api/official/auth/logout", z.object({ ok: z.boolean() }), {
        method: "POST",
      });
    } finally {
      queryClient.removeQueries({ queryKey: ["official-me"] });
      queryClient.removeQueries({ queryKey: ["official-overview"] });
      router.replace("/official/login");
    }
  };

  if (meQuery.isLoading || !meQuery.data) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-canvas p-6 text-sm text-ink-secondary">
        {t("app.loading")}
      </div>
    );
  }

  const officialSession = meQuery.data;
  const isScopedDesk = officialSession.department !== "ALL";

  const handleOpenCase = (item: OfficialCase) => {
    setSelectedCaseId(item.case_id);
    setBanner(null);
    openCaseMutation.mutate(item.case_id);
  };

  return (
    <div className="flex min-h-dvh flex-col bg-canvas text-ink">
      <header className="sticky top-0 z-30 border-b border-border-subtle bg-surface/95 backdrop-blur">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary text-sm font-bold text-primary-foreground">
              JS
            </span>
            <div>
              <h1 className="text-base font-bold text-ink sm:text-lg">{t("official.title")}</h1>
              <p className="hidden text-xs text-ink-secondary sm:block">{t("official.subtitle")}</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="info">
              {t("official.operatorBadge", { id: officialSession.operator_id })}
            </Badge>
            {isScopedDesk ? <Badge variant="primary">{officialSession.department}</Badge> : null}

            <Button
              size="sm"
              variant="outline"
              onClick={() => void overviewQuery.refetch()}
              disabled={overviewQuery.isFetching}
            >
              <RefreshCw
                className={cn("h-4 w-4", overviewQuery.isFetching && "animate-spin")}
                aria-hidden="true"
              />
              <span>{t("official.refresh")}</span>
            </Button>

            <LanguageSwitcher supportedCodes={config?.supportedLanguages} />

            <Button size="sm" variant="ghost" onClick={() => void handleLogout()}>
              <LogOut className="h-4 w-4" aria-hidden="true" />
              <span>{t("official.logout")}</span>
            </Button>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-7xl flex-1 space-y-5 p-4 sm:p-6">
        {banner ? (
          <Alert tone={banner.tone} className="flex items-center justify-between gap-2">
            <span>{banner.text}</span>
            <button
              type="button"
              onClick={() => setBanner(null)}
              className="rounded-md px-2 py-0.5 text-xs font-semibold hover:bg-black/10 cursor-pointer"
            >
              {t("app.close")}
            </button>
          </Alert>
        ) : null}

        <section
          aria-label="Official desk metrics"
          className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5"
        >
          <Card>
            <CardContent className="p-4">
              <p className="text-xs font-medium text-ink-muted">{t("official.kpiTotal")}</p>
              <p className="mt-1 text-2xl font-bold text-ink">
                {dashboard?.total_master_cases ?? 0}
              </p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4">
              <p className="text-xs font-medium text-ink-muted">{t("official.kpiActive")}</p>
              <p className="mt-1 text-2xl font-bold text-primary">
                {dashboard?.active_master_cases ?? 0}
              </p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4">
              <p className="text-xs font-medium text-ink-muted">{t("official.kpiUnderReview")}</p>
              <p className="mt-1 text-2xl font-bold text-warning">{underReviewCount}</p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4">
              <p className="text-xs font-medium text-ink-muted">{t("official.kpiEscalated")}</p>
              <p className="mt-1 text-2xl font-bold text-danger">
                {(dashboard?.reopened_l2_cases ?? 0) + (dashboard?.p0_incidents ?? 0)}
              </p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4">
              <p className="text-xs font-medium text-ink-muted">{t("official.kpiHitl")}</p>
              <p className="mt-1 text-2xl font-bold text-info">{hitlQueue.length}</p>
            </CardContent>
          </Card>
        </section>

        <div className="flex flex-wrap items-center gap-2 border-b border-border-subtle pb-3">
          <Button
            size="sm"
            variant={activeTab === "cases" ? "primary" : "outline"}
            onClick={() => setActiveTab("cases")}
          >
            <Building2 className="h-4 w-4" aria-hidden="true" />
            <span>
              {t("official.tabCases")} ({cases.length})
            </span>
          </Button>
          <Button
            size="sm"
            variant={activeTab === "hitl" ? "primary" : "outline"}
            onClick={() => setActiveTab("hitl")}
          >
            <ShieldCheck className="h-4 w-4" aria-hidden="true" />
            <span>
              {t("official.tabHitl")} ({hitlQueue.length})
            </span>
          </Button>
        </div>

        {activeTab === "cases" ? (
          <div className="space-y-4">
            <div className="space-y-2">
              {!isScopedDesk ? (
                <div className="flex flex-wrap gap-2" role="group" aria-label={t("official.departmentLabel")}>
                  <Button
                    size="sm"
                    variant={selectedDept === "all" ? "primary" : "outline"}
                    onClick={() => setSelectedDept("all")}
                  >
                    {t("official.allDepartments")}
                  </Button>
                  {departments.map(([deptName, count]) => (
                    <Button
                      key={deptName}
                      size="sm"
                      variant={selectedDept === deptName ? "primary" : "outline"}
                      onClick={() => setSelectedDept(deptName)}
                    >
                      <span>{deptName}</span>
                      <span className="rounded-full bg-black/10 px-1.5 py-0.5 text-xs">{count}</span>
                    </Button>
                  ))}
                </div>
              ) : null}

              <div className="flex flex-wrap gap-2" role="group" aria-label={t("official.allStatuses")}>
                {(
                  [
                    { key: "all", label: t("official.allStatuses") },
                    { key: "OPEN", label: t("complaints.statusLabels.routed") },
                    { key: "IN_PROGRESS", label: t("complaints.statusLabels.under_review") },
                    { key: "REOPENED_L2", label: t("complaints.statusLabels.reopened_escalated") },
                    { key: "CLOSED", label: t("complaints.statusLabels.closed") },
                  ] as const
                ).map((item) => (
                  <Button
                    key={item.key}
                    size="sm"
                    variant={selectedStatus === item.key ? "secondary" : "ghost"}
                    onClick={() => setSelectedStatus(item.key)}
                  >
                    {item.label}
                  </Button>
                ))}
              </div>
            </div>

            {overviewQuery.isLoading ? (
              <p className="py-10 text-center text-sm text-ink-secondary">{t("app.loading")}</p>
            ) : (
              <div className="grid gap-5 lg:grid-cols-12">
                <div className="space-y-3 lg:col-span-7">
                  {cases.length === 0 ? (
                    <Card>
                      <CardContent className="py-10 text-center text-sm text-ink-secondary">
                        {t("official.emptyCases")}
                      </CardContent>
                    </Card>
                  ) : (
                    cases.map((item) => {
                      const portalStatus = backendToPortalStatus(
                        item.status,
                        item.escalation_level ?? 0,
                      );
                      const isSelected = selectedCaseId === item.case_id;
                      const isOpenStatus = item.status.toUpperCase() === "OPEN";
                      return (
                        <Card
                          key={item.case_id}
                          className={cn(
                            "transition-colors",
                            isSelected && "border-primary ring-2 ring-primary/20",
                          )}
                        >
                          <CardContent className="space-y-3 p-4">
                            <div className="flex flex-wrap items-start justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-2">
                                {item.rank ? (
                                  <span className="rounded-md bg-surface-muted px-2 py-0.5 font-mono text-xs font-bold text-ink-secondary">
                                    #{item.rank}
                                  </span>
                                ) : null}
                                <span className="font-mono text-base font-bold text-ink">
                                  {item.case_id}
                                </span>
                                <Badge variant={urgencyBadgeVariant(item.urgency)}>
                                  {String(item.urgency ?? "P2")}
                                </Badge>
                                <Badge variant={getPortalStatusBadgeVariant(portalStatus)}>
                                  {formatPortalStatusLabel(portalStatus, t)}
                                </Badge>
                              </div>

                              <Button
                                size="sm"
                                variant={isOpenStatus ? "primary" : "outline"}
                                disabled={openCaseMutation.isPending && isSelected}
                                onClick={() => handleOpenCase(item)}
                              >
                                <Eye className="h-4 w-4" aria-hidden="true" />
                                <span>
                                  {isOpenStatus ? t("official.openAndReview") : t("official.viewCase")}
                                </span>
                              </Button>
                            </div>

                            <p className="text-sm font-medium text-ink">
                              {item.issue_summary || formatServiceName(item.service)}
                            </p>

                            <div className="flex flex-wrap items-center gap-2 text-xs text-ink-secondary">
                              <Badge variant="primary">
                                {item.department ?? "General Grievance Desk"}
                              </Badge>
                              {item.assigned_queue ? (
                                <Badge variant="default">
                                  <Layers className="h-3 w-3" aria-hidden="true" />
                                  <span>{item.assigned_queue}</span>
                                </Badge>
                              ) : null}
                              <Badge variant="default">{formatServiceName(item.service)}</Badge>
                            </div>

                            <div className="flex flex-wrap items-center gap-4 text-xs text-ink-muted">
                              {item.ward_or_gp ? (
                                <span className="inline-flex items-center gap-1">
                                  <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
                                  <span>{item.ward_or_gp}</span>
                                </span>
                              ) : null}
                              {item.sla_hours ? (
                                <span className="inline-flex items-center gap-1">
                                  <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                                  <span>
                                    {t("official.slaLabel")}: {item.sla_hours}h
                                  </span>
                                </span>
                              ) : null}
                              {item.unique_reporter_count ? (
                                <span className="inline-flex items-center gap-1">
                                  <Users className="h-3.5 w-3.5" aria-hidden="true" />
                                  <span>
                                    {t("official.reportersLabel")}: {item.unique_reporter_count}
                                  </span>
                                </span>
                              ) : null}
                            </div>
                          </CardContent>
                        </Card>
                      );
                    })
                  )}
                </div>

                <div className="lg:col-span-5">
                  {selectedCase ? (
                    <Card className="sticky top-20">
                      <CardHeader className="space-y-2 border-b border-border-subtle">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <h2 className="font-mono text-xl font-bold text-ink">
                            {selectedCase.case_id}
                          </h2>
                          <Badge
                            variant={getPortalStatusBadgeVariant(
                              backendToPortalStatus(
                                selectedCase.status,
                                selectedCase.escalation_level ?? 0,
                              ),
                            )}
                          >
                            {formatPortalStatusLabel(
                              backendToPortalStatus(
                                selectedCase.status,
                                selectedCase.escalation_level ?? 0,
                              ),
                              t,
                            )}
                          </Badge>
                        </div>
                        <p className="text-sm text-ink">
                          {selectedCase.issue_summary || formatServiceName(selectedCase.service)}
                        </p>
                      </CardHeader>

                      <CardContent className="space-y-4 pt-4">
                        <div className="grid gap-3 rounded-xl border border-border-subtle bg-canvas p-3 text-xs sm:grid-cols-2">
                          <div>
                            <p className="text-ink-muted">{t("official.assignedDesk")}</p>
                            <p className="mt-0.5 font-mono font-semibold text-ink">
                              {selectedCase.assigned_queue ?? "DEFAULT_DESK"}
                            </p>
                          </div>
                          <div>
                            <p className="text-ink-muted">{t("official.departmentLabel")}</p>
                            <p className="mt-0.5 font-semibold text-ink">
                              {selectedCase.department ?? "General Grievance Desk"}
                            </p>
                          </div>
                          <div>
                            <p className="text-ink-muted">{t("official.serviceLabel")}</p>
                            <p className="mt-0.5 font-semibold text-ink">
                              {formatServiceName(selectedCase.service)}
                            </p>
                          </div>
                          <div>
                            <p className="text-ink-muted">{t("official.urgencyScore")}</p>
                            <p className="mt-0.5 font-semibold text-ink">
                              {String(selectedCase.urgency ?? "P2")} ·{" "}
                              {selectedCase.urgency_score ?? 50}/100
                            </p>
                          </div>
                        </div>

                        <div className="space-y-1 text-xs">
                          <p className="font-medium text-ink-muted">{t("official.locationLabel")}</p>
                          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border-subtle bg-canvas px-3 py-2">
                            <span className="text-ink">
                              {selectedCase.ward_or_gp ?? "GPS Pin Only"}
                              {selectedCase.lat != null && selectedCase.lon != null
                                ? ` (${selectedCase.lat.toFixed(5)}, ${selectedCase.lon.toFixed(5)})`
                                : ""}
                            </span>
                            {selectedCase.lat != null && selectedCase.lon != null ? (
                              <a
                                href={`https://www.openstreetmap.org/?mlat=${selectedCase.lat}&mlon=${selectedCase.lon}#map=16/${selectedCase.lat}/${selectedCase.lon}`}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 font-semibold text-primary underline"
                              >
                                <span>{t("official.openMap")}</span>
                                <ExternalLink className="h-3 w-3" aria-hidden="true" />
                              </a>
                            ) : null}
                          </div>
                        </div>

                        <div className="space-y-1.5">
                          <label
                            htmlFor="official-resolution-notes"
                            className="block text-xs font-semibold text-ink-secondary"
                          >
                            {t("official.notesLabel")}
                          </label>
                          <textarea
                            id="official-resolution-notes"
                            rows={2}
                            value={notes}
                            onChange={(e) => setNotes(e.target.value)}
                            placeholder={t("official.notesPlaceholder")}
                            className="w-full rounded-xl border border-border-subtle bg-canvas px-3 py-2 text-sm text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          />
                        </div>

                        <div className="flex flex-wrap gap-2">
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={updateStatusMutation.isPending}
                            onClick={() =>
                              updateStatusMutation.mutate({
                                caseId: selectedCase.case_id,
                                status: "IN_PROGRESS",
                                notes,
                              })
                            }
                          >
                            <Eye className="h-4 w-4" aria-hidden="true" />
                            <span>{t("official.markUnderReview")}</span>
                          </Button>

                          <Button
                            size="sm"
                            variant="primary"
                            disabled={updateStatusMutation.isPending}
                            onClick={() =>
                              updateStatusMutation.mutate({
                                caseId: selectedCase.case_id,
                                status: "CLOSED",
                                notes,
                              })
                            }
                          >
                            <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                            <span>{t("official.markClosed")}</span>
                          </Button>

                          <Button
                            size="sm"
                            variant="danger"
                            disabled={updateStatusMutation.isPending}
                            onClick={() =>
                              updateStatusMutation.mutate({
                                caseId: selectedCase.case_id,
                                status: "REOPENED_L2",
                                notes,
                              })
                            }
                          >
                            <AlertTriangle className="h-4 w-4" aria-hidden="true" />
                            <span>{t("official.escalateL2")}</span>
                          </Button>
                        </div>

                        {selectedCaseAudit.length > 0 ? (
                          <div className="space-y-2 border-t border-border-subtle pt-3">
                            <p className="text-xs font-bold text-ink">{t("official.auditTrail")}</p>
                            <ul className="space-y-1.5 text-xs text-ink-secondary">
                              {selectedCaseAudit.slice(0, 6).map((entry, idx) => (
                                <li
                                  key={entry.entry_id ?? `${idx}`}
                                  className="rounded-lg bg-canvas px-2.5 py-1.5"
                                >
                                  <span className="font-mono font-semibold text-ink">
                                    {entry.node_name}
                                  </span>{" "}
                                  · {entry.action}
                                  {entry.created_at ? (
                                    <span className="block text-[11px] text-ink-muted">
                                      {dateTimeFmt.format(new Date(entry.created_at))}
                                    </span>
                                  ) : null}
                                </li>
                              ))}
                            </ul>
                          </div>
                        ) : null}
                      </CardContent>
                    </Card>
                  ) : (
                    <Card>
                      <CardContent className="py-12 text-center text-sm text-ink-secondary">
                        {t("official.selectPrompt")}
                      </CardContent>
                    </Card>
                  )}
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-3">
            {hitlQueue.length === 0 ? (
              <Card>
                <CardContent className="py-10 text-center text-sm text-ink-secondary">
                  {t("official.emptyHitl")}
                </CardContent>
              </Card>
            ) : (
              hitlQueue.map((item: HitlItem) => (
                <Card key={item.thread_id}>
                  <CardContent className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-sm font-bold text-ink">
                          {item.thread_id}
                        </span>
                        <Badge variant="warning">{item.interrupt_type}</Badge>
                        {item.master_case_id ? (
                          <Badge variant="info">{item.master_case_id}</Badge>
                        ) : null}
                      </div>
                      <p className="text-xs text-ink-secondary">
                        {JSON.stringify(item.interrupt ?? {}).slice(0, 220)}
                      </p>
                    </div>
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={resolveHitlMutation.isPending}
                      onClick={() =>
                        resolveHitlMutation.mutate({
                          threadId: item.thread_id,
                          action: "confirm",
                        })
                      }
                    >
                      <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                      <span>{t("official.confirmHitl")}</span>
                    </Button>
                  </CardContent>
                </Card>
              ))
            )}
          </div>
        )}
      </main>
    </div>
  );
}
