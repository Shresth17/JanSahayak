"use client";

import * as React from "react";
import Link from "next/link";
import { ArrowUpRight, RefreshCw } from "lucide-react";
import { useTranslations } from "next-intl";
import type { MessagePart } from "@/core/api/schemas";
import { formatEta } from "@/core/format/eta";
import { usePortalPreferences } from "@/shared/hooks/usePortalPreferences";
import { ListenButton } from "../audio/ListenButton";
import { inferBilingualMap, resolveBilingualText } from "./bilingualFallback";
import { Badge } from "@/shared/ui/Badge";
import type { MessageRendererProps } from "./registry";

type StatusUpdatePart = Extract<MessagePart, { kind: "status_update" }>;

export function StatusUpdateRenderer({
  part,
  ctx,
}: MessageRendererProps<StatusUpdatePart>): React.ReactElement {
  const t = useTranslations();
  const locale = usePortalPreferences((s) => s.locale);
  const voiceLocale = usePortalPreferences((s) => s.voiceLocale);
  const noteMap = part.note_i18n ?? (part.note ? inferBilingualMap(part.note) : undefined);

  const displayNote = part.note ? resolveBilingualText(part.note, noteMap, locale) : undefined;
  const spokenNote = part.note ? resolveBilingualText(part.note, noteMap, voiceLocale) : undefined;

  return (
    <div className="space-y-3 rounded-xl border border-border-subtle bg-canvas p-3.5 text-ink">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <RefreshCw className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
          <span className="text-sm font-semibold">
            {t("chat.cards.statusChanged", { from: part.from, to: part.to })}
          </span>
        </div>
        <Link
          href={`/complaints/${encodeURIComponent(part.trackingId)}`}
          className="inline-flex items-center gap-1 text-xs font-semibold text-primary underline"
        >
          <span>{part.trackingId}</span>
          <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
        </Link>
      </div>

      {part.escalated ? (
        <p className="rounded-lg bg-warning-soft px-3 py-2 text-xs font-medium text-warning">
          {t("chat.cards.escalatedNotice")}
        </p>
      ) : null}

      {displayNote ? <p className="text-sm text-ink-secondary">{displayNote}</p> : null}

      {part.escalation ? (
        <ol className="space-y-1.5 border-s-2 border-border-subtle ps-3 text-xs">
          {part.escalation.steps.map((step, idx) => (
            <li key={step.id} className="flex flex-wrap items-center gap-2">
              <Badge
                variant={
                  step.state === "current"
                    ? "primary"
                    : step.state === "done"
                      ? "success"
                      : "default"
                }
              >
                {idx + 1}
              </Badge>
              <span
                className={
                  step.state === "current" ? "font-semibold text-ink" : "text-ink-secondary"
                }
              >
                {resolveBilingualText(
                  step.label,
                  step.label_i18n ?? inferBilingualMap(step.label),
                  locale,
                )}
              </span>
              {step.due ? (
                <span className="text-ink-muted">
                  ({formatEta(step.due, (key, vals) => t(key, vals))})
                </span>
              ) : null}
            </li>
          ))}
        </ol>
      ) : null}

      <ListenButton
        clipId={`${ctx.messageId}_status_${part.trackingId}`}
        audioUrl={part.audioUrl}
        textFallback={
          spokenNote ?? t("chat.cards.statusChanged", { from: part.from, to: part.to })
        }
        textByLocale={noteMap}
        allowBrowserTts={ctx.browserTts}
      />
    </div>
  );
}
