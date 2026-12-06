"use client";

import * as React from "react";
import { UserCheck } from "lucide-react";
import { useTranslations } from "next-intl";
import type { MessagePart } from "@/core/api/schemas";
import { usePortalPreferences } from "@/shared/hooks/usePortalPreferences";
import { ListenButton } from "../audio/ListenButton";
import { inferBilingualMap, resolveBilingualText } from "./bilingualFallback";
import type { MessageRendererProps } from "./registry";

type ReviewPendingPart = Extract<MessagePart, { kind: "review_pending" }>;

export function ReviewPendingRenderer({
  part,
  ctx,
}: MessageRendererProps<ReviewPendingPart>): React.ReactElement {
  const t = useTranslations("chat.cards");
  const locale = usePortalPreferences((s) => s.locale);
  const voiceLocale = usePortalPreferences((s) => s.voiceLocale);
  const rawNote = part.note ?? t("reviewPendingDefault");
  const noteMap = part.note_i18n ?? inferBilingualMap(rawNote);
  const body = resolveBilingualText(rawNote, noteMap, locale);
  const spokenBody = resolveBilingualText(rawNote, noteMap, voiceLocale);

  return (
    <div className="space-y-3 rounded-xl border border-border-subtle bg-surface-muted/70 p-3.5 text-ink">
      <div className="flex items-start gap-2.5">
        <UserCheck className="mt-0.5 h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
        <div className="space-y-1">
          <h3 className="text-sm font-bold text-ink">{t("reviewPendingTitle")}</h3>
          <p className="text-sm text-ink-secondary">{body}</p>
        </div>
      </div>

      <ListenButton
        clipId={`${ctx.messageId}_review`}
        audioUrl={part.audioUrl}
        textFallback={spokenBody}
        textByLocale={noteMap}
        allowBrowserTts={ctx.browserTts}
      />
    </div>
  );
}
