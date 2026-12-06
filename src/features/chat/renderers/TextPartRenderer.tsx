"use client";

import * as React from "react";
import type { MessagePart } from "@/core/api/schemas";
import { usePortalPreferences } from "@/shared/hooks/usePortalPreferences";
import { ListenButton } from "../audio/ListenButton";
import { inferBilingualMap, resolveBilingualText } from "./bilingualFallback";
import type { MessageRendererProps } from "./registry";

type TextPart = Extract<MessagePart, { kind: "text" }>;

function renderInlineFormatting(line: string): React.ReactNode[] {
  const tokens = line.split(/(\*\*[^*]+\*\*|`[^`]+`|https:\/\/[^\s)]+)/g);
  return tokens.map((token, idx) => {
    if (token.startsWith("**") && token.endsWith("**") && token.length > 4) {
      return (
        <strong key={idx} className="font-semibold">
          {token.slice(2, -2)}
        </strong>
      );
    }
    if (token.startsWith("`") && token.endsWith("`") && token.length > 2) {
      return (
        <code key={idx} className="rounded bg-black/10 px-1 py-0.5 text-xs font-mono">
          {token.slice(1, -1)}
        </code>
      );
    }
    if (token.startsWith("https://")) {
      return (
        <a
          key={idx}
          href={token}
          target="_blank"
          rel="noopener noreferrer"
          className="underline underline-offset-2"
        >
          {token}
        </a>
      );
    }
    return <React.Fragment key={idx}>{token}</React.Fragment>;
  });
}

/**
 * Renders citizen or agent text using pure React nodes (never dangerouslySetInnerHTML).
 * Displays text in the UI text locale, while ListenButton uses the separate Profile voiceLocale.
 */
export function TextPartRenderer({ part, ctx }: MessageRendererProps<TextPart>): React.ReactElement {
  const locale = usePortalPreferences((s) => s.locale);
  const voiceLocale = usePortalPreferences((s) => s.voiceLocale);
  const effectiveMap = part.text_i18n ?? (!ctx.isCitizen ? inferBilingualMap(part.text) : undefined);

  const displayText = !ctx.isCitizen
    ? resolveBilingualText(part.text, effectiveMap, locale)
    : part.text;
  const spokenFallback = !ctx.isCitizen
    ? resolveBilingualText(part.text, effectiveMap, voiceLocale)
    : part.text;

  const lines = displayText.split("\n");

  return (
    <div className="space-y-2">
      <div className="space-y-1.5 text-sm leading-relaxed break-words">
        {lines.map((line, i) => (
          <p key={i} className="min-h-4">
            {line ? renderInlineFormatting(line) : "\u00A0"}
          </p>
        ))}
      </div>
      {!ctx.isCitizen || part.audioUrl ? (
        <ListenButton
          clipId={`${ctx.messageId}_text`}
          audioUrl={part.audioUrl}
          textFallback={spokenFallback}
          textByLocale={effectiveMap}
          allowBrowserTts={!ctx.isCitizen && ctx.browserTts}
        />
      ) : null}
    </div>
  );
}
