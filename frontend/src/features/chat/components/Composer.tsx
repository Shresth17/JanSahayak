"use client";

import * as React from "react";
import { AlertTriangle, Send, X } from "lucide-react";
import { useTranslations } from "next-intl";
import type { ClarifierTarget } from "@/core/chat/types";
import { detectPiiInDraft } from "@/core/privacy/scrubber";
import { usePortalPreferences } from "@/shared/hooks/usePortalPreferences";
import { resolveLocalizedText } from "@/shared/i18n/registry";
import { Button } from "@/shared/ui/Button";

export function Composer({
  draftText,
  onDraftChange,
  onSubmit,
  canSend,
  isSending,
  activeClarifier,
  onCancelClarifier,
  attachmentBar,
  statusBar,
  leadingControls,
  trailingControls,
}: {
  draftText: string;
  onDraftChange: (next: string) => void;
  onSubmit: () => void;
  canSend: boolean;
  isSending: boolean;
  activeClarifier?: ClarifierTarget | null;
  onCancelClarifier?: () => void;
  attachmentBar?: React.ReactNode;
  statusBar?: React.ReactNode;
  leadingControls?: React.ReactNode;
  trailingControls?: React.ReactNode;
}): React.ReactElement {
  const t = useTranslations("chat");
  const locale = usePortalPreferences((s) => s.locale);
  const textareaRef = React.useRef<HTMLTextAreaElement | null>(null);

  const piiHint = React.useMemo(() => detectPiiInDraft(draftText), [draftText]);
  const showPiiNudge = piiHint.hasPhoneLike || piiHint.hasAadhaarLike;

  React.useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(160, Math.max(48, el.scrollHeight))}px`;
  }, [draftText]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== "Enter" || e.shiftKey) return;
    const isCoarsePointer =
      typeof window !== "undefined" &&
      window.matchMedia &&
      window.matchMedia("(pointer: coarse)").matches;
    if (isCoarsePointer) return;
    e.preventDefault();
    if (canSend && !isSending) {
      onSubmit();
    }
  };

  return (
    <div className="space-y-2 border-t border-border-subtle bg-surface p-3 sm:p-4">
      {activeClarifier ? (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-info/30 bg-info-soft px-3 py-2 text-xs text-info">
          <span className="font-medium line-clamp-2">
            {t("replyingToClarifier", {
              question: activeClarifier.question_i18n
                ? resolveLocalizedText(activeClarifier.question_i18n, locale) ||
                  activeClarifier.question
                : activeClarifier.question,
            })}
          </span>
          {onCancelClarifier ? (
            <button
              type="button"
              onClick={onCancelClarifier}
              aria-label={t("cancelReply")}
              className="inline-flex min-h-8 min-w-8 shrink-0 items-center justify-center rounded-lg hover:bg-black/10"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          ) : null}
        </div>
      ) : null}

      {showPiiNudge ? (
        <div
          role="status"
          className="flex items-start gap-2 rounded-xl border border-warning/30 bg-warning-soft px-3 py-2 text-xs text-warning"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{t("piiNudge")}</span>
        </div>
      ) : null}

      {statusBar}
      {attachmentBar}

      <div className="flex flex-wrap items-end gap-2">
        {leadingControls}

        <div className="order-first w-full min-w-0">
          <label htmlFor="chat-composer-input" className="sr-only">
            {t("composerPlaceholder")}
          </label>
          <textarea
            id="chat-composer-input"
            ref={textareaRef}
            rows={1}
            value={draftText}
            onChange={(e) => onDraftChange(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={t("composerPlaceholder")}
            className="min-h-12 w-full resize-none rounded-xl border border-border-subtle bg-canvas px-3.5 py-2.5 text-base text-ink placeholder:text-ink-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        </div>

        {trailingControls}

        <Button
          type="button"
          size="md"
          className="ms-auto"
          variant="primary"
          disabled={!canSend || isSending}
          onClick={onSubmit}
          aria-label={t("send")}
          title={t("send")}
        >
          <Send className="h-5 w-5" aria-hidden="true" />
          {t("send")}
        </Button>
      </div>
    </div>
  );
}
