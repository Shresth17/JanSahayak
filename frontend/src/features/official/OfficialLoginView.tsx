"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Building2, Eye, EyeOff, Gavel, Loader2, ShieldCheck } from "lucide-react";
import { useTranslations } from "next-intl";
import { z } from "zod";
import { AppError } from "@/core/api/errors";
import { apiFetch } from "@/core/api/http";
import {
  findPortalBySlugOrDepartment,
  GOVERNMENT_PORTALS,
  type GovernmentPortalDef,
} from "@/core/official/portals";
import { usePortalConfig } from "@/shared/hooks/usePortalConfig";
import { usePortalPreferences } from "@/shared/hooks/usePortalPreferences";
import { Alert } from "@/shared/ui/Alert";
import { Badge } from "@/shared/ui/Badge";
import { Button } from "@/shared/ui/Button";
import { Card, CardContent, CardHeader } from "@/shared/ui/Card";
import { Input } from "@/shared/ui/Input";
import { LanguageSwitcher } from "@/shared/ui/LanguageSwitcher";

const OfficialLoginResponseSchema = z.object({
  operator_id: z.string(),
  department: z.string(),
  role: z.string().optional(),
});

export function OfficialLoginView({
  initialPortal,
}: {
  initialPortal?: string;
} = {}): React.ReactElement {
  const router = useRouter();
  const t = useTranslations();
  const locale = usePortalPreferences((s) => s.locale);
  const { data: config } = usePortalConfig();

  const initialMatch = React.useMemo(
    () => findPortalBySlugOrDepartment(initialPortal),
    [initialPortal],
  );
  const [operatorId, setOperatorId] = React.useState(
    initialMatch?.operatorId ?? "OFF-LKO-01",
  );
  const [department, setDepartment] = React.useState<string>(
    initialMatch?.department ?? "ALL",
  );
  const [passcode, setPasscode] = React.useState("");
  const [showPasscode, setShowPasscode] = React.useState(false);
  const [submitting, setSubmitting] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);

  const signInToPortal = async (opId: string, dept: string, code: string) => {
    setErrorMsg(null);
    setSubmitting(true);
    try {
      await apiFetch("/api/official/auth/login", OfficialLoginResponseSchema, {
        method: "POST",
        body: {
          operator_id: opId.trim(),
          passcode: code.trim(),
          department: dept,
        },
      });
      const portalDef = findPortalBySlugOrDepartment(dept);
      router.replace(portalDef ? portalDef.href : "/official");
    } catch (err) {
      if (err instanceof AppError) {
        setErrorMsg(err.status === 429 ? t("errors.rateLimited") : t("official.invalidCredentials"));
      } else {
        setErrorMsg(t("errors.server"));
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    const trimmedId = operatorId.trim();
    if (trimmedId.length < 3) {
      setErrorMsg(t("errors.validation"));
      return;
    }
    if (passcode.trim().length < 4) {
      setErrorMsg(t("official.invalidCredentials"));
      return;
    }
    await signInToPortal(trimmedId, department, passcode);
  };

  const handleDepartmentChange = (nextDept: string) => {
    setDepartment(nextDept);
    const matched = findPortalBySlugOrDepartment(nextDept);
    if (matched) {
      setOperatorId(matched.operatorId);
    }
  };

  const handleQuickPortalEnter = (portal: GovernmentPortalDef) => {
    setDepartment(portal.department);
    setOperatorId(portal.operatorId);
    setPasscode("1076");
    void signInToPortal(portal.operatorId, portal.department, "1076");
  };

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-2xl flex-col justify-center px-4 py-10">
      <div className="mb-7 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary font-bold text-primary-foreground">
            JS
          </div>
          <div>
            <p className="text-base font-bold leading-tight text-ink">{t("official.title")}</p>
            <p className="text-xs text-ink-secondary">{t("official.loginSubtitle")}</p>
          </div>
        </div>
        <LanguageSwitcher supportedCodes={config?.supportedLanguages} />
      </div>

      {config?.auth.demoBanner ? (
        <div className="mb-4 space-y-3 rounded-2xl border border-primary/25 bg-surface p-4 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-semibold text-ink">{t("official.quickPortalLaunchTitle")}</span>
            <Badge variant="warning">{t("official.demoHint")}</Badge>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {GOVERNMENT_PORTALS.map((portal) => {
              const isDm = portal.role === "DM";
              return (
                <button
                  key={portal.id}
                  type="button"
                  disabled={submitting}
                  onClick={() => handleQuickPortalEnter(portal)}
                  className={
                    isDm
                      ? "flex items-center justify-between gap-2 rounded-xl border border-danger/40 bg-danger/5 px-3 py-2 text-start text-xs transition-colors hover:bg-danger/10 cursor-pointer"
                      : "flex items-center justify-between gap-2 rounded-xl border border-border-subtle bg-canvas px-3 py-2 text-start text-xs transition-colors hover:bg-surface-muted cursor-pointer"
                  }
                >
                  <span className="flex items-center gap-2 font-semibold text-ink">
                    {isDm ? (
                      <Gavel className="h-4 w-4 shrink-0 text-danger" aria-hidden="true" />
                    ) : (
                      <Building2 className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                    )}
                    <span>{locale === "hi" ? portal.title_i18n.hi : portal.title_i18n.en}</span>
                  </span>
                  <span className="font-mono text-[10px] text-ink-muted">{portal.operatorId}</span>
                </button>
              );
            })}
          </div>
        </div>
      ) : null}

      <Card className="overflow-hidden rounded-3xl shadow-lg shadow-primary/5">
        <div className="h-1.5 bg-primary" />
        <CardHeader className="space-y-2 p-6 sm:p-8">
          <h1 className="text-2xl font-bold tracking-tight text-ink">{t("official.loginTitle")}</h1>
          <p className="flex items-center gap-1.5 text-xs text-ink-secondary">
            <ShieldCheck className="h-4 w-4 shrink-0 text-success" aria-hidden="true" />
            <span>{t("official.loginSubtitle")}</span>
          </p>
        </CardHeader>

        <CardContent className="px-6 pb-6 sm:px-8 sm:pb-8">
          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
            {errorMsg ? <Alert tone="danger">{errorMsg}</Alert> : null}

            <div className="space-y-1.5">
              <label htmlFor="off-department" className="block text-sm font-semibold text-ink">
                {t("official.departmentSelectLabel")}
              </label>
              <select
                id="off-department"
                value={department}
                onChange={(e) => handleDepartmentChange(e.target.value)}
                className="flex min-h-12 w-full rounded-xl border border-border-strong bg-surface px-3.5 py-2.5 text-base text-ink focus-visible:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {GOVERNMENT_PORTALS.map((portal) => (
                  <option key={portal.id} value={portal.department}>
                    {locale === "hi" ? portal.title_i18n.hi : portal.title_i18n.en}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="off-operator-id" className="block text-sm font-semibold text-ink">
                {t("official.operatorIdLabel")}
              </label>
              <Input
                id="off-operator-id"
                type="text"
                autoComplete="username"
                value={operatorId}
                onChange={(e) => setOperatorId(e.target.value)}
                placeholder={t("official.operatorIdPlaceholder")}
                required
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="off-passcode" className="block text-sm font-semibold text-ink">
                {t("official.passcodeLabel")}
              </label>
              <div className="relative">
                <Input
                  id="off-passcode"
                  type={showPasscode ? "text" : "password"}
                  autoComplete="current-password"
                  value={passcode}
                  onChange={(e) => setPasscode(e.target.value)}
                  placeholder={t("official.passcodePlaceholder")}
                  className="pe-12"
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowPasscode((prev) => !prev)}
                  aria-label={
                    showPasscode ? t("auth.common.hideCode") : t("auth.common.showCode")
                  }
                  className="absolute end-2 top-1/2 -translate-y-1/2 rounded-lg p-2 text-ink-secondary hover:bg-surface-muted cursor-pointer"
                >
                  {showPasscode ? (
                    <EyeOff className="h-4 w-4" aria-hidden="true" />
                  ) : (
                    <Eye className="h-4 w-4" aria-hidden="true" />
                  )}
                </button>
              </div>
            </div>

            <Button type="submit" className="w-full" disabled={submitting}>
              {submitting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  <span>{t("official.signingIn")}</span>
                </>
              ) : (
                <span>{t("official.signIn")}</span>
              )}
            </Button>
          </form>
        </CardContent>
      </Card>
    </main>
  );
}
