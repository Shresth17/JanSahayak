"use client";

import * as React from "react";
import { observeElementRect, useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDown, Loader2, RotateCcw } from "lucide-react";
import { useTranslations } from "next-intl";
import { isMessagePartKind, type GeoPoint } from "@/core/api/schemas";
import type { LocalChatMessage } from "@/core/chat/types";
import { usePortalPreferences } from "@/shared/hooks/usePortalPreferences";
import { resolveLocalizedText } from "@/shared/i18n/registry";
import { Button } from "@/shared/ui/Button";
import { cn } from "@/shared/utils/cn";
import { MessagePartView } from "../renderers";

type ListRow =
  | { kind: "date"; key: string; label: string }
  | { kind: "message"; key: string; message: LocalChatMessage };

export function MessageList({
  conversationId,
  messages,
  hasOlder,
  isLoadingHistory,
  showEta = true,
  browserTts = true,
  onLoadOlder,
  onRetryMessage,
  onCancelMessage,
  onQuickReply,
  onShareLocation,
}: {
  conversationId: string;
  messages: LocalChatMessage[];
  hasOlder: boolean;
  isLoadingHistory: boolean;
  showEta?: boolean;
  browserTts?: boolean;
  onLoadOlder: () => void;
  onRetryMessage: (msg: LocalChatMessage) => void;
  onCancelMessage?: (msg: LocalChatMessage) => void;
  onQuickReply: (
    text: string,
    interruptMeta: { messageId: string; interruptId: string; slot: string },
  ) => void;
  onShareLocation?: (
    geo: GeoPoint,
    interruptMeta: { messageId: string; interruptId: string; slot: string },
  ) => void;
}): React.ReactElement {
  const t = useTranslations("chat");
  const appT = useTranslations("app");
  const locale = usePortalPreferences((s) => s.locale);
  const parentRef = React.useRef<HTMLDivElement | null>(null);
  const [showJumpLatest, setShowJumpLatest] = React.useState(false);

  const rows = React.useMemo<ListRow[]>(() => {
    const out: ListRow[] = [];
    let lastDateKey = "";
    const dateFmt = new Intl.DateTimeFormat(locale, { dateStyle: "medium" });

    for (const msg of messages) {
      const dayKey = msg.created_at.slice(0, 10);
      if (dayKey !== lastDateKey) {
        lastDateKey = dayKey;
        const parsed = new Date(msg.created_at);
        out.push({
          kind: "date",
          key: `date_${dayKey}`,
          label: Number.isNaN(parsed.getTime()) ? dayKey : dateFmt.format(parsed),
        });
      }
      out.push({ kind: "message", key: msg.id, message: msg });
    }
    return out;
  }, [messages, locale]);

  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 112,
    initialRect: { width: 400, height: 600 },
    observeElementRect: (instance, cb) =>
      observeElementRect(instance, (rect) => {
        cb(rect.height > 0 ? rect : { width: rect.width || 400, height: 600 });
      }),
    overscan: 6,
  });

  const scrollToBottom = React.useCallback(() => {
    const el = parentRef.current;
    if (!el) return;
    if (rows.length > 0) {
      virtualizer.scrollToIndex(rows.length - 1, { align: "end" });
    }
    el.scrollTop = el.scrollHeight;
    setShowJumpLatest(false);
  }, [rows.length, virtualizer]);

  React.useEffect(() => {
    const el = parentRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (distanceFromBottom < 200 || messages.length <= 2) {
      requestAnimationFrame(scrollToBottom);
    }
  }, [messages.length, scrollToBottom]);

  const handleScroll = () => {
    const el = parentRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    setShowJumpLatest(distanceFromBottom > 180);
  };

  const latestAgentAnnouncement = React.useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (!m || m.role !== "agent") continue;
      const textPart = m.parts.find((p) => isMessagePartKind(p, "text"));
      if (textPart && isMessagePartKind(textPart, "text")) {
        return textPart.text_i18n
          ? resolveLocalizedText(textPart.text_i18n, locale) || textPart.text
          : textPart.text;
      }
      const clarifier = m.parts.find((p) => isMessagePartKind(p, "clarifier"));
      if (clarifier && isMessagePartKind(clarifier, "clarifier")) {
        return clarifier.question_i18n
          ? resolveLocalizedText(clarifier.question_i18n, locale) || clarifier.question
          : clarifier.question;
      }
      const receipts = m.parts.filter((p) => isMessagePartKind(p, "ticket_receipt"));
      if (receipts.length > 0) {
        return `${t("cards.trackingId")}: ${receipts
          .map((r) => (isMessagePartKind(r, "ticket_receipt") ? r.trackingId : ""))
          .filter(Boolean)
          .join(", ")}`;
      }
    }
    return "";
  }, [locale, messages, t]);

  const isAgentProcessing = messages.some(
    (m) => m.role === "agent" && m.status === "processing",
  );

  const timeFmt = React.useMemo(
    () => new Intl.DateTimeFormat(locale, { timeStyle: "short" }),
    [locale],
  );

  return (
    <div className="relative flex flex-1 flex-col overflow-hidden">
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {latestAgentAnnouncement}
      </div>

      <div
        ref={parentRef}
        onScroll={handleScroll}
        className="flex-1 overflow-y-auto px-2 py-3 sm:px-4"
      >
        {hasOlder ? (
          <div className="mb-3 flex justify-center">
            <Button size="sm" variant="outline" onClick={onLoadOlder} disabled={isLoadingHistory}>
              {isLoadingHistory ? appT("loading") : appT("back")}
            </Button>
          </div>
        ) : null}

        <div
          style={{
            height: `${virtualizer.getTotalSize()}px`,
            width: "100%",
            position: "relative",
          }}
        >
          {virtualizer.getVirtualItems().map((vRow) => {
            const row = rows[vRow.index];
            if (!row) return null;

            return (
              <div
                key={row.key}
                data-index={vRow.index}
                ref={virtualizer.measureElement}
                style={{
                  position: "absolute",
                  top: 0,
                  left: 0,
                  width: "100%",
                  transform: `translateY(${vRow.start}px)`,
                }}
                className="pb-3"
              >
                {row.kind === "date" ? (
                  <div className="my-1 flex justify-center">
                    <span className="rounded-full bg-surface-muted px-3 py-0.5 text-xs font-medium text-ink-secondary">
                      {row.label}
                    </span>
                  </div>
                ) : (
                  <MessageBubble
                    conversationId={conversationId}
                    message={row.message}
                    timeLabel={timeFmt.format(new Date(row.message.created_at))}
                    showEta={showEta}
                    browserTts={browserTts}
                    onRetry={() => onRetryMessage(row.message)}
                    onCancel={onCancelMessage ? () => onCancelMessage(row.message) : undefined}
                    onQuickReply={onQuickReply}
                    onShareLocation={onShareLocation}
                  />
                )}
              </div>
            );
          })}
        </div>

        {isAgentProcessing ? (
          <div className="flex items-center gap-2 px-2 py-1 text-xs text-ink-secondary">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" aria-hidden="true" />
            <span>{t("cards.agentTyping")}</span>
          </div>
        ) : null}
      </div>

      {showJumpLatest ? (
        <Button
          size="sm"
          variant="secondary"
          onClick={scrollToBottom}
          className="absolute bottom-3 end-4 z-10 rounded-full shadow-md"
        >
          <ArrowDown className="h-4 w-4" aria-hidden="true" />
          <span>{t("jumpToLatest")}</span>
        </Button>
      ) : null}
    </div>
  );
}

function UploadProgressRing({ percent }: { percent: number }): React.ReactElement {
  const radius = 7;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference - (Math.min(100, Math.max(0, percent)) / 100) * circumference;

  return (
    <svg className="h-4 w-4 -rotate-90" viewBox="0 0 20 20" aria-hidden="true">
      <circle
        cx="10"
        cy="10"
        r={radius}
        fill="none"
        stroke="currentColor"
        strokeOpacity="0.25"
        strokeWidth="2.5"
      />
      <circle
        cx="10"
        cy="10"
        r={radius}
        fill="none"
        stroke="currentColor"
        strokeWidth="2.5"
        strokeDasharray={circumference}
        strokeDashoffset={offset}
        strokeLinecap="round"
      />
    </svg>
  );
}

function MessageBubble({
  conversationId,
  message,
  timeLabel,
  showEta,
  browserTts,
  onRetry,
  onCancel,
  onQuickReply,
  onShareLocation,
}: {
  conversationId: string;
  message: LocalChatMessage;
  timeLabel: string;
  showEta: boolean;
  browserTts: boolean;
  onRetry: () => void;
  onCancel?: () => void;
  onQuickReply: (
    text: string,
    interruptMeta: { messageId: string; interruptId: string; slot: string },
  ) => void;
  onShareLocation?: (
    geo: GeoPoint,
    interruptMeta: { messageId: string; interruptId: string; slot: string },
  ) => void;
}): React.ReactElement {
  const t = useTranslations("chat");
  const appT = useTranslations("app");
  const isCitizen = message.role === "citizen";
  const statusKey = message.status ? `status.${message.status}` : null;

  return (
    <div className={cn("flex w-full", isCitizen ? "justify-end" : "justify-start")}>
      <article
        className={cn(
          "max-w-[90%] sm:max-w-[78%] rounded-2xl px-4 py-3 shadow-xs space-y-2.5",
          isCitizen
            ? "bg-primary text-primary-foreground rounded-ee-sm"
            : "border border-border-subtle bg-surface text-ink rounded-es-sm",
        )}
      >
        <div className="space-y-2.5">
          {message.parts.map((part, idx) => (
            <MessagePartView
              key={`${message.id}_part_${idx}`}
              part={part}
              ctx={{
                conversationId,
                messageId: message.id,
                isCitizen,
                showEta,
                browserTts,
                onQuickReply,
                onShareLocation,
                onRetryMessage: onRetry,
              }}
            />
          ))}
        </div>

        <div
          className={cn(
            "flex flex-wrap items-center justify-end gap-2 text-[11px]",
            isCitizen ? "text-primary-foreground/80" : "text-ink-muted",
          )}
        >
          <span>{timeLabel}</span>
          {isCitizen && statusKey ? (
            <span className="inline-flex items-center gap-1">
              {message.status === "uploading" ? (
                <UploadProgressRing percent={message.uploadPercent ?? 0} />
              ) : null}
              <span>
                · {t(statusKey)}
                {message.status === "uploading" && message.uploadPercent !== undefined
                  ? ` (${message.uploadPercent}%)`
                  : ""}
              </span>
            </span>
          ) : null}
          {message.status === "uploading" && onCancel ? (
            <button
              type="button"
              onClick={onCancel}
              className="rounded-md bg-black/20 px-2 py-0.5 text-xs font-semibold hover:bg-black/30 cursor-pointer"
            >
              {appT("cancel")}
            </button>
          ) : null}
          {message.status === "failed" ? (
            <button
              type="button"
              onClick={onRetry}
              className="inline-flex items-center gap-1 rounded-md bg-danger px-2 py-0.5 text-xs font-semibold text-white cursor-pointer"
            >
              <RotateCcw className="h-3 w-3" aria-hidden="true" />
              <span>{appT("retry")}</span>
            </button>
          ) : null}
        </div>
      </article>
    </div>
  );
}
