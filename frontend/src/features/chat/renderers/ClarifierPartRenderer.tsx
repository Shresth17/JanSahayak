"use client";

import * as React from "react";
import { CheckCircle2, Clock, HelpCircle, Loader2, MapPin, RotateCcw } from "lucide-react";
import { useTranslations } from "next-intl";
import type { GeoPoint, MessagePart } from "@/core/api/schemas";
import { usePortalPreferences } from "@/shared/hooks/usePortalPreferences";
import { useDeviceLocation } from "../attachments/useDeviceLocation";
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
  const [optionalFeedbackNote, setOptionalFeedbackNote] = React.useState("");
  const isAnswered = Boolean(part.answered);
  const isLocationSlot = /loc|ward|gp|block|area|address|jurisdiction/i.test(part.slot);

  const handleCapturedLocation = React.useCallback(
    (geo: GeoPoint) => {
      ctx.onShareLocation?.(geo, {
        messageId: ctx.messageId,
        interruptId: part.interruptId,
        slot: part.slot,
      });
    },
    [ctx, part.interruptId, part.slot],
  );
  const { locating, denied, requestLocation } = useDeviceLocation(handleCapturedLocation);

  const effectiveMap = part.question_i18n ?? inferBilingualMap(part.question);
  const displayQuestion = resolveBilingualText(part.question, effectiveMap, locale);
  const spokenQuestion = resolveBilingualText(part.question, effectiveMap, voiceLocale);

  const displayReplies = part.quickReplies_i18n?.[locale] ?? part.quickReplies;
  const isResolutionCheck =
    part.requestedBy === "resolution" ||
    part.slot === "resolution_feedback" ||
    part.interruptId.startsWith("res_feedback_");
  const isVerifyingStep = isResolutionCheck && part.interruptId.includes("_deferred_");
  const isFollowup =
    !isResolutionCheck && (Boolean(part.requestedBy) || part.interruptId.startsWith("followup_"));

  const hintKey = isResolutionCheck
    ? isVerifyingStep
      ? "clarifierVerifyingHint"
      : "clarifierResolutionHint"
    : isFollowup
      ? "clarifierFollowupHint"
      : part.notedPoints !== undefined || part.interruptId.includes(":")
        ? "clarifierConversationalHint"
        : "clarifierOnceHint";

  const cardClass = isResolutionCheck
    ? "space-y-3 rounded-xl border border-primary/40 bg-surface p-3.5 shadow-xs"
    : isFollowup
      ? "space-y-3 rounded-xl border border-warning/40 bg-warning-soft/35 p-3.5"
      : "space-y-3 rounded-xl border border-info/30 bg-info-soft/40 p-3.5";

  const noteInputId = `res-note-${part.interruptId}`;

  return (
    <div className={cardClass}>
      {isResolutionCheck ? (
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={isVerifyingStep ? "info" : "success"}>
            {isVerifyingStep ? t("clarifierVerifyingBadge") : t("clarifierResolutionBadge")}
          </Badge>
          {part.caseId ? (
            <span className="font-mono text-[11px] font-semibold text-ink-secondary">
              {part.caseId}
            </span>
          ) : null}
        </div>
      ) : isFollowup ? (
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="warning">
            {part.requestedBy === "official"
              ? t("clarifierOfficialRequestedBadge")
              : t("clarifierAgentRequestedBadge")}
          </Badge>
          {part.caseId ? (
            <span className="font-mono text-[11px] font-semibold text-ink-secondary">
              {part.caseId}
            </span>
          ) : null}
        </div>
      ) : null}

      <div className="flex items-start gap-2">
        {isResolutionCheck ? (
          <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
        ) : (
          <HelpCircle
            className={`mt-0.5 h-5 w-5 shrink-0 ${isFollowup ? "text-warning" : "text-info"}`}
            aria-hidden="true"
          />
        )}
        <div className="space-y-1.5">
          <p className="text-sm font-semibold text-ink">{displayQuestion}</p>
          {part.notedPoints && part.notedPoints.length > 0 ? (
            <div className="rounded-lg border border-border-subtle bg-surface/80 px-2.5 py-2 text-xs text-ink-secondary">
              <p className="font-semibold text-ink">{t("clarifierNotedPointsTitle")}:</p>
              <ul className="mt-1 list-disc space-y-0.5 ps-4">
                {part.notedPoints.map((pt, idx) => (
                  <li key={`${idx}-${pt.slice(0, 16)}`}>{pt}</li>
                ))}
              </ul>
            </div>
          ) : null}
          <p className="text-xs text-ink-secondary">{t(hintKey)}</p>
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
      ) : (
        <div className="space-y-2.5">
          {isResolutionCheck ? (
            <div>
              <label htmlFor={noteInputId} className="sr-only">
                {t("clarifierResolutionNotePlaceholder")}
              </label>
              <input
                id={noteInputId}
                type="text"
                value={optionalFeedbackNote}
                onChange={(e) => setOptionalFeedbackNote(e.target.value)}
                placeholder={t("clarifierResolutionNotePlaceholder")}
                className="w-full rounded-lg border border-border-subtle bg-canvas px-3 py-2 text-xs text-ink placeholder:text-ink-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
            </div>
          ) : null}

          {isLocationSlot && ctx.onShareLocation ? (
            <div className="space-y-1.5">
              <Button
                type="button"
                size="sm"
                variant="primary"
                disabled={locating}
                onClick={requestLocation}
              >
                {locating ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <MapPin className="h-4 w-4" aria-hidden="true" />
                )}
                <span>{locating ? t("locatingNow") : t("sendCurrentLocation")}</span>
              </Button>
              {denied ? <p className="text-xs text-warning">{t("locationDenied")}</p> : null}
            </div>
          ) : null}

          {displayReplies && displayReplies.length > 0 ? (
            <div className="flex flex-wrap gap-2">
              {displayReplies.map((reply) => {
                const isReopenChoice =
                  isResolutionCheck &&
                  /reopen|not satisfied|असंतुष्ट|पुनः खोल/i.test(reply);
                const isDeferChoice =
                  isResolutionCheck &&
                  /time|verify|समय|जांच/i.test(reply);
                const isSatisfiedChoice =
                  isResolutionCheck && !isReopenChoice && !isDeferChoice;
                return (
                  <Button
                    key={reply}
                    type="button"
                    size="sm"
                    variant={
                      isSatisfiedChoice
                        ? "primary"
                        : isReopenChoice
                          ? "danger"
                          : "outline"
                    }
                    onClick={() => {
                      const trimmedNote = optionalFeedbackNote.trim();
                      const payloadText =
                        isResolutionCheck && trimmedNote
                          ? `${reply}: ${trimmedNote}`
                          : reply;
                      ctx.onQuickReply?.(payloadText, {
                        messageId: ctx.messageId,
                        interruptId: part.interruptId,
                        slot: part.slot,
                      });
                    }}
                  >
                    {isSatisfiedChoice ? (
                      <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                    ) : isDeferChoice ? (
                      <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                    ) : isReopenChoice ? (
                      <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    ) : null}
                    <span>{reply}</span>
                  </Button>
                );
              })}
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
