"use client";

import * as React from "react";
import { Info } from "lucide-react";
import { useTranslations } from "next-intl";
import type { MessageRendererProps } from "./registry";

export function UnknownPartRenderer({ part }: MessageRendererProps): React.ReactElement {
  const t = useTranslations("chat.cards");

  return (
    <div
      className="flex items-start gap-2.5 rounded-xl border border-border-subtle bg-surface-muted px-3 py-2.5 text-xs text-ink-secondary"
      data-unknown-kind={part.kind}
    >
      <Info className="mt-0.5 h-4 w-4 shrink-0 text-ink-muted" aria-hidden="true" />
      <div>
        <p className="font-semibold text-ink">{t("unknownPartTitle")}</p>
        <p>{t("unknownPartBody")}</p>
      </div>
    </div>
  );
}
