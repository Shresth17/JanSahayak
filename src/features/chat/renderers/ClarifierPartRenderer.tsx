"use client";

import * as React from "react";
import { CheckCircle2, HelpCircle } from "lucide-react";
import { useTranslations } from "next-intl";
import type { MessagePart } from "@/core/api/schemas";
import { usePortalPreferences } from "@/shared/hooks/usePortalPreferences";
import { ListenButton } from "../audio/ListenButton";
import { inferBilingualMap, resolveBilingualText } from "./bilingualFallback";
import { Button } from "@/shared/ui/Button";
import { Badge } from "@/shared/ui/Badge";
import type { MessageRendererProps } from "./registry";

type ClarifierPart = Extract<MessagePart, { kind: "clarifier" }>;

export function ClarifierPartRenderer({
  part,
  ctx,
}: MessageRendererProps<ClarifierPart>): React.ReactElement {
  const t = useTranslations("chat");
  const locale = usePortalPreferences((s) => s.locale);
  const voiceLocale = usePortalPreferences((s) => s.voiceLocale);
  const isAnswered = Boolean(part.answered);

  const effectiveMap = part.question_i18n ?? inferBilingualMap(part.question);
  const displayQuestion = resolveBilingualText(part.question, effectiveMap, locale);
  const spokenQuestion = resolveBilingualText(part.question, effectiveMap, voiceLocale);

  const displayReplies = part.quickReplies_i18n?.[locale] ?? part.quickReplies;

  return (
    <div className="space-y-3 rounded-xl border border-info/30 bg-info-soft/40 p-3.5">
      <div className="flex items-start gap-2">
        <HelpCircle className="mt-0.5 h-5 w-5 shrink-0 text-info" aria-hidden="true" />
        <div className="space-y-1">
          <p className="text-sm font-semibold text-ink">{displayQuestion}</p>
          <p className="text-xs text-ink-secondary">{t("clarifierOnceHint")}</p>
        </div>
      </div>

      <ListenButton
        clipId={`${ctx.messageId}_clarifier_${part.interruptId}`}
        audioUrl={part.audioUrl}
        textFallback={spokenQuestion}
        textByLocale={effectiveMap}
        allowBrowserTts={ctx.browserTts}
      />

      {isAnswered ? (
        <Badge variant="success">
          <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{t("clarifierAnswered")}</span>
        </Badge>
      ) : displayReplies && displayReplies.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {displayReplies.map((reply) => (
            <Button
              key={reply}
              type="button"
              size="sm"
              variant="outline"
              onClick={() =>
                ctx.onQuickReply?.(reply, {
                  messageId: ctx.messageId,
                  interruptId: part.interruptId,
                  slot: part.slot,
                })
              }
            >
              {reply}
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
