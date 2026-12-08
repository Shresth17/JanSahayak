"use client";

import { DecisionEvidenceSchema } from "@/core/api/schemas";
import * as React from "react";
import { Tabs } from "radix-ui";
import { useRouter } from "next/navigation";
import { briefComplaintTitle, splitComplaintSummary, summaryOnlyReplies } from "@/core/official/complaintText";
import { CaseText, FollowupHistory } from "./FollowupHistory";
import { CaseReportsButton, CaseReportsView } from "./CaseReportsButton";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  Building2,
  Calendar,
  CheckCircle2,
  ArrowLeft,
  ExternalLink,
  Eye,
  Gavel,
  Lock,
  LogOut,
  MessageSquarePlus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  ShieldCheck,
  Sparkles,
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
    ranking_breakdown: z.record(z.string(),z.number()).optional(),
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
  open_report_count: z.number().int().nonnegative().optional(),
  priority_score: z.number().nullish(),
  assigned_queue: z.string().nullish(),
  metadata: z
    .object({
      decision: DecisionEvidenceSchema.optional(),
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
          resolved_by_operator_id: z.string().nullish(),
          routed_to_operator: z.string().nullish(),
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

export type OfficialCase = z.infer<typeof OfficialCaseSchema>;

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
  page: z.number().int().positive(),
  page_size: z.number().int().positive(),
  total: z.number().int().nonnegative(),
  total_pages: z.number().int().positive(),
  active_total: z.number().int().nonnegative(),
  resolved_total: z.number().int().nonnegative(),
  under_review_count: z.number().int().nonnegative(),
  dashboard: z
    .object({
      responsible_ai: z.object({
        events: z.array(z.object({ disposition:z.string(), total:z.number(), masked:z.number(), flags:z.number() })),
        cohorts: z.array(z.object({ department:z.string().nullable(), language:z.string(), voice:z.number(), gps:z.number(), reviews:z.number(), reports:z.number(), merges:z.number() })),
        overrides: z.array(z.object({ department:z.string().nullable(), language:z.string(), overrides:z.number(), decisions:z.number() })),
        visual_reviews: z.record(z.string(), z.number()),
      }).optional(),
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

  const [activeTab, setActiveTab] = React.useState("active");
  const isResolvedTab = activeTab === "resolved";
  const isCaseTab = activeTab === "active" || isResolvedTab;
  const caseGroup = isResolvedTab ? "resolved" : "active";
  const [showMetrics, setShowMetrics] = React.useState(false);
  const [selectedDept, setSelectedDept] = React.useState<string>("all");
  const [selectedStatus, setSelectedStatus] = React.useState<string>(
    portalSlug === "dm" ? "ESCALATED_DM" : "all",
  );
  const [simulateDays, setSimulateDays] = React.useState<number>(0);
  const queueStatus = isResolvedTab ? "all" : selectedStatus;
  const queueDays = isResolvedTab ? 0 : simulateDays;
  const [selectedCaseId, setSelectedCaseId] = React.useState<string | null>(null);
  const [caseSearch, setCaseSearch] = React.useState("");
  const [searchTerm, setSearchTerm] = React.useState("");
  const [page, setPage] = React.useState(1);
  const queueHeading = React.useRef<HTMLHeadingElement>(null);

  React.useEffect(() => {
    const next = caseSearch.trim();
    if (next === searchTerm) return;
    const timer = window.setTimeout(() => {
      setPage(1);
      setSearchTerm(next);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [caseSearch, searchTerm]);

  const [showLinkedReports, setShowLinkedReports] = React.useState(false);
  const reportTriggerRef = React.useRef<HTMLButtonElement>(null);
  const [detailSection, setDetailSection] = React.useState<"overview" | "followups" | "actions">("overview");
  const backButtonRef = React.useRef<HTMLButtonElement>(null);
  const returnToCase = React.useRef<string | null>(null);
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
      caseGroup, queueStatus, queueDays, page, searchTerm,
    ],
    enabled: Boolean(meQuery.data),
    queryFn: ({ signal }) => {
      const sp = new URLSearchParams({ page: String(page), case_group: caseGroup });
      if (searchTerm) sp.set("search", searchTerm);
      if (selectedDept !== "all") sp.set("department", selectedDept);
      if (queueStatus !== "all") sp.set("status", queueStatus);
      if (queueDays > 0) sp.set("simulate_days", String(queueDays));
      return apiFetch(`/api/official/overview?${sp}`, OfficialOverviewSchema, { signal });
    },
    staleTime: 0,
    refetchInterval: 5000,
  });

  React.useEffect(() => {
    if (overviewQuery.error instanceof AppError && overviewQuery.error.status === 401) {
      router.replace("/official/login");
    }
  }, [overviewQuery.error, router]);

  const caseDetailQuery = useQuery({
    queryKey: ["official-case-detail", selectedCaseId, meQuery.data?.operator_id, meQuery.data?.department, queueDays],
    enabled: Boolean(selectedCaseId && meQuery.data),
    queryFn: () => apiFetch(`/api/official/cases/${encodeURIComponent(selectedCaseId!)}?simulate_days=${queueDays}`, OfficialCaseSchema),
    refetchInterval: 5000,
  });

  const refreshCases = () => {
    void queryClient.invalidateQueries({ queryKey: ["official-overview"] });
    void queryClient.invalidateQueries({ queryKey: ["official-case-detail"] });
  };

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
      setShowLinkedReports(false);
      setActiveTab("active");
      setBanner(null);
      setPage(1);
      setCaseSearch("");
      setSearchTerm("");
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
      setDetailSection("overview");
      setNotes("");
      setFollowupPrompt("");
      setShowLinkedReports(false);
      setSelectedCaseId(res.case.case_id);
      if (res.transitionedToReview) {
        setBanner({ tone: "success", text: t("official.transitionNotice") });
      }
      refreshCases();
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
      refreshCases();
      void queryClient.invalidateQueries({ queryKey: ["tickets"] });
      void queryClient.invalidateQueries({ queryKey: ["ticket"] });
    },
    onError: (err) => {
      if (err instanceof AppError && err.code === "LINKED_REPORTS_OPEN") {
        refreshCases();
        setBanner({ tone: "danger", text: t("official.report.refreshReview") });
        return;
      }
      setBanner({ tone: "danger", text: err instanceof Error ? err.message : t("errors.server") });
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
      refreshCases();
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
      refreshCases();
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
      refreshCases();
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
      refreshCases();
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
  // A live update can remove the last case from the current filtered page.
  React.useEffect(() => {
    if (data && data.page !== page) setPage(data.page);
  }, [data, page]);
  function goToPage(next: number) {
    setPage(next);
    queueHeading.current?.focus();
    queueHeading.current?.scrollIntoView({ block: "start" });
  }
  const dashboard = data?.dashboard;
  const hitlQueue = data?.hitl_queue ?? [];
  const dmAuditFeed = data?.dm_audit_feed ?? [];
  const auditLedger = data?.audit_ledger ?? [];

  const departments = Object.entries(dashboard?.by_department ?? {}).sort(
    (a, b) => b[1] - a[1],
  );
  const underReviewCount = data?.under_review_count ?? 0;

  const selectedCase = caseDetailQuery.data;
  const isClosedCase = backendToPortalStatus(selectedCase?.status ?? "") === "closed";
  const queueRank = selectedCaseId && !isClosedCase && !isResolvedTab ? cases.find((item) => item.case_id === selectedCaseId)?.rank : undefined;
  const { original, updates } = splitComplaintSummary(selectedCase?.issue_summary);
  const title = briefComplaintTitle(original) || (selectedCase?.service ? formatServiceName(selectedCase.service) : t("official.caseFile.complaint"));
  const legacyReplies = summaryOnlyReplies(
    updates, selectedCase?.followups.map((f) => f.citizen_reply_text) ?? [],
    Array.from(selectedCase?.issue_summary ?? "").length === 1000,
  );
  const followupCount = (selectedCase?.followups.length ?? 0) + legacyReplies.length;
  React.useEffect(() => {
    if (selectedCaseId) {
      returnToCase.current = selectedCaseId;
      backButtonRef.current?.focus();
      backButtonRef.current?.scrollIntoView({ block: "start" });
    } else if (returnToCase.current) {
      const trigger = document.getElementById(`open-${returnToCase.current}`) ?? document.getElementById("official-case-search");
      trigger?.focus();
      returnToCase.current = null;
    }
  }, [selectedCaseId]);
  const selectedCaseAudit = selectedCase
    ? auditLedger.filter((entry) => entry.case_id === selectedCase.case_id)
    : [];

  const dateTimeFmt = React.useMemo(
    () => new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }),
    [locale],
  );
  const effectiveReferenceMs =
    (overviewQuery.dataUpdatedAt > 0 ? overviewQuery.dataUpdatedAt : 0) +
    queueDays * 86_400_000;

  const handleLogout = async () => {
    try {
      await apiFetch("/api/official/auth/logout", z.object({ ok: z.boolean() }), {
        method: "POST",
      });
    } finally {
      queryClient.removeQueries({ queryKey: ["official-me"] });
      queryClient.removeQueries({ queryKey: ["official-overview"] });
      queryClient.removeQueries({ queryKey: ["official-case-detail"] });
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

  const metrics = [
    { label: t("official.kpiTotal"), value: dashboard?.total_master_cases },
    { label: t("official.kpiActive"), value: dashboard?.active_master_cases },
    { label: t("official.kpiUnderReview"), value: data ? underReviewCount : undefined },
    { label: t("official.kpiEscalated"), value: dashboard ? dashboard.reopened_l2_cases + dashboard.p0_incidents : undefined },
    { label: t("official.kpiHitl"), value: data ? hitlQueue.length : undefined },
  ];

  const handleOpenCase = (item: OfficialCase) => {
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
                "bg-primary text-primary-foreground",
              )}
            >
              {isDmSession ? <Gavel className="size-5" aria-hidden="true" /> : <Building2 className="size-5" aria-hidden="true" />}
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

      <Tabs.Root asChild value={activeTab} onValueChange={(next) => {
        setPage(1);
        setActiveTab(next);
      }}>
      <main className="mx-auto w-full max-w-7xl flex-1 space-y-3 p-3 sm:space-y-5 sm:p-6">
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

        {!(isCaseTab && selectedCaseId) && <>
        <div className="civic-panel flex flex-wrap items-center justify-between gap-2 rounded-2xl px-4 py-3 sm:px-7 sm:py-5">
          <div className="max-w-2xl">
            <h2 className="text-2xl font-bold sm:text-3xl">{t("official.workspaceTitle")}</h2>
            <p className="mt-2 hidden text-base sm:block">{t("official.workspaceHelp")}</p>
          </div>
          <button type="button" aria-expanded={showMetrics} aria-controls="case-metrics" onClick={() => setShowMetrics((shown) => !shown)} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-current px-3 text-sm font-semibold sm:hidden">
            {t(showMetrics ? "official.hideCounts" : "official.showCounts")}
          </button>
        </div>

        {overviewQuery.isError ? (
          <Alert tone="danger" className="flex flex-wrap items-center justify-between gap-3">
            <span>{t("official.overviewError")}</span>
            <Button size="sm" variant="outline" onClick={() => void overviewQuery.refetch()}>{t("app.retry")}</Button>
          </Alert>
        ) : null}

        <dl id="case-metrics" aria-label={t("official.workspaceTitle")} className={cn("grid-cols-2 gap-px overflow-hidden rounded-xl border border-border-subtle bg-border-subtle sm:grid sm:grid-cols-5", showMetrics ? "grid" : "hidden")}>
          {metrics.map(({ label, value }, index) => (
            <div key={label} className={cn("bg-surface px-4 py-3", index === 0 && "col-span-2 sm:col-span-1")}>
              <dt className="text-sm font-medium text-ink-secondary">{label}</dt>
              <dd className="mt-1 text-2xl font-bold tabular-nums text-ink">{value ?? "—"}</dd>
            </div>
          ))}
        </dl>

        {dashboard?.responsible_ai && <details className="rounded-xl border border-border-subtle bg-surface p-4 text-sm">
          <summary className="cursor-pointer font-semibold">{locale === "hi" ? "एआई की जाँच और आँकड़े" : "Responsible AI and fairness"}</summary>
          <p className="my-2">{locale === "hi" ? "निजी जानकारी छिपाई गई" : "Personal details masked"} · {dashboard.responsible_ai.events.reduce((n,e) => n + e.masked, 0)}
            {" · "}{locale === "hi" ? "संदिग्ध निर्देश हटाए गए" : "Reports with instructions filtered"} · {dashboard.responsible_ai.events.reduce((n,e) => n + e.flags, 0)}</p>
          <ul>{dashboard.responsible_ai.events.filter(e => !["TICKETED","PROCESSING","RESUMED_CLARIFICATION"].includes(e.disposition)).map(e => <li key={e.disposition}>{e.disposition} · {e.total}</li>)}</ul>
          <p>{locale === "hi" ? "वीडियो या फ़ोटो की जाँच में गलत चेतावनियाँ" : "Visual alerts dismissed"} · {dashboard.responsible_ai.visual_reviews.dismissed ?? 0}</p>
          <p className="mt-2 font-semibold">{locale === "hi" ? "अधिकारी समीक्षा और विलय / कुल रिपोर्ट" : "Officer reviews and merges / reports"}</p>
          {dashboard.responsible_ai.cohorts.map((g,i) => <p key={i}>{g.department} · {g.language} · {g.voice ? "🎙" : (locale === "hi" ? "बिना आवाज़" : "non-voice")} · {g.gps ? "GPS" : (locale === "hi" ? "बिना GPS" : "no GPS")} · {g.reviews}/{g.reports} · {g.merges}/{g.reports}</p>)}
          {dashboard.responsible_ai.overrides.map((g,i) => <p key={i}>{g.department} · {g.language} · {locale === "hi" ? "मानव संशोधन" : "Human corrections"} · {g.overrides}/{g.decisions}</p>)}
        </details>}
        <Tabs.List aria-label={t("official.workspaceTitle")} className="grid grid-cols-2 gap-1 rounded-2xl border border-border-subtle bg-surface p-2 sm:flex sm:flex-wrap">
          {([
            ["active", Building2, t("official.tabActive"), data?.active_total],
            ["resolved", CheckCircle2, t("official.tabResolved"), data?.resolved_total],
            ["hitl", ShieldCheck, t("official.tabHitl"), data?.hitl_queue.length],
            ["dm_audit", Gavel, t("official.tabDmAudit"), data?.dm_audit_feed.length],
          ] as const).map(([value, Icon, label, count]) => (
            <Tabs.Trigger key={value} value={value} asChild>
              <Button size="sm" variant={activeTab === value ? "primary" : "ghost"}>
                <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{label}{count != null && ` (${count})`}</span>
              </Button>
            </Tabs.Trigger>
          ))}
        </Tabs.List>

        </>}
        <Tabs.Content value={activeTab}>
        {isCaseTab ? (
          <div className="space-y-4">
            {!selectedCaseId ? <>
            <div className="space-y-4 rounded-2xl border border-border-subtle bg-surface p-4 shadow-sm">
              <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-end">
                <div>
                  <h3 ref={queueHeading} tabIndex={-1} className="scroll-mt-24 font-bold text-ink">{t(isResolvedTab ? "official.resolvedTitle" : "official.queueTitle")}</h3>
                  <p className="mt-1 text-xs text-ink-secondary">{t(isResolvedTab ? "official.resolvedHelp" : "official.queueHelp")}</p>
                </div>
                <div className="w-full sm:max-w-xs">
                  <label htmlFor="official-case-search" className="sr-only">{t("official.searchCases")}</label>
                  <div className="relative">
                    <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted" aria-hidden="true" />
                    <input id="official-case-search" type="search" value={caseSearch} onChange={(e) => setCaseSearch(e.target.value)} placeholder={t("official.searchCases")} className="min-h-11 w-full rounded-xl border border-border-subtle bg-canvas py-2 pe-3 ps-10 text-sm text-ink" />
                  </div>
                </div>
              </div>
              {(!isResolvedTab || !isScopedDesk) && (
              <div className="grid gap-3 border-t border-border-subtle pt-3 sm:grid-cols-3">
                {!isScopedDesk && (
                  <div>
                    <label htmlFor="official-desk-filter" className="mb-1.5 block text-sm font-semibold text-ink-secondary">{t("official.departmentLabel")}</label>
                    <select id="official-desk-filter" value={selectedDept} onChange={(e) => { setSelectedDept(e.target.value); setPage(1); }} className="min-h-11 w-full rounded-xl border border-border-subtle bg-canvas px-3 text-sm text-ink">
                      <option value="all">{t("official.allDepartments")}</option>
                      {selectedDept !== "all" && !departments.some(([name]) => name === selectedDept) && <option value={selectedDept}>{selectedDept}</option>}
                      {departments.map(([name, count]) => <option key={name} value={name}>{name} ({count})</option>)}
                    </select>
                  </div>
                )}
                {!isResolvedTab && <>
                <div className="min-w-0">
                  <label htmlFor="official-status-filter" className="mb-1.5 block text-xs font-semibold text-ink-secondary">{t("official.statusFilterLabel")}</label>
                  <select id="official-status-filter" value={selectedStatus} onChange={(e) => { setSelectedStatus(e.target.value); setPage(1); }} className="min-h-11 w-full rounded-xl border border-border-subtle bg-canvas px-3 text-sm text-ink">
                    <option value="all">{t("official.allStatuses")}</option>
                    <option value="ESCALATED_DM">{t("official.dmEscalatedFilter")}</option>
                    <option value="REOPENED_L2">{t("complaints.statusLabels.reopened_escalated")}</option>
                    <option value="OPEN">{t("complaints.statusLabels.routed")}</option>
                    <option value="IN_PROGRESS">{t("complaints.statusLabels.under_review")}</option>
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
                    onChange={(e) => { setSimulateDays(Number(e.target.value)); setPage(1); }}
                    className="min-h-11 rounded-xl border border-border-subtle bg-canvas px-3 text-sm text-ink"
                  >
                    <option value={0}>{t("official.agingToday")}</option>
                    <option value={7}>+7d</option>
                    <option value={15}>+15d</option>
                    <option value={30}>+30d</option>
                  </select>
                </div>
                </>}
              </div>)}
            </div>

            {!isResolvedTab && Boolean(data?.p0_incidents.length) && <section className="space-y-2 rounded-xl border border-danger/40 bg-surface p-4">
              <h3 className="font-bold">{locale === "hi" ? "तत्काल सुरक्षा मामले" : "Immediate safety incidents"}</h3>
              {data?.p0_incidents.map(incident => <div key={String(incident.p0_master_id)} className="flex flex-wrap items-center gap-2">
                <span>{String(incident.p0_master_id)} · {String(incident.hazard_category).replaceAll("_"," ")} · {String(incident.desk_queue)}</span>
                {incident.disposition === "pending" && <details className="px-2"><summary>{locale === "hi" ? "जाँच के लिए विवरण" : "Review evidence"}</summary>
                  <p>{String(incident.caption ?? "")}</p><p>{String(incident.field_report ?? "")}</p><p>GPS · {Number(incident.lat).toFixed(5)}, {Number(incident.lon).toFixed(5)}</p></details>}
                {incident.disposition === "pending" && <strong>{locale === "hi" ? "फ़ोटो की पुष्टि बाकी" : "Visual verification pending"}</strong>}
                {(incident.disposition === "pending" ? ["verified","dismissed"] : ["resolved"]).map(action =>
                  <Button key={action} size="sm" variant="outline" onClick={async () => {
                    try {
                      const result = await fetch("/api/official/incidents/" + encodeURIComponent(String(incident.p0_master_id)) + "/verify?decision=" + action, { method:"POST" });
                      if (!result.ok) throw new Error();
                      refreshCases();
                    } catch { setBanner({tone:"danger",text:t("official.overviewError")}); }
                  }}>{action === "resolved" ? (locale === "hi" ? "खतरा समाप्त" : "Mark hazard resolved") : action === "verified" ? (locale === "hi" ? "पुष्टि करें" : "Verify") : (locale === "hi" ? "गलत चेतावनी" : "Dismiss alert")}</Button>)}
              </div>)}
            </section>}
            {overviewQuery.isLoading ? (
              <p className="py-10 text-center text-sm text-ink-secondary">{t("app.loading")}</p>
            ) : overviewQuery.isError && !data ? null : (
              <div className="overflow-hidden rounded-2xl border border-border-subtle bg-surface shadow-xs">
                  {cases.length === 0 ? (
                    <Card>
                      <CardContent className="py-10 text-center text-sm text-ink-secondary">
                        {searchTerm ? t("official.noSearchResults") : t(isResolvedTab ? "official.emptyResolved" : "official.emptyCases")}
                      </CardContent>
                    </Card>
                  ) : (
                    cases.map((item) => {
                      const portalStatus = backendToPortalStatus(
                        item.status,
                        item.escalation_level ?? 0,
                      );
                      const isOpenStatus = item.status.toUpperCase() === "OPEN";
                      return (
                        <article key={item.case_id} aria-labelledby={`title-${item.case_id}`}
                          className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-b border-border-subtle px-4 py-4 last:border-b-0 sm:px-6">
                          <div className="min-w-0 flex-1 basis-64">
                            <span className="font-mono text-xs font-semibold tracking-wide text-ink-secondary">{item.case_id}</span>
                            <h3 id={`title-${item.case_id}`} className="mt-1 break-words text-base font-semibold leading-relaxed text-ink">
                              {item.issue_summary || (item.service ? formatServiceName(item.service) : t("official.caseFile.complaint"))}
                            </h3>
                            {!isResolvedTab && item.ranking_breakdown && <details className="mt-2 text-sm text-ink-secondary">
                              <summary className="cursor-pointer">{locale === "hi" ? "यह क्रम क्यों?" : "Why this position?"} #{item.rank}</summary>
                              <dl className="mt-2 grid grid-cols-2 gap-x-4">{Object.entries(item.ranking_breakdown).map(([key,value]) =>
                                <div key={key}><dt>{locale === "hi" ? ({intrinsic:"मूल गंभीरता",vulnerability:"संवेदनशील स्थान",sla_pressure:"समय सीमा",corroboration:"अन्य रिपोर्ट",recurrence:"दोबारा शिकायत",aging:"प्रतीक्षा"}[key] ?? key) : key.replaceAll("_"," ")}</dt><dd>{value}</dd></div>
                              )}</dl></details>}
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            {!isResolvedTab && item.urgency != null && (
                              <Badge variant={urgencyBadgeVariant(item.urgency)}>
                                {t("official.urgencyScore")} · {item.urgency}{item.urgency_score != null && ` · ${item.urgency_score}/100`}
                              </Badge>
                            )}
                            <Badge variant={getPortalStatusBadgeVariant(portalStatus)}>
                              {formatPortalStatusLabel(portalStatus, t)}
                              {isResolvedTab && item.closed_at && <time dateTime={item.closed_at}> · {dateTimeFmt.format(new Date(item.closed_at))}</time>}
                            </Badge>
                          </div>
                          <Button id={`open-${item.case_id}`} size="sm" variant="outline" aria-describedby={`title-${item.case_id}`}
                            disabled={openCaseMutation.isPending} onClick={() => handleOpenCase(item)}>
                            <Eye className="size-4" aria-hidden="true" />
                            {t(isOpenStatus ? "official.openAndReview" : "official.viewCase")}
                          </Button>
                        </article>
                      );
                    })
                  )}
                  {data && data.total > 0 && (
                    <nav aria-label={t("official.queuePages")} className="flex flex-wrap items-center justify-between gap-3 border-t border-border-subtle bg-surface-muted/50 px-4 py-3 sm:px-6">
                      <p aria-live="polite" className="text-sm text-ink-secondary">
                        {t("official.pageRange", {
                          page: data.page, pages: data.total_pages, first: (data.page - 1) * data.page_size + 1,
                          last: Math.min(data.page * data.page_size, data.total), total: data.total,
                        })}
                      </p>
                      <div className="flex gap-2">
                        <Button variant="outline" size="sm" disabled={data.page <= 1} onClick={() => goToPage(data.page - 1)}>
                          {t("official.previousPage")}
                        </Button>
                        <Button variant="outline" size="sm" disabled={data.page >= data.total_pages} onClick={() => goToPage(data.page + 1)}>
                          {t("official.nextPage")}
                        </Button>
                      </div>
                    </nav>
                  )}
                </div>
            )}
            </> : showLinkedReports && selectedCase ? (
              <CaseReportsView key={selectedCase.case_id} caseId={selectedCase.case_id} count={selectedCase.unique_reporter_count ?? 1}
                sessionKey={officialSession.operator_id}
                canReview={isDmSession || !(selectedCase.status === "ESCALATED_DM" || selectedCase.metadata?.escalated_to_dm || selectedCase.metadata?.dm_closed || selectedCase.metadata?.reopen_locked)}
                onBack={() => {
                  setShowLinkedReports(false);
                  requestAnimationFrame(() => reportTriggerRef.current?.focus());
                }} />
            ) : (
              <section className="mx-auto max-w-4xl space-y-3">
                <Button ref={backButtonRef} variant="ghost" size="sm" className="scroll-mt-28" onClick={() => { setSelectedCaseId(null); setBanner(null); }}>
                  <ArrowLeft className="size-4" aria-hidden="true" />{t("official.caseFile.back")}
                </Button>
                {caseDetailQuery.isError && <Alert tone="danger">{t("official.caseFile.loadError")} <Button size="sm" variant="ghost" onClick={() => void caseDetailQuery.refetch()}>{t("app.retry")}</Button></Alert>}
                {selectedCase ? (
                    <Card className="border-primary/35">
                      <CardHeader className="space-y-2 border-b border-border-subtle bg-surface-muted/60">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="break-all font-mono text-sm font-semibold text-ink-secondary">
                            {selectedCase.case_id}
                          </span>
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
                        <h2 className="break-words text-xl font-bold leading-snug text-ink sm:text-2xl">{title}</h2>

                      </CardHeader>

                      <div className="flex flex-wrap gap-1 border-b border-border-subtle px-3 py-2" role="group" aria-label={t("official.caseFile.sections")}>
                        {(["overview", "followups", "actions"] as const).map((section) => (
                          <Button key={section} size="sm" variant={detailSection === section ? "secondary" : "ghost"}
                            aria-pressed={detailSection === section} aria-controls="official-case-section" onClick={() => setDetailSection(section)}>
                            {t(`official.caseFile.${section}`)}{section === "followups" && ` (${followupCount})`}
                          </Button>
                        ))}
                      </div>
                      <CardContent id="official-case-section" className="space-y-4 pt-5">
                        {detailSection === "overview" && <>
                        {original && original !== title && (
                          <div className="space-y-1.5">
                            <h3 className="text-sm font-semibold">{t("official.caseFile.statement")}</h3>
                            <CaseText text={original} />
                          </div>
                        )}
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
                              {selectedCase.urgency ?? "—"} ·{" "}
                              {selectedCase.urgency_score != null ? `${selectedCase.urgency_score}/100` : "—"}{" "}
                              {!isClosedCase && <span className="text-[11px] font-normal text-ink-secondary">
                                (+{(selectedCase.daily_urgency_increment ?? 1).toFixed(1)}/d{" "}
                                {selectedCase.daily_urgency_escalation
                                  ? t("official.agingEscalating")
                                  : t("official.agingAntiStarvation")}
                                  {(selectedCase.daily_urgency_added ?? 0) > 0
                                    ? ` · +${selectedCase.daily_urgency_added} (${selectedCase.days_unseen ?? 0}d)`
                                    : ""}
                                  )
                                </span>}
                              </p>
                            </div>
                          {isClosedCase && selectedCase.closed_at && <div>
                            <p className="text-ink-muted">{t("official.closedOn")}</p>
                            <time className="font-semibold" dateTime={selectedCase.closed_at}>{dateTimeFmt.format(new Date(selectedCase.closed_at))}</time>
                          </div>}
                          {queueRank != null && <div>
                            <p className="text-ink-muted">{t("official.caseFile.rank")}</p>
                            <p className="font-semibold">#{queueRank}</p>
                          </div>}
                          {selectedCase.sla_hours != null && <div>
                            <p className="text-ink-muted">{t("official.slaLabel")}</p>
                            <p className="font-semibold">{t("official.report.hours", { count: selectedCase.sla_hours })}</p>
                          </div>}
                          {selectedCase.metadata?.assigned_official_id && <div>
                            <p className="text-ink-muted">{t("official.caseFile.assignedOfficer")}</p>
                            <p className="font-semibold">{selectedCase.metadata.assigned_official_id}</p>
                          </div>}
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
                              {selectedCase.ward_or_gp ?? (selectedCase.lat != null && selectedCase.lon != null ? t("official.report.gps") : "—")}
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

                        <CaseReportsButton count={selectedCase.unique_reporter_count ?? 1} triggerRef={reportTriggerRef} onOpen={() => setShowLinkedReports(true)} />
                        {selectedCase.metadata?.decision && <details className="rounded-xl border border-border-subtle p-3 text-sm">
                          <summary className="cursor-pointer font-semibold">{locale === "hi" ? "निर्णय का आधार" : "Decision evidence"}</summary>
                          <p>{selectedCase.metadata.decision.human_verified ? (locale === "hi" ? "अधिकारी ने जाँच की" : "Human reviewed") : (locale === "hi" ? "एआई और विभागीय नियम" : "AI and policy rules")}</p>
                          <p>{selectedCase.metadata.decision.modalities.join(" · ")} · {locale === "hi" ? "छिपाई गई निजी जानकारी" : "Personal details masked"} · {selectedCase.metadata.decision.pii_masked}</p>
                          {Object.entries(selectedCase.metadata.decision.severity ?? {}).filter(([,f]) => f.quote).map(([key,f]) => <p key={key}>“{f.quote}” · {f.points}</p>)}
                        </details>}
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

                        </>}
                        {detailSection === "actions" && <>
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

                              <div className="rounded-xl bg-surface-muted p-3 text-sm">
                                {Boolean(selectedCase.open_report_count) && (
                                  <p>{t("official.report.beforeClose", { count: selectedCase.open_report_count ?? 0 })}</p>
                                )}
                                <CaseReportsButton count={selectedCase.unique_reporter_count ?? 1} triggerRef={reportTriggerRef} onOpen={() => setShowLinkedReports(true)} />
                              </div>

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
                                    (selectedCase.open_report_count ?? 0) > 0 ||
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

                        </>}
                        {detailSection === "followups" && <>
                        <FollowupHistory followups={selectedCase.followups} legacyReplies={legacyReplies} locale={locale} />
                        <details className="rounded-xl border border-border-subtle p-4">
                          <summary className="cursor-pointer font-semibold text-primary">{t("official.followupSectionTitle")}</summary>
                          <div className="mt-4 space-y-3">
                        <Button
                          size="sm"
                          className="self-start"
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
                          <label className="block text-sm font-semibold" htmlFor="official-followup-prompt">{t("official.caseFile.request")}</label>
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


                          </div>

                          </div>
                        </details>
                        </>}
                      </CardContent>
                    </Card>
                  ) : caseDetailQuery.isLoading && <p role="status">{t("app.loading")}</p>}
              </section>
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
        </Tabs.Content>
      </main>
      </Tabs.Root>
    </div>
  );
}
