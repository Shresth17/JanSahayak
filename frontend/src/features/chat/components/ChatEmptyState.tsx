"use client";

import * as React from "react";
import Link from "next/link";
import { ArrowUpRight, FileText, MessageCircle, Mic, ShieldCheck } from "lucide-react";
import { useTranslations } from "next-intl";
import type { PortalConfig } from "@/core/api/schemas";
import { usePortalPreferences } from "@/shared/hooks/usePortalPreferences";
import { resolveLocalizedText } from "@/shared/i18n/registry";
import { ComplaintScopeGuide } from "./ComplaintScopeGuide";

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
    <div className="flex flex-1 flex-col gap-6 overflow-y-auto px-5 py-8 sm:px-10">
      <div className="mx-auto max-w-xl space-y-4 text-center">
        <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl bg-primary/10 text-primary">
          <MessageCircle className="h-8 w-8" aria-hidden="true" />
        </div>
        <h2 className="text-2xl font-bold tracking-tight text-ink sm:text-3xl">
          {welcomeTitle || t("emptyTitle")}
        </h2>
        <p className="text-sm leading-6 text-ink-secondary sm:text-base">{welcomeBody || t("emptySubtitle")}</p>
      </div>

      {config.cartridgeId === "up-jansunwai-1076" ? (
        <ComplaintScopeGuide browserTts={config.features.browserTts} />
      ) : null}

      <div className="mx-auto flex w-full max-w-2xl flex-wrap items-center justify-between gap-3 rounded-2xl bg-surface-muted px-4 py-3 text-sm text-ink-secondary">
        <span className="flex items-center gap-2"><Mic className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />{t("gettingStartedHint")}</span>
        <Link href="/complaints" className="inline-flex min-h-10 items-center gap-2 font-semibold text-primary underline underline-offset-4"><FileText className="h-4 w-4" aria-hidden="true" />{t("trackComplaints")}</Link>
      </div>

      <div className="mx-auto w-full max-w-2xl space-y-3">
        {config.quickActions.length > 0 ? (
          <p className="text-sm font-semibold text-ink-secondary">{t("chooseExample")}</p>
        ) : null}
        <div className="grid gap-3 sm:grid-cols-2">
          {config.quickActions.map((qa) => (
            <button
              key={qa.id}
              type="button"
              onClick={() => onSelectPrompt(resolveLocalizedText(qa.prompt, locale))}
              className="group flex min-h-16 items-center justify-between gap-3 rounded-2xl border border-border-subtle bg-surface px-4 py-4 text-start text-sm font-semibold text-ink shadow-sm transition-colors hover:border-primary hover:bg-primary/5 cursor-pointer"
            >
              <span>{resolveLocalizedText(qa.label, locale)}</span>
              <ArrowUpRight className="h-4 w-4 shrink-0 text-primary transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5" aria-hidden="true" />
            </button>
          ))}
        </div>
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
