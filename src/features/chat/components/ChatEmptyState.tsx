"use client";

import * as React from "react";
import { ShieldCheck, Sparkles } from "lucide-react";
import { useTranslations } from "next-intl";
import type { PortalConfig } from "@/core/api/schemas";
import { usePortalPreferences } from "@/shared/hooks/usePortalPreferences";
import { resolveLocalizedText } from "@/shared/i18n/registry";

export function ChatEmptyState({
  config,
  onSelectPrompt,
}: {
  config: PortalConfig;
  onSelectPrompt: (promptText: string) => void;
}): React.ReactElement {
  const t = useTranslations("chat");
  const locale = usePortalPreferences((s) => s.locale);

  const welcomeTitle = resolveLocalizedText(config.welcomeTitle, locale);
  const welcomeBody = resolveLocalizedText(config.welcomeBody, locale);
  const disclaimer = resolveLocalizedText(config.disclaimer, locale);

  return (
    <div className="flex flex-1 flex-col justify-center gap-5 overflow-y-auto p-5 sm:p-8">
      <div className="mx-auto max-w-lg space-y-2 text-center">
        <h2 className="text-xl font-bold text-ink sm:text-2xl">
          {welcomeTitle || t("emptyTitle")}
        </h2>
        <p className="text-sm text-ink-secondary">{welcomeBody || t("emptySubtitle")}</p>
      </div>

      <div className="mx-auto grid w-full max-w-xl gap-2.5 sm:grid-cols-2">
        {config.quickActions.map((qa) => (
          <button
            key={qa.id}
            type="button"
            onClick={() => onSelectPrompt(resolveLocalizedText(qa.prompt, locale))}
            className="flex min-h-12 items-center gap-2.5 rounded-xl border border-border-subtle bg-canvas px-4 py-3 text-start text-sm font-semibold text-ink transition-colors hover:border-primary hover:bg-primary/5 cursor-pointer"
          >
            <Sparkles className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
            <span>{resolveLocalizedText(qa.label, locale)}</span>
          </button>
        ))}
      </div>

      <div className="mx-auto max-w-md space-y-1 text-center text-xs text-ink-muted">
        <p className="inline-flex items-center justify-center gap-1.5">
          <ShieldCheck className="h-3.5 w-3.5 text-success" aria-hidden="true" />
          <span>{t("privacyHint")}</span>
        </p>
        {disclaimer ? <p>{disclaimer}</p> : null}
      </div>
    </div>
  );
}
