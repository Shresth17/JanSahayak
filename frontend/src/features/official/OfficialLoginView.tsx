"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Eye, EyeOff, Loader2, ShieldCheck } from "lucide-react";
import { useTranslations } from "next-intl";
import { z } from "zod";
import { AppError } from "@/core/api/errors";
import { apiFetch } from "@/core/api/http";
import { usePortalConfig } from "@/shared/hooks/usePortalConfig";
import { Alert } from "@/shared/ui/Alert";
import { Badge } from "@/shared/ui/Badge";
import { Button } from "@/shared/ui/Button";
import { Card, CardContent, CardHeader } from "@/shared/ui/Card";
import { Input } from "@/shared/ui/Input";
import { LanguageSwitcher } from "@/shared/ui/LanguageSwitcher";

const OfficialLoginResponseSchema = z.object({
  operator_id: z.string(),
  department: z.string(),
});

const DEPARTMENT_OPTIONS = [
  "ALL",
  "Water Supply & Jal Board",
  "Electricity & Streetlighting",
  "Public Works & Roads",
  "Municipal Sanitation",
  "Disaster & Structural Safety",
  "General Municipal Grievance",
] as const;

export function OfficialLoginView(): React.ReactElement {
  const router = useRouter();
  const t = useTranslations();
  const { data: config } = usePortalConfig();

  const [operatorId, setOperatorId] = React.useState("");
  const [department, setDepartment] = React.useState<string>("ALL");
  const [passcode, setPasscode] = React.useState("");
  const [showPasscode, setShowPasscode] = React.useState(false);
  const [submitting, setSubmitting] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);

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
    setSubmitting(true);
    try {
      await apiFetch("/api/official/auth/login", OfficialLoginResponseSchema, {
        method: "POST",
        body: {
          operator_id: trimmedId,
          passcode: passcode.trim(),
          department,
        },
      });
      router.replace("/official");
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

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col justify-center px-4 py-8">
      <div className="mb-4 flex items-center justify-between gap-2">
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
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-warning/30 bg-warning-soft px-3.5 py-2 text-xs text-warning">
          <span className="font-semibold">{t("official.demoHint")}</span>
          <Badge variant="warning">{t("app.demoBadge")}</Badge>
        </div>
      ) : null}

      <Card>
        <CardHeader>
          <h1 className="text-xl font-bold text-ink">{t("official.loginTitle")}</h1>
          <p className="flex items-center gap-1.5 text-xs text-ink-secondary">
            <ShieldCheck className="h-4 w-4 shrink-0 text-success" aria-hidden="true" />
            <span>{t("official.loginSubtitle")}</span>
          </p>
        </CardHeader>

        <CardContent>
          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
            {errorMsg ? <Alert tone="danger">{errorMsg}</Alert> : null}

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
              <label htmlFor="off-department" className="block text-sm font-semibold text-ink">
                {t("official.departmentSelectLabel")}
              </label>
              <select
                id="off-department"
                value={department}
                onChange={(e) => setDepartment(e.target.value)}
                className="flex min-h-12 w-full rounded-xl border border-border-strong bg-surface px-3.5 py-2.5 text-base text-ink focus-visible:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {DEPARTMENT_OPTIONS.map((dept) => (
                  <option key={dept} value={dept}>
                    {dept === "ALL" ? t("official.allDesksOption") : dept}
                  </option>
                ))}
              </select>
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
