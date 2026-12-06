"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { usePortalPreferences, type TextSize } from "@/shared/hooks/usePortalPreferences";
import { listLocales } from "@/shared/i18n/registry";
import { Button } from "@/shared/ui/Button";
import type { ProfileSectionProps } from "../registry";

const TEXT_SIZES: TextSize[] = ["sm", "md", "lg", "xl"];

export function AccessibilitySection({
  config,
  onUpdateMe,
}: ProfileSectionProps): React.ReactElement {
  const t = useTranslations("profile");

  const locale = usePortalPreferences((s) => s.locale);
  const setLocale = usePortalPreferences((s) => s.setLocale);
  const voiceLocale = usePortalPreferences((s) => s.voiceLocale);
  const setVoiceLocale = usePortalPreferences((s) => s.setVoiceLocale);
  const theme = usePortalPreferences((s) => s.theme);
  const setTheme = usePortalPreferences((s) => s.setTheme);
  const contrast = usePortalPreferences((s) => s.contrast);
  const setContrast = usePortalPreferences((s) => s.setContrast);
  const textSize = usePortalPreferences((s) => s.textSize);
  const setTextSize = usePortalPreferences((s) => s.setTextSize);
  const reduceMotion = usePortalPreferences((s) => s.reduceMotion);
  const setReduceMotion = usePortalPreferences((s) => s.setReduceMotion);

  const locales = React.useMemo(
    () => listLocales().filter((l) => config.supportedLanguages.includes(l.code)),
    [config.supportedLanguages],
  );

  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <label htmlFor="prof-locale" className="block text-sm font-semibold text-ink">
          {t("textLocaleLabel")}
        </label>
        <select
          id="prof-locale"
          value={locale}
          onChange={(e) => {
            const next = e.target.value;
            setLocale(next);
            void onUpdateMe({ preferred_locale: next });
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

      <div className="space-y-1.5">
        <label htmlFor="prof-voice-locale" className="block text-sm font-semibold text-ink">
          {t("voiceLocaleLabel")}
        </label>
        <select
          id="prof-voice-locale"
          value={voiceLocale}
          onChange={(e) => {
            const next = e.target.value;
            setVoiceLocale(next);
            void onUpdateMe({ preferred_voice_locale: next });
          }}
          className="flex min-h-12 w-full rounded-xl border border-border-strong bg-surface px-3.5 py-2.5 text-base text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {locales.map((l) => (
            <option key={l.code} value={l.code}>
              {l.nativeLabel}
            </option>
          ))}
        </select>
        <p className="text-xs text-ink-muted">{t("voiceLocaleHelp")}</p>
      </div>

      <div className="space-y-1.5">
        <p className="text-sm font-semibold text-ink">{t("textSizeLabel")}</p>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {TEXT_SIZES.map((sz) => (
            <Button
              key={sz}
              type="button"
              size="sm"
              variant={textSize === sz ? "primary" : "outline"}
              onClick={() => setTextSize(sz)}
            >
              {t(`textSizes.${sz}`)}
            </Button>
          ))}
        </div>
      </div>

      <div className="space-y-2.5">
        <label className="flex min-h-12 items-center justify-between gap-3 rounded-xl border border-border-subtle px-3.5 py-2 cursor-pointer">
          <span className="text-sm font-medium text-ink">{t("darkModeLabel")}</span>
          <input
            type="checkbox"
            checked={theme === "dark"}
            onChange={(e) => setTheme(e.target.checked ? "dark" : "light")}
            className="h-5 w-5 accent-primary"
          />
        </label>

        <label className="flex min-h-12 items-center justify-between gap-3 rounded-xl border border-border-subtle px-3.5 py-2 cursor-pointer">
          <span className="text-sm font-medium text-ink">{t("highContrastLabel")}</span>
          <input
            type="checkbox"
            checked={contrast === "high"}
            onChange={(e) => setContrast(e.target.checked ? "high" : "normal")}
            className="h-5 w-5 accent-primary"
          />
        </label>

        <label className="flex min-h-12 items-center justify-between gap-3 rounded-xl border border-border-subtle px-3.5 py-2 cursor-pointer">
          <span className="text-sm font-medium text-ink">{t("reduceMotionLabel")}</span>
          <input
            type="checkbox"
            checked={reduceMotion}
            onChange={(e) => setReduceMotion(e.target.checked)}
            className="h-5 w-5 accent-primary"
          />
        </label>
      </div>
    </div>
  );
}
