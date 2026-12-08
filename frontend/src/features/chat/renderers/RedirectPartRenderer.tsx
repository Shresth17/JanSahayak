"use client";

import * as React from "react";
import Link from "next/link";
import { ArrowRight, Info } from "lucide-react";
import { useTranslations } from "next-intl";
import type { MessagePart } from "@/core/api/schemas";
import { usePortalPreferences } from "@/shared/hooks/usePortalPreferences";
import { resolveLocalizedText } from "@/shared/i18n/registry";
import { MessageListenButton } from "../audio/MessageListenButton";
import { Button } from "@/shared/ui/Button";
import type { MessageRendererProps } from "./registry";

type RedirectPart = Extract<MessagePart, { kind: "redirect" }>;

export function RedirectPartRenderer({
  part,
  ctx,
}: MessageRendererProps<RedirectPart>): React.ReactElement {
  const t = useTranslations("chat.cards");
  const locale = usePortalPreferences((s) => s.locale);

  const displayTitle = part.title_i18n
    ? resolveLocalizedText(part.title_i18n, locale) || part.title
    : part.title;
  const displayBody = part.body_i18n
    ? resolveLocalizedText(part.body_i18n, locale) || part.body
    : part.body;
  const displayCtaLabel = part.cta
    ? part.cta.label_i18n
      ? resolveLocalizedText(part.cta.label_i18n, locale) || part.cta.label
      : part.cta.label
    : undefined;

  return (
    <div className="space-y-3 rounded-xl border border-info/30 bg-info-soft p-3.5 text-ink">
      <div className="flex items-start gap-2.5">
        <Info className="mt-0.5 h-5 w-5 shrink-0 text-info" aria-hidden="true" />
        <div className="space-y-1">
          <p className="text-xs font-semibold text-info">{t("redirectInfo")}</p>
          <h3 className="text-sm font-bold text-ink">{displayTitle}</h3>
          <p className="text-sm text-ink-secondary">{displayBody}</p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <MessageListenButton part={part} messageId={ctx.messageId} browserTts={ctx.browserTts} />
        {part.cta && displayCtaLabel ? (
          <Button asChild size="md" variant="outline">
            <Link href={part.cta.href}>
              <span>{displayCtaLabel}</span>
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Link>
          </Button>
        ) : null}
      </div>
    </div>
  );
}
