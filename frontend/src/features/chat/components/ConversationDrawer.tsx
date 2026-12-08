"use client";

import * as React from "react";
import { MessageSquarePlus, MessagesSquare, X } from "lucide-react";
import { useTranslations } from "next-intl";
import type { ConversationSummary } from "@/core/api/schemas";
import { usePortalPreferences } from "@/shared/hooks/usePortalPreferences";
import { resolveLocalizedText } from "@/shared/i18n/registry";
import { Button } from "@/shared/ui/Button";
import { cn } from "@/shared/utils/cn";

export function ConversationDrawer({
  conversations,
  activeId,
  mobileOpen,
  onCloseMobile,
  onSelect,
  onNewComplaint,
  creating,
}: {
  conversations: ConversationSummary[];
  activeId?: string;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  onSelect: (id: string) => void;
  onNewComplaint: () => void;
  creating?: boolean;
}): React.ReactElement {
  const t = useTranslations();
  const locale = usePortalPreferences((s) => s.locale);

  React.useEffect(() => {
    if (!mobileOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCloseMobile();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mobileOpen, onCloseMobile]);

  const listContent = (
    <div className="flex h-full flex-col gap-4 p-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-base font-bold text-ink">{t("chat.conversations")}</h2>
        <button
          type="button"
          onClick={onCloseMobile}
          aria-label={t("app.close")}
          className="inline-flex min-h-10 min-w-10 items-center justify-center rounded-lg text-ink-secondary hover:bg-surface-muted lg:hidden"
        >
          <X className="h-5 w-5" aria-hidden="true" />
        </button>
      </div>

      <Button
        variant="primary"
        className="w-full justify-start"
        onClick={() => {
          onNewComplaint();
          onCloseMobile();
        }}
        disabled={creating}
      >
        <MessageSquarePlus className="h-5 w-5 shrink-0" aria-hidden="true" />
        <span>{t("nav.newComplaint")}</span>
      </Button>

      <div className="flex-1 space-y-1.5 overflow-y-auto">
        {conversations.map((conv) => {
          const isSelected = conv.id === activeId;
          const formattedDate = new Intl.DateTimeFormat(locale, {
            month: "short",
            day: "numeric",
          }).format(new Date(conv.updated_at));
          return (
            <button
              key={conv.id}
              type="button"
              onClick={() => {
                onSelect(conv.id);
                onCloseMobile();
              }}
              className={cn(
                "flex min-h-12 w-full flex-col items-start gap-0.5 rounded-xl border px-3 py-2 text-start transition-colors cursor-pointer",
                isSelected
                  ? "border-primary bg-primary/10 text-ink"
                  : "border-transparent bg-transparent text-ink-secondary hover:bg-surface-muted hover:text-ink",
              )}
            >
              <div className="flex w-full items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 truncate text-sm font-semibold text-ink">
                  <MessagesSquare className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
                  <span className="truncate">
                    {conv.title_i18n
                      ? resolveLocalizedText(conv.title_i18n, locale) || conv.title
                      : conv.title}
                  </span>
                </span>
                <span className="shrink-0 text-[11px] text-ink-muted">{formattedDate}</span>
              </div>
              {conv.pending_interrupt_id?.startsWith("followup_") ? (
                <span className="inline-flex items-center rounded-full bg-warning-soft px-2 py-0.5 text-[10px] font-semibold text-warning">
                  {t("nav.actionNeeded")}
                </span>
              ) : null}
              {conv.last_message_preview ? (
                <span className="line-clamp-1 text-xs text-ink-muted">
                  {conv.last_message_preview}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
    </div>
  );

  return (
    <>
      <aside
        aria-label={t("chat.conversations")}
        className="hidden w-60 shrink-0 rounded-2xl border border-border-subtle bg-surface shadow-sm lg:block"
      >
        {listContent}
      </aside>

      {mobileOpen ? (
        <div className="fixed inset-0 z-40 flex lg:hidden" role="dialog" aria-modal="true">
          <button
            type="button"
            aria-label={t("app.close")}
            className="fixed inset-0 bg-black/40"
            onClick={onCloseMobile}
          />
          <div className="relative z-50 h-full w-80 max-w-[85vw] bg-surface shadow-xl">
            {listContent}
          </div>
        </div>
      ) : null}
    </>
  );
}
