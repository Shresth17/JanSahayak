"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import type { KnownMessagePart, MessagePart } from "@/core/api/schemas";
import type { LocalChatMessage } from "@/core/chat/types";
import { inferBilingualMap } from "../renderers/bilingualFallback";
import { ListenButton } from "./ListenButton";

type SpokenPart = Extract<KnownMessagePart, { audioUrl?: string }>;

function isSpokenPart(part: MessagePart): part is SpokenPart {
  return ["text", "clarifier", "redirect", "ticket_receipt", "status_update", "review_pending"].includes(part.kind);
}

function getClip(part: SpokenPart, t: ReturnType<typeof useTranslations<"chat.cards">>) {
  switch (part.kind) {
    case "text":
      return { key: "text", text: part.text, translations: part.text_i18n };
    case "clarifier":
      return { key: `clarifier_${part.interruptId}`, text: part.question, translations: part.question_i18n };
    case "status_update":
      return {
        key: `status_${part.trackingId}`,
        text: part.note ?? t("statusChanged", { from: part.from, to: part.to }),
        translations: part.note_i18n,
      };
    case "review_pending":
      return { key: "review", text: part.note ?? t("reviewPendingDefault"), translations: part.note_i18n };
    case "ticket_receipt": {
      const dept = part.primaryDepartment;
      const names = dept.label_i18n ?? inferBilingualMap(dept.label);
      const hi = `ट्रैकिंग आईडी ${part.trackingId}। मुख्य विभाग ${names?.hi ?? dept.label}।`;
      const en = `Tracking ID ${part.trackingId}. Primary department ${names?.en ?? dept.label}.`;
      return { key: `receipt_${part.trackingId}`, text: hi, translations: { hi, en } };
    }
    case "redirect":
      return {
        key: `redirect_${part.code}`,
        text: `${part.title}. ${part.body}`,
        translations: {
          hi: `${part.title_i18n?.hi ?? part.title}. ${part.body_i18n?.hi ?? part.body}`,
          en: `${part.title_i18n?.en ?? part.title}. ${part.body_i18n?.en ?? part.body}`,
        },
      };
  }
}

export function MessageListenButton({ part, messageId, browserTts, header, isCitizen }: {
  part: SpokenPart;
  messageId: string;
  browserTts?: boolean;
  header?: boolean;
  isCitizen?: boolean;
}) {
  const t = useTranslations("chat.cards");
  const clip = getClip(part, t);
  return (
    <ListenButton
      clipId={`${messageId}_${clip.key}`}
      audioUrl={part.audioUrl}
      textFallback={clip.text}
      textByLocale={clip.translations ?? (isCitizen ? undefined : inferBilingualMap(clip.text))}
      allowBrowserTts={!isCitizen && browserTts}
      header={header}
    />
  );
}

export function LatestReplyButton({ messages, browserTts }: {
  messages: LocalChatMessage[];
  browserTts: boolean;
}) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message?.role !== "agent") continue;
    const part = message.parts.findLast(isSpokenPart);
    if (part) {
      return <MessageListenButton part={part} messageId={message.id} browserTts={browserTts} header />;
    }
  }
  return <ListenButton clipId="" header />;
}
