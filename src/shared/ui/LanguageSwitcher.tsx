"use client";

import * as React from "react";
import { Globe } from "lucide-react";
import { useTranslations } from "next-intl";
import { listLocales } from "@/shared/i18n/registry";
import { usePortalPreferences } from "@/shared/hooks/usePortalPreferences";
import { cn } from "@/shared/utils/cn";

export function LanguageSwitcher({
  supportedCodes,
  className,
  onLocaleChange,
}: {
  supportedCodes?: string[];
  className?: string;
  onLocaleChange?: (code: string) => void;
}): React.ReactElement {
  const t = useTranslations("app");
  const locale = usePortalPreferences((s) => s.locale);
  const setLocale = usePortalPreferences((s) => s.setLocale);

  const locales = React.useMemo(() => {
    const all = listLocales();
    if (!supportedCodes || supportedCodes.length === 0) return all;
    return all.filter((l) => supportedCodes.includes(l.code));
  }, [supportedCodes]);

  return (
    <div className={cn("inline-flex items-center gap-1.5", className)}>
      <Globe className="h-4 w-4 text-ink-secondary shrink-0" aria-hidden="true" />
      <label htmlFor="js-locale-select" className="sr-only">
        {t("languageLabel")}
      </label>
      <select
        id="js-locale-select"
        value={locale}
        onChange={(e) => {
          const next = e.target.value;
          setLocale(next);
          onLocaleChange?.(next);
        }}
        className="min-h-10 rounded-lg border border-border-subtle bg-surface px-2.5 py-1 text-sm font-medium text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {locales.map((item) => (
          <option key={item.code} value={item.code}>
            {item.nativeLabel}
          </option>
        ))}
      </select>
    </div>
  );
}
