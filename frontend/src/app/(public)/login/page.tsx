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
import { PortalBrand } from "@/shared/ui/PortalBrand";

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
      <header className="border-b border-border-subtle bg-surface">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2 px-4 py-3 sm:px-6">
          <PortalBrand title={portalName} />
          <div className="ms-auto flex flex-wrap items-center justify-end gap-1 sm:gap-4">
            <LanguageSwitcher supportedCodes={config?.supportedLanguages} />
            <OfficerPortalLink />
          </div>
        </div>
      </header>
      <main className="mx-auto grid w-full max-w-5xl flex-1 content-center gap-4 px-4 py-5 sm:px-6 lg:grid-cols-[0.86fr_1.14fr] lg:gap-0 lg:py-12">
        <section aria-label={t("app.tagline")} className="civic-panel flex flex-col justify-center gap-3 rounded-2xl px-5 py-5 sm:px-8 lg:rounded-e-none lg:p-10">
          <p className="text-sm font-semibold">{t("app.tagline")}</p>
          <h2 className="text-2xl font-bold leading-tight sm:text-3xl">{t("app.loginWelcome")}</h2>
          <p className="max-w-sm text-base leading-relaxed">{t("app.loginHelp")}</p>
        </section>

        <Card className="min-w-0 overflow-hidden rounded-2xl shadow-sm lg:rounded-s-none">
          {config?.auth.demoBanner ? (
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-warning/30 bg-warning-soft px-5 py-2 text-xs text-warning">
              <span className="font-semibold">{t("app.demoBannerTitle")}</span>
              <Badge variant="warning">{t("app.demoBadge")}</Badge>
            </div>
          ) : null}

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
