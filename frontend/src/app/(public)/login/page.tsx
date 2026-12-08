"use client";

import * as React from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ShieldCheck } from "lucide-react";
import { useTranslations } from "next-intl";
import { ensureDefaultAuthProvidersRegistered } from "@/core/auth/providers";
import { resolveAuthProviderForMethod } from "@/core/auth/registry";
import { sanitizeNextPath } from "@/core/auth/safeRedirect";
import { AuthForm, GuidedLoginWizard } from "@/features/auth";
import { usePortalConfig } from "@/shared/hooks/usePortalConfig";
import { usePortalPreferences } from "@/shared/hooks/usePortalPreferences";
import { resolveLocalizedText } from "@/shared/i18n/registry";
import { Alert } from "@/shared/ui/Alert";
import { Badge } from "@/shared/ui/Badge";
import { Card, CardContent, CardHeader } from "@/shared/ui/Card";
import { LanguageSwitcher } from "@/shared/ui/LanguageSwitcher";
import { OfficerPortalLink } from "@/shared/ui/OfficerPortalLink";

ensureDefaultAuthProvidersRegistered();

function LoginContent(): React.ReactElement {
  const router = useRouter();
  const searchParams = useSearchParams();
  const t = useTranslations();
  const locale = usePortalPreferences((s) => s.locale);
  const { data: config, error: configError } = usePortalConfig();
  const [guided, setGuided] = React.useState(true);
  const [authenticated, setAuthenticated] = React.useState(false);
  const [startPostAuth, setStartPostAuth] = React.useState(false);

  const safeNext = sanitizeNextPath(searchParams.get("next"));
  const landingPath = safeNext.split(/[?#]/)[0] === "/onboarding" ? "/" : safeNext;
  const method = config?.auth.method ?? "phone_last4";
  const provider = React.useMemo(() => resolveAuthProviderForMethod(method), [method]);
  const portalName = config
    ? resolveLocalizedText(config.portalName, locale)
    : t("app.brandFallback");

  return (
    <div className="flex min-h-dvh flex-col">
      <div className="flex justify-end px-3 pt-2 sm:px-6">
        <OfficerPortalLink />
      </div>
      <main className="mx-auto flex w-full max-w-lg flex-1 flex-col justify-center px-4 pb-10 sm:px-8">
        <div className="mb-8 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary text-primary-foreground font-bold">
              JS
            </div>
            <div>
              <p className="text-base font-bold text-ink leading-tight">{portalName}</p>
              <p className="text-xs text-ink-secondary">{t("app.tagline")}</p>
            </div>
          </div>
          <LanguageSwitcher supportedCodes={config?.supportedLanguages} />
        </div>

        {config?.auth.demoBanner ? (
          <div className="mb-3 flex items-center justify-between rounded-xl border border-warning/30 bg-warning-soft px-3.5 py-2 text-xs text-warning">
            <span className="font-semibold">{t("app.demoBannerTitle")}</span>
            <Badge variant="warning">{t("app.demoBadge")}</Badge>
          </div>
        ) : null}

        <Card className="overflow-hidden rounded-3xl shadow-lg shadow-primary/5">
          <div className="h-1.5 bg-primary" />
          {!guided && (
            <CardHeader className="space-y-2 p-6 sm:p-8">
              <h1 className="text-2xl font-bold tracking-tight text-ink">
                {t("auth.common.welcomeHeading")}
              </h1>
              <p className="flex items-center gap-1.5 text-xs text-ink-secondary">
                <ShieldCheck className="h-4 w-4 shrink-0 text-success" aria-hidden="true" />
                <span>{t("auth.common.trustLine")}</span>
              </p>
            </CardHeader>
          )}
          <CardContent className={guided ? "p-6 sm:p-8" : "px-6 pb-6 sm:px-8 sm:pb-8"}>
            {configError ? (
              <Alert tone="danger" className="mb-4">
                {t("errors.demoModeBlocked")}
              </Alert>
            ) : null}

            {guided ? (
              <GuidedLoginWizard
                config={config}
                startPostAuth={startPostAuth}
                onAuthenticated={() => setAuthenticated(true)}
                onComplete={() => router.replace(landingPath)}
              />
            ) : (
              <AuthForm
                provider={provider}
                consentVersion={config?.auth.consentVersion ?? "dpdp-v1.0"}
                onSuccess={(result) => {
                  if (result.isNewUser && config?.features.onboardingProfile !== false) {
                    setStartPostAuth(true);
                    setAuthenticated(true);
                    setGuided(true);
                    return;
                  }
                  router.replace(landingPath);
                }}
              />
            )}
            {!authenticated && (
              <button
                type="button"
                className="mt-3 min-h-12 text-sm text-primary underline"
                onClick={() => setGuided((current) => !current)}
              >
                {t(guided ? "auth.wizard.switchToStandard" : "auth.wizard.switchToGuided")}
              </button>
            )}
          </CardContent>
        </Card>
      </main>
    </div>
  );
}

export default function LoginPage(): React.ReactElement {
  return (
    <React.Suspense
      fallback={
        <main className="mx-auto flex min-h-dvh max-w-md items-center justify-center p-6 text-sm text-ink-secondary">
          ...
        </main>
      }
    >
      <LoginContent />
    </React.Suspense>
  );
}
