"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  Building2,
  Calendar,
  CheckCircle2,
  Clock,
  ExternalLink,
  Eye,
  FileText,
  Gavel,
  Layers,
  Lock,
  LogOut,
  MapPin,
  MessageSquarePlus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  ShieldCheck,
  Sparkles,
  Users,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { z } from "zod";
import { AppError } from "@/core/api/errors";
import { apiFetch } from "@/core/api/http";
import {
  findPortalBySlugOrDepartment,
  GOVERNMENT_PORTALS,
  inferRoleFromDepartment,
  type GovernmentPortalDef,
} from "@/core/official/portals";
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
  metadata: z
    .object({
      officer_notes: z
        .array(
          z.object({
            note_id: z.string().optional(),
            operator_id: z.string().optional(),
            role: z.string().optional(),
            note: z.string(),
            status: z.string().optional(),
            created_at: z.string().optional(),
          }),
        )
        .optional(),
      escalated_to_dm: z.boolean().optional(),
      dm_closed: z.boolean().optional(),
      reopen_locked: z.boolean().optional(),
      assigned_official_id: z.string().optional(),
      last_resolved_by: z.string().optional(),
      dm_escalation_reason: z.string().optional(),
      dm_directive: z.string().optional(),
      dm_review_status: z.string().optional(),
      resolution_notes: z.string().optional(),
      resolution_report: z
        .object({
          report_en: z.string().optional(),
          report_hi: z.string().optional(),
          resolution_notes: z.string().optional(),
          operator_id: z.string().optional(),
          round: z.number().optional(),
          generated_at: z.string().optional(),
        })
        .optional(),
      citizen_verification: z
        .object({
          status: z.string().optional(),
          round: z.number().optional(),
          comment: z.string().optional(),
          reopen_reason: z.string().optional(),
          reopen_count: z.number().optional(),
          escalated_to_dm: z.boolean().optional(),
          can_reopen: z.boolean().optional(),
          resolved_by_operator_id: z.string().optional(),
          routed_to_operator: z.string().optional(),
          updated_at: z.string().optional(),
        })
        .optional(),
    })
    .passthrough()
    .optional(),
  followups: z
    .array(
      z.object({
        request_id: z.string(),
        requested_by: z.string(),
        operator_id: z.string(),
        prompt: z.string(),
        prompt_hi: z.string().optional(),
        requested_items: z.array(z.string()).default([]),
        status: z.string(),
        citizen_reply_text: z.string().nullish(),
        citizen_attachments: z
          .array(
            z.object({
              filename: z.string().optional(),
              media_type: z.string().optional(),
              caption: z.string().nullish(),
            }),
          )
          .default([]),
        created_at: z.string(),
        fulfilled_at: z.string().nullish(),
      }),
    )
    .optional()
    .default([]),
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

const DmAuditItemSchema = z
  .object({
    event_id: z.string().optional(),
    case_id: z.string().optional(),
    event_type: z.string().optional(),
    severity: z.string().optional(),
    summary: z.string().optional(),
    payload: z.record(z.string(), z.unknown()).optional(),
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
      dm_escalated_cases: z.number().default(0),
      p0_incidents: z.number().default(0),
      total_dispatches: z.number().default(0),
      by_department: z.record(z.string(), z.number()).default({}),
      by_urgency: z.record(z.string(), z.number()).default({}),
    })
    .default({
      total_master_cases: 0,
      active_master_cases: 0,
      reopened_l2_cases: 0,
      dm_escalated_cases: 0,
      p0_incidents: 0,
      total_dispatches: 0,
      by_department: {},
      by_urgency: {},
    }),
  cases: z.array(OfficialCaseSchema).default([]),
  p0_incidents: z.array(z.record(z.string(), z.unknown())).default([]),
  hitl_queue: z.array(HitlItemSchema).default([]),
  dm_audit_feed: z.array(DmAuditItemSchema).default([]),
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

const RequestInfoResponseSchema = z.object({
  request: z.record(z.string(), z.unknown()),
  case: OfficialCaseSchema.optional(),
});

const AgentAuditResponseSchema = z.object({
  needs_followup: z.boolean(),
  rationale: z.string().nullish(),
  created_request: z.record(z.string(), z.unknown()).nullish(),
});

const OfficialMeSchema = z.object({
  operator_id: z.string(),
  department: z.string(),
  role: z.string().optional(),
});

function backendToPortalStatus(rawStatus: string, escalationLevel = 0): string {
  const upper = rawStatus.toUpperCase();
  if (upper === "CLOSED" || upper === "RESOLVED") return "closed";
  if (upper === "REOPENED_L2" || upper === "ESCALATED_DM" || upper.includes("REOPEN")) {
    return "reopened_escalated";
  }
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

function getCitizenVerificationMeta(status: string | undefined): {
  variant: BadgeProps["variant"];
  labelKey: string;
} | null {
  const upper = String(status ?? "").toUpperCase();
  if (upper === "DM_FINAL_CLOSED") return { variant: "success", labelKey: "official.cvDmFinalClosed" };
  if (upper === "SATISFIED") return { variant: "success", labelKey: "official.cvSatisfied" };
  if (upper === "VERIFYING") return { variant: "info", labelKey: "official.cvVerifying" };
  if (upper === "ESCALATED_DM") return { variant: "danger", labelKey: "official.cvEscalatedDm" };
  if (upper === "REOPENED") return { variant: "warning", labelKey: "official.cvReopened" };
  if (upper === "PENDING") return { variant: "warning", labelKey: "official.cvPending" };
  return null;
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

function computeCreatedDisplay(
  createdAt: string | null | undefined,
  referenceNowMs: number,
  dateFmt: Intl.DateTimeFormat,
): { formattedDate: string; daysPassed: number } | null {
  if (!createdAt) return null;
  const parsedMs = Date.parse(createdAt);
  if (!Number.isFinite(parsedMs)) return null;
  const effectiveRefMs = referenceNowMs > 0 ? referenceNowMs : parsedMs;
  const daysPassed = Math.max(0, Math.floor((effectiveRefMs - parsedMs) / 86_400_000));
  return {
    formattedDate: dateFmt.format(new Date(parsedMs)),
    daysPassed,
  };
}

export function OfficialPortalView({
  portalSlug,
}: {
  portalSlug?: string;
} = {}): React.ReactElement {
  const router = useRouter();
  const t = useTranslations();
  const queryClient = useQueryClient();
  const locale = usePortalPreferences((s) => s.locale);
  const { data: config } = usePortalConfig();

  const [activeTab, setActiveTab] = React.useState<"cases" | "hitl" | "dm_audit">("cases");
  const [selectedDept, setSelectedDept] = React.useState<string>("all");
  const [selectedStatus, setSelectedStatus] = React.useState<string>(
    portalSlug === "dm" ? "ESCALATED_DM" : "all",
  );
  const [simulateDays, setSimulateDays] = React.useState<number>(0);
  const [selectedCaseId, setSelectedCaseId] = React.useState<string | null>(null);
  const [caseSearch, setCaseSearch] = React.useState("");
  const caseDetailRef = React.useRef<HTMLDivElement>(null);
  const [notes, setNotes] = React.useState<string>("");
  const [followupPrompt, setFollowupPrompt] = React.useState<string>("");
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
    queryKey: [
      "official-overview",
      meQuery.data?.department ?? "",
      meQuery.data?.operator_id ?? "",
      selectedDept,
      selectedStatus,
      simulateDays,
    ],
    enabled: Boolean(meQuery.data),
    queryFn: () => {
      const sp = new URLSearchParams();
      if (selectedDept !== "all") sp.set("department", selectedDept);
      if (selectedStatus !== "all") sp.set("status", selectedStatus);
      if (simulateDays > 0) sp.set("simulate_days", String(simulateDays));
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

  const switchPortalMutation = useMutation({
    mutationFn: async (portal: GovernmentPortalDef) => {
      await apiFetch("/api/official/auth/login", OfficialMeSchema, {
        method: "POST",
        body: {
          operator_id: portal.operatorId,
          passcode: "1076",
          department: portal.department,
        },
      });
      return portal;
    },
    onSuccess: async (portal) => {
      setSelectedCaseId(null);
      setBanner(null);
      setSelectedDept("all");
      setSelectedStatus(portal.role === "DM" ? "ESCALATED_DM" : "all");
      await queryClient.invalidateQueries({ queryKey: ["official-me"] });
      await queryClient.invalidateQueries({ queryKey: ["official-overview"] });
      router.push(portal.href);
    },
    onError: (err) => {
      setBanner({
        tone: "danger",
        text: err instanceof Error ? err.message : t("errors.server"),
      });
    },
  });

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
    onSuccess: (_data, vars) => {
      setNotes("");
      setBanner({
        tone: "success",
        text:
          vars.status === "CLOSED"
            ? t("official.statusResolvedNotice")
            : t("official.statusUpdated"),
      });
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

  const saveNoteMutation = useMutation({
    mutationFn: (vars: { caseId: string; note: string }) =>
      apiFetch(
        `/api/official/cases/${encodeURIComponent(vars.caseId)}/notes`,
        z.object({ case: OfficialCaseSchema }),
        {
          method: "POST",
          body: { note: vars.note.trim() },
        },
      ),
    onSuccess: () => {
      setNotes("");
      setBanner({ tone: "success", text: t("official.noteSaved") });
      void queryClient.invalidateQueries({ queryKey: ["official-overview"] });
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

  const requestInfoMutation = useMutation({
    mutationFn: (vars: { caseId: string; prompt: string }) =>
      apiFetch(
        `/api/official/cases/${encodeURIComponent(vars.caseId)}/request-info`,
        RequestInfoResponseSchema,
        {
          method: "POST",
          body: {
            prompt: vars.prompt.trim(),
            let_agent_refine: true,
          },
        },
      ),
    onSuccess: () => {
      setFollowupPrompt("");
      setBanner({ tone: "success", text: t("official.followupSentNotice") });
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

  const agentAuditMutation = useMutation({
    mutationFn: (caseId: string) =>
      apiFetch(
        `/api/official/cases/${encodeURIComponent(caseId)}/agent-audit`,
        AgentAuditResponseSchema,
        {
          method: "POST",
          body: {},
        },
      ),
    onSuccess: (res) => {
      setBanner({
        tone: res.needs_followup ? "success" : "info",
        text: res.needs_followup
          ? t("official.followupAgentCreatedNotice")
          : t("official.followupNoMissingNotice"),
      });
      void queryClient.invalidateQueries({ queryKey: ["official-overview"] });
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
  const searchTerm = caseSearch.trim().toLocaleLowerCase();
  const visibleCases = searchTerm
    ? cases.filter((item) =>
        [item.case_id, item.issue_summary, item.department, item.service, item.ward_or_gp]
          .some((value) => value?.toLocaleLowerCase().includes(searchTerm)),
      )
    : cases;
  const dashboard = data?.dashboard;
  const hitlQueue = data?.hitl_queue ?? [];
  const dmAuditFeed = data?.dm_audit_feed ?? [];
  const auditLedger = data?.audit_ledger ?? [];

  const departments = Object.entries(dashboard?.by_department ?? {}).sort(
    (a, b) => b[1] - a[1],
  );
  const underReviewCount = cases.filter((c) => c.status.toUpperCase() === "IN_PROGRESS").length;

  const selectedCase: OfficialCase | undefined = cases.find((c) => c.case_id === selectedCaseId);
  React.useEffect(() => {
    if (selectedCaseId && window.matchMedia("(max-width: 1023px)").matches) {
      caseDetailRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, [selectedCaseId]);
  const selectedCaseAudit = selectedCase
    ? auditLedger.filter((entry) => entry.case_id === selectedCase.case_id)
    : [];

  const dateTimeFmt = React.useMemo(
    () => new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }),
    [locale],
  );
  const dateOnlyFmt = React.useMemo(
    () => new Intl.DateTimeFormat(locale, { dateStyle: "medium" }),
    [locale],
  );
  const effectiveReferenceMs =
    (overviewQuery.dataUpdatedAt > 0 ? overviewQuery.dataUpdatedAt : 0) +
    simulateDays * 86_400_000;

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
  const effectiveRole = officialSession.role ?? inferRoleFromDepartment(officialSession.department);
  const isDmSession = effectiveRole === "DM";
  const isScopedDesk = effectiveRole === "DEPARTMENT_OFFICER";
  const activePortalDef =
    findPortalBySlugOrDepartment(portalSlug) ??
    findPortalBySlugOrDepartment(officialSession.department);
  const portalTitle = activePortalDef
    ? locale === "hi"
      ? activePortalDef.title_i18n.hi
      : activePortalDef.title_i18n.en
    : t("official.title");
  const portalSubtitle = activePortalDef
    ? locale === "hi"
      ? activePortalDef.subtitle_i18n.hi
      : activePortalDef.subtitle_i18n.en
    : t("official.subtitle");

  const handleOpenCase = (item: OfficialCase) => {
    setSelectedCaseId(item.case_id);
    setBanner(null);
    openCaseMutation.mutate(item.case_id);
  };

  return (
    <div className="flex min-h-dvh flex-col bg-canvas text-ink">
      <header className="relative z-30 border-b border-border-subtle bg-surface/95 backdrop-blur lg:sticky lg:top-0">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-3">
            <span
              className={cn(
                "flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-sm font-bold",
                isDmSession
                  ? "bg-danger text-white"
                  : "bg-primary text-primary-foreground",
              )}
            >
              {isDmSession ? "DM" : "JS"}
            </span>
            <div>
              <h1 className="text-base font-bold text-ink sm:text-lg">{portalTitle}</h1>
              <p className="hidden text-xs text-ink-secondary sm:block">{portalSubtitle}</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={isDmSession ? "danger" : "info"}>
              {t("official.operatorBadge", { id: officialSession.operator_id })}
            </Badge>
            {isDmSession ? (
              <Badge variant="danger">{t("official.dmRoleBadge")}</Badge>
            ) : isScopedDesk ? (
              <Badge variant="primary">{officialSession.department}</Badge>
            ) : null}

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

        {config?.auth.demoBanner ? (
          <details className="border-t border-border-subtle bg-surface-muted/60 px-4 py-2">
            <summary className="mx-auto max-w-7xl cursor-pointer py-1 text-xs font-semibold text-ink-secondary">
              {t("official.portalSwitcherLabel")}
            </summary>
            <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-2 pb-1 pt-2 text-xs">
              {GOVERNMENT_PORTALS.filter((p) =>
                ["dm", "electricity", "water", "drainage", "roads", "sanitation", "all"].includes(
                  p.slug,
                ),
              ).map((portal) => {
                const isCurrent =
                  (portal.role === "DM" && isDmSession) ||
                  (portal.role !== "DM" &&
                    officialSession.department.toLowerCase() === portal.department.toLowerCase());
                return (
                  <Button
                    key={portal.id}
                    size="sm"
                    variant={
                      isCurrent ? (portal.role === "DM" ? "danger" : "primary") : "outline"
                    }
                    className="min-h-10 px-3 text-xs"
                    disabled={switchPortalMutation.isPending}
                    onClick={() => switchPortalMutation.mutate(portal)}
                  >
                    {portal.role === "DM" ? (
                      <Gavel className="h-3 w-3" aria-hidden="true" />
                    ) : null}
                    <span>{locale === "hi" ? portal.title_i18n.hi : portal.title_i18n.en}</span>
                  </Button>
                );
              })}
            </div>
          </details>
        ) : null}
      </header>

      <main className="mx-auto w-full max-w-7xl flex-1 space-y-6 p-4 sm:p-6">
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

        <div className="flex flex-wrap items-end justify-between gap-3 rounded-2xl border border-border-subtle bg-surface px-5 py-5 sm:px-6">
          <div className="max-w-2xl">
            <p className="text-xs font-bold uppercase tracking-wider text-primary">{t("official.workspaceEyebrow")}</p>
            <h2 className="mt-1 text-2xl font-bold tracking-tight text-ink">{t("official.workspaceTitle")}</h2>
            <p className="mt-1 text-sm text-ink-secondary">{t("official.workspaceHelp")}</p>
          </div>
        </div>

        {overviewQuery.isError ? (
          <Alert tone="danger" className="flex flex-wrap items-center justify-between gap-3">
            <span>{t("official.overviewError")}</span>
            <Button size="sm" variant="outline" onClick={() => void overviewQuery.refetch()}>{t("app.retry")}</Button>
          </Alert>
        ) : null}

        <section
          aria-label={t("official.workspaceTitle")}
          className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5"
        >
          <Card className="border-t-4 border-t-primary">
            <CardContent className="p-4">
              <p className="text-xs font-medium text-ink-muted">{t("official.kpiTotal")}</p>
              <p className="mt-1 text-2xl font-bold text-ink">
                {dashboard?.total_master_cases ?? "—"}
              </p>
            </CardContent>
          </Card>
          <Card className="border-t-4 border-t-primary">
            <CardContent className="p-4">
              <p className="text-xs font-medium text-ink-muted">{t("official.kpiActive")}</p>
              <p className="mt-1 text-2xl font-bold text-primary">
                {dashboard?.active_master_cases ?? "—"}
              </p>
            </CardContent>
          </Card>
          <Card className="border-t-4 border-t-warning">
            <CardContent className="p-4">
              <p className="text-xs font-medium text-ink-muted">{t("official.kpiUnderReview")}</p>
              <p className="mt-1 text-2xl font-bold text-warning">{data ? underReviewCount : "—"}</p>
            </CardContent>
          </Card>
          <Card className="border-t-4 border-t-danger">
            <CardContent className="p-4">
              <p className="text-xs font-medium text-ink-muted">{t("official.kpiEscalated")}</p>
              <p className="mt-1 text-2xl font-bold text-danger">
                {dashboard ? dashboard.reopened_l2_cases + dashboard.p0_incidents : "—"}
              </p>
            </CardContent>
          </Card>
          <Card className="border-t-4 border-t-info">
            <CardContent className="p-4">
              <p className="text-xs font-medium text-ink-muted">{t("official.kpiHitl")}</p>
              <p className="mt-1 text-2xl font-bold text-info">{data ? hitlQueue.length : "—"}</p>
            </CardContent>
          </Card>
        </section>

        <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-border-subtle bg-surface p-2" role="group" aria-label={t("official.workspaceTitle")}>
          <Button
            size="sm"
            variant={activeTab === "cases" ? "primary" : "outline"}
            aria-pressed={activeTab === "cases"}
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
            aria-pressed={activeTab === "hitl"}
            onClick={() => setActiveTab("hitl")}
          >
            <ShieldCheck className="h-4 w-4" aria-hidden="true" />
            <span>
              {t("official.tabHitl")} ({hitlQueue.length})
            </span>
          </Button>
          <Button
            size="sm"
            variant={activeTab === "dm_audit" ? "danger" : "outline"}
            aria-pressed={activeTab === "dm_audit"}
            onClick={() => setActiveTab("dm_audit")}
          >
            <Gavel className="h-4 w-4" aria-hidden="true" />
            <span>
              {t("official.tabDmAudit")} ({dmAuditFeed.length})
            </span>
          </Button>
        </div>

        {activeTab === "cases" ? (
          <div className="space-y-4">
            <div className="space-y-4 rounded-2xl border border-border-subtle bg-surface p-4 shadow-sm">
              <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-end">
                <div>
                  <h3 className="font-bold text-ink">{t("official.queueTitle")}</h3>
                  <p className="mt-1 text-xs text-ink-secondary">{t("official.queueHelp")}</p>
                </div>
                <div className="w-full sm:max-w-xs">
                  <label htmlFor="official-case-search" className="sr-only">{t("official.searchCases")}</label>
                  <div className="relative">
                    <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted" aria-hidden="true" />
                    <input id="official-case-search" type="search" value={caseSearch} onChange={(e) => setCaseSearch(e.target.value)} placeholder={t("official.searchCases")} className="min-h-11 w-full rounded-xl border border-border-subtle bg-canvas py-2 pe-3 ps-10 text-sm text-ink" />
                  </div>
                </div>
              </div>
              {!isScopedDesk ? (
                <div className="flex flex-wrap gap-2" role="group" aria-label={t("official.departmentLabel")}>
                  <Button
                    size="sm"
                    variant={selectedDept === "all" ? "primary" : "outline"}
                    aria-pressed={selectedDept === "all"}
                    onClick={() => setSelectedDept("all")}
                  >
                    {t("official.allDepartments")}
                  </Button>
                  {departments.map(([deptName, count]) => (
                    <Button
                      key={deptName}
                      size="sm"
                      variant={selectedDept === deptName ? "primary" : "outline"}
                      aria-pressed={selectedDept === deptName}
                      onClick={() => setSelectedDept(deptName)}
                    >
                      <span>{deptName}</span>
                      <span className="rounded-full bg-black/10 px-1.5 py-0.5 text-xs">{count}</span>
                    </Button>
                  ))}
                </div>
              ) : null}

              <div className="flex flex-wrap items-end gap-3 border-t border-border-subtle pt-4">
                <div className="min-w-48 flex-1 sm:flex-none">
                  <label htmlFor="official-status-filter" className="mb-1.5 block text-xs font-semibold text-ink-secondary">{t("official.statusFilterLabel")}</label>
                  <select id="official-status-filter" value={selectedStatus} onChange={(e) => setSelectedStatus(e.target.value)} className="min-h-10 w-full rounded-xl border border-border-subtle bg-canvas px-3 text-sm text-ink">
                    <option value="all">{t("official.allStatuses")}</option>
                    <option value="ESCALATED_DM">{t("official.dmEscalatedFilter")}</option>
                    <option value="REOPENED_L2">{t("complaints.statusLabels.reopened_escalated")}</option>
                    <option value="OPEN">{t("complaints.statusLabels.routed")}</option>
                    <option value="IN_PROGRESS">{t("complaints.statusLabels.under_review")}</option>
                    <option value="CLOSED">{t("complaints.statusLabels.closed")}</option>
                  </select>
                </div>

                <div className="flex flex-col gap-1.5">
                  <label
                    htmlFor="official-aging-preview"
                    className="text-xs font-semibold text-ink-secondary"
                  >
                    {t("official.agingPreviewLabel")}
                  </label>
                  <select
                    id="official-aging-preview"
                    value={simulateDays}
                    onChange={(e) => setSimulateDays(Number(e.target.value))}
                    className="min-h-10 rounded-xl border border-border-subtle bg-canvas px-3 text-sm text-ink"
                  >
                    <option value={0}>{t("official.agingToday")}</option>
                    <option value={7}>+7d</option>
                    <option value={15}>+15d</option>
                    <option value={30}>+30d</option>
                  </select>
                </div>
              </div>
            </div>

            {overviewQuery.isLoading ? (
              <p className="py-10 text-center text-sm text-ink-secondary">{t("app.loading")}</p>
            ) : overviewQuery.isError && !data ? null : (
              <div className="grid items-start gap-5 lg:grid-cols-12">
                <div className="space-y-3 lg:col-span-7">
                  {visibleCases.length === 0 ? (
                    <Card>
                      <CardContent className="py-10 text-center text-sm text-ink-secondary">
                        {searchTerm ? t("official.noSearchResults") : t("official.emptyCases")}
                      </CardContent>
                    </Card>
                  ) : (
                    visibleCases.map((item) => {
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
                                  {String(item.urgency ?? "P2")} · {item.urgency_score ?? 45}/100
                                </Badge>
                                <Badge variant={getPortalStatusBadgeVariant(portalStatus)}>
                                  {formatPortalStatusLabel(portalStatus, t)}
                                </Badge>
                                {(() => {
                                  const cvMeta = getCitizenVerificationMeta(
                                    item.metadata?.citizen_verification?.status,
                                  );
                                  return cvMeta ? (
                                    <Badge variant={cvMeta.variant}>{t(cvMeta.labelKey)}</Badge>
                                  ) : null;
                                })()}
                                <Badge variant={item.daily_urgency_escalation ? "warning" : "default"}>
                                  +{(item.daily_urgency_increment ?? 1).toFixed(0)}/d{" "}
                                  {item.daily_urgency_escalation
                                    ? t("official.agingEscalating")
                                    : t("official.agingAntiStarvation")}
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
                              {item.metadata?.assigned_official_id &&
                              item.status.toUpperCase() === "REOPENED_L2" ? (
                                <Badge variant="warning">
                                  {t("official.returnedToResolverTag", {
                                    id: item.metadata.assigned_official_id,
                                  })}
                                </Badge>
                              ) : null}
                              <Badge variant="default">{formatServiceName(item.service)}</Badge>
                            </div>

                            <div className="flex flex-wrap items-center gap-4 text-xs text-ink-muted">
                              {(() => {
                                const createdInfo = computeCreatedDisplay(
                                  item.created_at,
                                  effectiveReferenceMs,
                                  dateOnlyFmt,
                                );
                                if (!createdInfo) return null;
                                return (
                                  <span className="inline-flex items-center gap-1 font-medium text-ink-secondary">
                                    <Calendar className="h-3.5 w-3.5" aria-hidden="true" />
                                    <span>
                                      {t("official.createdWithDays", {
                                        date: createdInfo.formattedDate,
                                        days: createdInfo.daysPassed,
                                      })}
                                    </span>
                                  </span>
                                );
                              })()}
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

                <div ref={caseDetailRef} className="scroll-mt-4 lg:col-span-5">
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
                        {(() => {
                          const cv = selectedCase.metadata?.citizen_verification;
                          const cvMeta = getCitizenVerificationMeta(cv?.status);
                          if (!cvMeta) return null;
                          return (
                            <div className="flex flex-wrap items-center gap-2">
                              <Badge variant={cvMeta.variant}>{t(cvMeta.labelKey)}</Badge>
                              {cv?.comment || cv?.reopen_reason ? (
                                <span className="text-xs text-ink-secondary">
                                  {cv.reopen_reason ?? cv.comment}
                                </span>
                              ) : null}
                            </div>
                          );
                        })()}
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
                              {selectedCase.urgency_score ?? 50}/100{" "}
                              <span className="text-[11px] font-normal text-ink-secondary">
                                (+{(selectedCase.daily_urgency_increment ?? 1).toFixed(1)}/d{" "}
                                {selectedCase.daily_urgency_escalation
                                  ? t("official.agingEscalating")
                                  : t("official.agingAntiStarvation")}
                                  {(selectedCase.daily_urgency_added ?? 0) > 0
                                    ? ` · +${selectedCase.daily_urgency_added} (${selectedCase.days_unseen ?? 0}d)`
                                    : ""}
                                  )
                                </span>
                              </p>
                            </div>
                          {(() => {
                            const createdInfo = computeCreatedDisplay(
                              selectedCase.created_at,
                              effectiveReferenceMs,
                              dateTimeFmt,
                            );
                            if (!createdInfo) return null;
                            return (
                              <div className="sm:col-span-2 border-t border-border-subtle pt-2">
                                <p className="text-ink-muted">{t("official.createdAtLabel")}</p>
                                <p className="mt-0.5 inline-flex items-center gap-1.5 font-semibold text-ink">
                                  <Calendar className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                                  <span>
                                    {t("official.createdDetailValue", {
                                      date: createdInfo.formattedDate,
                                      days: createdInfo.daysPassed,
                                    })}
                                  </span>
                                </p>
                              </div>
                            );
                          })()}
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
                          {notes.trim().length < 5 ? (
                            <p className="text-[11px] text-warning">
                              {isDmSession
                                ? t("official.dmDirectiveHint")
                                : t("official.notesRequiredHint")}
                            </p>
                          ) : null}
                        </div>

                        {(() => {
                          const cv = selectedCase.metadata?.citizen_verification;
                          const isEscDm =
                            selectedCase.status.toUpperCase() === "ESCALATED_DM" ||
                            Boolean(selectedCase.metadata?.escalated_to_dm);
                          const isDmLockedClosed = Boolean(
                            selectedCase.metadata?.dm_closed ||
                              selectedCase.metadata?.reopen_locked,
                          );
                          const blockedForDeptOfficer =
                            !isDmSession && (isEscDm || isDmLockedClosed);

                          return (
                            <div className="space-y-3">
                              {cv && (cv.reopen_count ?? 0) > 0 && (cv.reopen_reason || cv.comment) ? (
                                <div className="rounded-xl border border-danger/30 bg-danger/5 px-3 py-2.5 text-xs">
                                  <p className="font-bold text-danger">
                                    {t("official.citizenRejectionBannerTitle")}
                                  </p>
                                  <p className="mt-0.5 text-ink">
                                    &ldquo;{cv.reopen_reason ?? cv.comment}&rdquo;
                                  </p>
                                  <p className="mt-1 text-[11px] text-ink-secondary">
                                    {(cv.reopen_count ?? 0) >= 2
                                      ? t("official.citizenRejectionSecondHint")
                                      : t("official.citizenRejectionFirstHint")}
                                  </p>
                                </div>
                              ) : null}

                              {isDmLockedClosed ? (
                                <div className="flex items-center gap-2 rounded-xl border border-success/40 bg-success-soft/30 px-3 py-2 text-xs font-medium text-ink">
                                  <Lock className="h-4 w-4 shrink-0 text-success" aria-hidden="true" />
                                  <span>{t("official.dmPermanentlyLockedTag")}</span>
                                </div>
                              ) : null}

                              {blockedForDeptOfficer ? (
                                <Alert tone="danger" className="text-xs">
                                  {t("official.dmLockedForDeptAlert")}
                                </Alert>
                              ) : null}

                              <div className="flex flex-wrap gap-2">
                                <Button
                                  size="sm"
                                  variant="outline"
                                  disabled={
                                    blockedForDeptOfficer ||
                                    saveNoteMutation.isPending ||
                                    notes.trim().length < 2
                                  }
                                  onClick={() =>
                                    saveNoteMutation.mutate({
                                      caseId: selectedCase.case_id,
                                      note: notes,
                                    })
                                  }
                                >
                                  <Save className="h-4 w-4" aria-hidden="true" />
                                  <span>{t("official.saveNoteBtn")}</span>
                                </Button>

                                <Button
                                  size="sm"
                                  variant="outline"
                                  disabled={blockedForDeptOfficer || updateStatusMutation.isPending}
                                  onClick={() =>
                                    updateStatusMutation.mutate({
                                      caseId: selectedCase.case_id,
                                      status: "IN_PROGRESS",
                                      notes,
                                    })
                                  }
                                >
                                  <Eye className="h-4 w-4" aria-hidden="true" />
                                  <span>
                                    {isDmSession
                                      ? t("official.dmDecisionTakeUp")
                                      : t("official.markUnderReview")}
                                  </span>
                                </Button>

                                <Button
                                  size="sm"
                                  variant={isDmSession ? "danger" : "primary"}
                                  disabled={
                                    blockedForDeptOfficer ||
                                    updateStatusMutation.isPending ||
                                    notes.trim().length < 5
                                  }
                                  onClick={() =>
                                    updateStatusMutation.mutate({
                                      caseId: selectedCase.case_id,
                                      status: "CLOSED",
                                      notes,
                                    })
                                  }
                                >
                                  {isDmSession ? (
                                    <Gavel className="h-4 w-4" aria-hidden="true" />
                                  ) : (
                                    <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                                  )}
                                  <span>
                                    {isDmSession
                                      ? t("official.dmDecisionFinalClose")
                                      : t("official.markClosed")}
                                  </span>
                                </Button>

                                {isDmSession ? (
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    disabled={updateStatusMutation.isPending}
                                    onClick={() =>
                                      updateStatusMutation.mutate({
                                        caseId: selectedCase.case_id,
                                        status: "REOPENED_L2",
                                        notes,
                                      })
                                    }
                                  >
                                    <RotateCcw className="h-4 w-4" aria-hidden="true" />
                                    <span>{t("official.dmDecisionRemand")}</span>
                                  </Button>
                                ) : (
                                  <Button
                                    size="sm"
                                    variant="danger"
                                    disabled={blockedForDeptOfficer || updateStatusMutation.isPending}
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
                                )}
                              </div>
                            </div>
                          );
                        })()}

                        {selectedCase.metadata?.resolution_report ? (
                          <div className="space-y-1.5 rounded-xl border border-success/40 bg-success-soft/30 p-3 text-xs">
                            <p className="flex items-center gap-1.5 font-bold text-ink">
                              <CheckCircle2 className="h-4 w-4 text-success" aria-hidden="true" />
                              <span>{t("official.resolutionReportTitle")}</span>
                            </p>
                            <p className="whitespace-pre-line text-ink">
                              {locale === "hi"
                                ? selectedCase.metadata.resolution_report.report_hi ||
                                  selectedCase.metadata.resolution_report.report_en
                                : selectedCase.metadata.resolution_report.report_en ||
                                  selectedCase.metadata.resolution_report.report_hi}
                            </p>
                          </div>
                        ) : selectedCase.status.toUpperCase() === "CLOSED" ? (
                          <div className="rounded-xl border border-info/30 bg-info-soft/30 px-3 py-2 text-xs text-info">
                            {t("official.resolutionReportGenerating")}
                          </div>
                        ) : null}

                        {selectedCase.metadata?.officer_notes &&
                        selectedCase.metadata.officer_notes.length > 0 ? (
                          <div className="space-y-1.5 border-t border-border-subtle pt-3">
                            <p className="text-xs font-bold text-ink">
                              {t("official.savedNotesTitle")}
                            </p>
                            <ul className="space-y-1.5 text-xs">
                              {selectedCase.metadata.officer_notes.map((n, idx) => (
                                <li
                                  key={n.note_id ?? `${idx}`}
                                  className="rounded-lg border border-border-subtle bg-canvas px-2.5 py-1.5 text-ink-secondary"
                                >
                                  <p className="text-ink">{n.note}</p>
                                  <span className="text-[10px] text-ink-muted">
                                    {n.operator_id ?? "official"}
                                    {n.created_at
                                      ? ` · ${dateTimeFmt.format(new Date(n.created_at))}`
                                      : ""}
                                  </span>
                                </li>
                              ))}
                            </ul>
                          </div>
                        ) : null}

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

                        <div className="space-y-2.5 border-t border-border-subtle pt-3">
                          <label
                            htmlFor="official-followup-prompt"
                            className="flex items-center gap-1.5 text-xs font-bold text-ink"
                          >
                            <MessageSquarePlus className="h-4 w-4 text-primary" aria-hidden="true" />
                            <span>{t("official.followupSectionTitle")}</span>
                          </label>

                          <div className="flex flex-wrap gap-1.5">
                            {[
                              t("official.followupPresetPhoto"),
                              t("official.followupPresetBill"),
                              t("official.followupPresetLandmark"),
                            ].map((preset) => (
                              <button
                                key={preset}
                                type="button"
                                onClick={() => setFollowupPrompt(preset)}
                                className="rounded-full border border-border-subtle bg-canvas px-2.5 py-1 text-[11px] font-medium text-ink-secondary hover:bg-surface-muted hover:text-ink cursor-pointer"
                              >
                                + {preset}
                              </button>
                            ))}
                          </div>

                          <textarea
                            id="official-followup-prompt"
                            rows={2}
                            value={followupPrompt}
                            onChange={(e) => setFollowupPrompt(e.target.value)}
                            placeholder={t("official.followupPlaceholder")}
                            className="w-full rounded-xl border border-border-subtle bg-canvas px-3 py-2 text-sm text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          />

                          <div className="flex flex-wrap gap-2">
                            <Button
                              size="sm"
                              variant="primary"
                              disabled={
                                (!isDmSession &&
                                  (selectedCase.status.toUpperCase() === "ESCALATED_DM" ||
                                    Boolean(selectedCase.metadata?.escalated_to_dm) ||
                                    Boolean(selectedCase.metadata?.dm_closed) ||
                                    Boolean(selectedCase.metadata?.reopen_locked))) ||
                                requestInfoMutation.isPending ||
                                followupPrompt.trim().length < 2
                              }
                              onClick={() =>
                                requestInfoMutation.mutate({
                                  caseId: selectedCase.case_id,
                                  prompt: followupPrompt,
                                })
                              }
                            >
                              <MessageSquarePlus className="h-4 w-4" aria-hidden="true" />
                              <span>{t("official.followupSendBtn")}</span>
                            </Button>

                            <Button
                              size="sm"
                              variant="outline"
                              disabled={
                                (!isDmSession &&
                                  (selectedCase.status.toUpperCase() === "ESCALATED_DM" ||
                                    Boolean(selectedCase.metadata?.escalated_to_dm) ||
                                    Boolean(selectedCase.metadata?.dm_closed) ||
                                    Boolean(selectedCase.metadata?.reopen_locked))) ||
                                agentAuditMutation.isPending
                              }
                              onClick={() => agentAuditMutation.mutate(selectedCase.case_id)}
                            >
                              <Sparkles className="h-4 w-4" aria-hidden="true" />
                              <span>{t("official.followupAgentAuditBtn")}</span>
                            </Button>
                          </div>

                          {selectedCase.followups && selectedCase.followups.length > 0 ? (
                            <div className="space-y-2 pt-2">
                              <p className="text-xs font-bold text-ink">
                                {t("official.followupHistoryTitle")}
                              </p>
                              <ul className="space-y-2">
                                {selectedCase.followups.map((fup) => (
                                  <li
                                    key={fup.request_id}
                                    className="space-y-1 rounded-xl border border-border-subtle bg-canvas p-2.5 text-xs"
                                  >
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                      <Badge
                                        variant={
                                          fup.status === "FULFILLED" ? "success" : "warning"
                                        }
                                      >
                                        {fup.status === "FULFILLED"
                                          ? t("official.followupFulfilled")
                                          : t("official.followupPending")}
                                      </Badge>
                                      <span className="font-mono text-[10px] text-ink-muted">
                                        {fup.requested_by} · {fup.request_id}
                                      </span>
                                    </div>
                                    <p className="font-medium text-ink">
                                      {locale === "hi" ? fup.prompt_hi || fup.prompt : fup.prompt}
                                    </p>
                                    {fup.citizen_reply_text ? (
                                      <p className="rounded-lg bg-surface p-2 text-ink-secondary">
                                        {fup.citizen_reply_text}
                                      </p>
                                    ) : null}
                                    {fup.citizen_attachments.length > 0 ? (
                                      <div className="flex flex-wrap gap-1.5 pt-1">
                                        {fup.citizen_attachments.map((att, idx) => (
                                          <Badge key={`${idx}-${att.filename ?? "att"}`} variant="info">
                                            <FileText className="h-3 w-3" aria-hidden="true" />
                                            <span>{att.filename ?? att.media_type ?? "file"}</span>
                                          </Badge>
                                        ))}
                                      </div>
                                    ) : null}
                                  </li>
                                ))}
                              </ul>
                            </div>
                          ) : null}
                        </div>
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
        ) : activeTab === "dm_audit" ? (
          <div className="space-y-3">
            {dmAuditFeed.length === 0 ? (
              <Card>
                <CardContent className="py-10 text-center text-sm text-ink-secondary">
                  {t("official.emptyDmAudit")}
                </CardContent>
              </Card>
            ) : (
              dmAuditFeed.map((ev, idx) => (
                <Card key={ev.event_id ?? `${idx}`}>
                  <CardContent className="space-y-2 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant={ev.severity === "CRITICAL" ? "danger" : "warning"}>
                          {ev.severity ?? "HIGH"}
                        </Badge>
                        <span className="font-mono text-sm font-bold text-ink">
                          {ev.case_id ?? "-"}
                        </span>
                        <Badge variant="default">{ev.event_type ?? "DM_EVENT"}</Badge>
                      </div>
                      {ev.created_at ? (
                        <span className="text-xs text-ink-muted">
                          {dateTimeFmt.format(new Date(ev.created_at))}
                        </span>
                      ) : null}
                    </div>
                    <p className="text-sm text-ink">{ev.summary}</p>
                  </CardContent>
                </Card>
              ))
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
