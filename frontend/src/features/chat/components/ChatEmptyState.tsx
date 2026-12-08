"use client";

import * as React from "react";
import Link from "next/link";
import { ChevronRight, Droplets, FileText, MapPin, MessageCircle, Mic, ShieldCheck, Sparkles, Zap, type LucideIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import type { PortalConfig } from "@/core/api/schemas";
import { usePortalPreferences } from "@/shared/hooks/usePortalPreferences";
import { resolveLocalizedText } from "@/shared/i18n/registry";
import { ComplaintScopeGuide } from "./ComplaintScopeGuide";

const topicIcons = new Map<string, LucideIcon>([["droplets", Droplets], ["zap", Zap], ["map-pin", MapPin], ["sparkles", Sparkles]]);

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
    <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-3 py-4 sm:px-6">
      <section className="civic-panel mx-auto max-w-2xl space-y-2 rounded-xl px-5 py-5 sm:px-6">
        <h2 className="text-xl font-bold sm:text-2xl">{welcomeTitle || t("emptyTitle")}</h2>
        <p className="max-w-lg text-base leading-relaxed">{welcomeBody || t("emptySubtitle")}</p>
      </section>
      <div className="mx-auto flex max-w-2xl flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <span className="inline-flex items-center gap-2 text-sm text-ink-secondary">
          <Mic className="size-5 shrink-0 text-primary" aria-hidden="true" />{t("gettingStartedHint")}
        </span>
        <Link href="/complaints" className="inline-flex min-h-11 items-center gap-2 text-sm font-semibold text-primary underline underline-offset-4">
          <FileText className="size-4" aria-hidden="true" />{t("trackComplaints")}
        </Link>
      </div>

      <div className="mx-auto w-full max-w-2xl space-y-3">
        {config.quickActions.length > 0 ? (
          <p className="text-sm font-semibold text-ink-secondary">{t("chooseExample")}</p>
        ) : null}
        <div className="grid gap-3 sm:grid-cols-2">
          {config.quickActions.map((qa) => {
            const Icon = topicIcons.get(qa.icon ?? "") ?? MessageCircle;
            return (
              <button
                key={qa.id}
                type="button"
                onClick={() => onSelectPrompt(resolveLocalizedText(qa.prompt, locale))}
                className="group flex min-h-14 items-center gap-3 rounded-xl border border-border-subtle bg-surface px-3 py-2.5 text-start text-sm font-semibold text-ink shadow-sm transition-colors hover:border-primary hover:bg-primary/5 cursor-pointer"
              >
                <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-surface-muted text-primary"><Icon className="size-5" aria-hidden="true" /></span>
                <span className="flex-1">{resolveLocalizedText(qa.label, locale)}</span>
                <ChevronRight className="h-4 w-4 shrink-0 text-primary transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5" aria-hidden="true" />
              </button>
            );
          })}
        </div>
      </div>

      {config.cartridgeId === "up-jansunwai-1076" && <ComplaintScopeGuide browserTts={config.features.browserTts} />}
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
