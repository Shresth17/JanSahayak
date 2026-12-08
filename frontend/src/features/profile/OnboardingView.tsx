"use client";

import * as React from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { apiFetch } from "@/core/api/http";
import { MeResponseSchema, type MePatch, type MeResponse, type PortalConfig } from "@/core/api/schemas";
import { usePortalPreferences } from "@/shared/hooks/usePortalPreferences";
import { listLocales } from "@/shared/i18n/registry";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { Card, CardContent, CardHeader } from "@/shared/ui/Card";
import { Input } from "@/shared/ui/Input";
import { ConfigLocationFields } from "./ConfigLocationFields";
import { OnboardingVoiceGuide } from "./OnboardingVoiceGuide";

export function OnboardingView({
  me,
  config,
  onDone,
}: {
  me: MeResponse;
  config: PortalConfig;
  onDone: () => void;
}): React.ReactElement {
  const t = useTranslations("onboarding");
  const appT = useTranslations("app");
  const queryClient = useQueryClient();
  const setLocale = usePortalPreferences((s) => s.setLocale);

  const [displayName, setDisplayName] = React.useState(me.display_name ?? "");
  const [preferredLocale, setPreferredLocale] = React.useState(me.preferred_locale);
  const [defaultLocation, setDefaultLocation] = React.useState<Record<string, string>>(
    me.default_location ?? {},
  );
  const [profileExtra, setProfileExtra] = React.useState<Record<string, string>>(
    me.profile_extra ?? {},
  );
  const [errorText, setErrorText] = React.useState<string | null>(null);

  const locales = React.useMemo(
    () => listLocales().filter((l) => config.supportedLanguages.includes(l.code)),
    [config.supportedLanguages],
  );

  const mutation = useMutation({
    mutationFn: (patch: MePatch) =>
      apiFetch("/api/me", MeResponseSchema, {
        method: "PATCH",
        body: patch as Record<string, unknown>,
      }),
    onSuccess: (updated) => {
      queryClient.setQueryData(["me"], updated);
      setLocale(updated.preferred_locale);
      onDone();
    },
    onError: () => {
      setErrorText(appT("retry"));
    },
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorText(null);
    mutation.mutate({
      display_name: displayName.trim(),
      preferred_locale: preferredLocale,
      default_location: defaultLocation,
      profile_extra: profileExtra,
    });
  };

  return (
    <div className="mx-auto max-w-lg py-4">
      <Card className="overflow-hidden">
        <CardHeader className="civic-panel">
          <h1 className="text-2xl font-bold">{t("title")}</h1>
          <p className="text-base leading-relaxed">{t("subtitle")}</p>
        </CardHeader>
        <CardContent className="p-5">
          <form onSubmit={handleSubmit} className="space-y-5">
            <OnboardingVoiceGuide />
            {errorText ? <Alert tone="danger">{errorText}</Alert> : null}

            <div className="space-y-1.5">
              <label htmlFor="onb-name" className="block text-sm font-semibold text-ink">
                {t("displayNameLabel")}
              </label>
              <Input
                id="onb-name"
                value={displayName}
                placeholder={t("displayNamePlaceholder")}
                disabled={mutation.isPending}
                onChange={(e) => setDisplayName(e.target.value)}
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="onb-locale" className="block text-sm font-semibold text-ink">
                {t("preferredLocaleLabel")}
              </label>
              <select
                id="onb-locale"
                value={preferredLocale}
                disabled={mutation.isPending}
                onChange={(e) => {
                  const code = e.target.value;
                  setPreferredLocale(code);
                  setLocale(code);
                }}
                className="flex min-h-12 w-full rounded-xl border border-border-strong bg-surface px-3.5 py-2.5 text-base text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {locales.map((l) => (
                  <option key={l.code} value={l.code}>
                    {l.nativeLabel}
                  </option>
                ))}
              </select>
            </div>

            <ConfigLocationFields
              config={config}
              locationValues={defaultLocation}
              extraValues={profileExtra}
              onLocationChange={setDefaultLocation}
              onExtraChange={setProfileExtra}
              disabled={mutation.isPending}
            />

            <div className="flex flex-col gap-3 pt-2 sm:flex-row-reverse">
              <Button type="submit" className="w-full sm:flex-1" disabled={mutation.isPending}>
                {mutation.isPending ? appT("saving") : t("saveAndContinue")}
              </Button>
              <Button
                type="button"
                variant="outline"
                className="w-full sm:w-auto"
                disabled={mutation.isPending}
                onClick={onDone}
              >
                {t("skipToChat")}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
