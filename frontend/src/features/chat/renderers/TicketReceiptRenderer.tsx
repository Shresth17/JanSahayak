"use client";

import * as React from "react";
import Link from "next/link";
import { Check, Copy, ExternalLink, Share2, Ticket, Users } from "lucide-react";
import { useTranslations } from "next-intl";
import type { MessagePart } from "@/core/api/schemas";
import { formatEta } from "@/core/format/eta";
import { usePortalPreferences } from "@/shared/hooks/usePortalPreferences";
import { ListenButton } from "../audio/ListenButton";
import { inferBilingualMap, resolveBilingualText } from "./bilingualFallback";
import { Badge } from "@/shared/ui/Badge";
import { Button } from "@/shared/ui/Button";
import { formatPortalStatusLabel, getPortalStatusBadgeVariant } from "@/shared/ui/statusLabel";
import type { MessageRendererProps } from "./registry";

type TicketReceiptPart = Extract<MessagePart, { kind: "ticket_receipt" }>;

export function TicketReceiptRenderer({
  part,
  ctx,
}: MessageRendererProps<TicketReceiptPart>): React.ReactElement {
  const t = useTranslations();
  const locale = usePortalPreferences((s) => s.locale);
  const [copied, setCopied] = React.useState(false);

  const primaryDeptMap =
    part.primaryDepartment.label_i18n ?? inferBilingualMap(part.primaryDepartment.label);
  const primaryDeptLabel = resolveBilingualText(
    part.primaryDepartment.label,
    primaryDeptMap,
    locale,
  );

  const etaLabel =
    part.eta && ctx.showEta !== false
      ? formatEta(part.eta, (key, vals) => t(key, vals))
      : null;

  const primaryHi = primaryDeptMap?.hi ?? part.primaryDepartment.label;
  const primaryEn = primaryDeptMap?.en ?? part.primaryDepartment.label;
  const spokenSummaryByLocale = {
    hi: `ट्रैकिंग आईडी ${part.trackingId}। मुख्य विभाग ${primaryHi}।`,
    en: `Tracking ID ${part.trackingId}. Primary department ${primaryEn}.`,
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(part.trackingId);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard blocked in restricted browser contexts
    }
  };

  const handleShare = async () => {
    const shareText = `${t("chat.cards.trackingId")}: ${part.trackingId} (${primaryDeptLabel})`;
    if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
      try {
        await navigator.share({ title: part.trackingId, text: shareText });
        return;
      } catch {
        // Fallback to copy
      }
    }
    await handleCopy();
  };

  return (
    <div className="space-y-3 rounded-xl border border-border-subtle bg-canvas p-3.5 text-ink">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Ticket className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
          <div>
            <p className="text-[11px] font-medium text-ink-muted">{t("chat.cards.trackingId")}</p>
            <Link
              href={`/complaints/${encodeURIComponent(part.trackingId)}`}
              className="inline-flex items-center gap-1 text-base font-bold text-primary underline underline-offset-2"
            >
              <span>{part.trackingId}</span>
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          </div>
        </div>

        <Badge variant={getPortalStatusBadgeVariant(part.status)}>
          {formatPortalStatusLabel(part.status, t)}
        </Badge>
      </div>

      {part.masterIncidentId ? (
        <div className="text-xs text-ink-secondary">
          <span className="font-semibold">{t("chat.cards.masterIncident")}:</span>{" "}
          <span className="font-mono">{part.masterIncidentId}</span>
        </div>
      ) : null}

      <div className="space-y-1.5">
        <p className="text-xs font-medium text-ink-muted">{t("chat.cards.primaryTeam")}</p>
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant="primary">{primaryDeptLabel}</Badge>
        </div>

        {part.secondaryDepartments.length > 0 ? (
          <div className="pt-1">
            <p className="text-xs font-medium text-ink-muted">{t("chat.cards.jointWith")}</p>
            <div className="mt-1 flex flex-wrap gap-1.5">
              {part.secondaryDepartments.map((dept) => (
                <Badge key={dept.id} variant="default">
                  {resolveBilingualText(
                    dept.label,
                    dept.label_i18n ?? inferBilingualMap(dept.label),
                    locale,
                  )}
                </Badge>
              ))}
            </div>
          </div>
        ) : null}
      </div>

      {etaLabel ? (
        <div className="text-xs text-ink-secondary">
          <span className="font-semibold">{t("chat.cards.etaLabel")}:</span> {etaLabel}
        </div>
      ) : null}

      {(part.folded || (part.corroboratingCitizens && part.corroboratingCitizens > 0)) &&
      part.corroboratingCitizens !== undefined ? (
        <div className="flex items-center gap-1.5 rounded-lg bg-surface-muted px-2.5 py-1.5 text-xs font-medium text-ink-secondary">
          <Users className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
          <span>{t("chat.cards.corroborating", { count: part.corroboratingCitizens })}</span>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-2 pt-1">
        <ListenButton
          clipId={`${ctx.messageId}_receipt_${part.trackingId}`}
          audioUrl={part.audioUrl}
          textFallback={spokenSummaryByLocale.hi}
          textByLocale={spokenSummaryByLocale}
          allowBrowserTts={ctx.browserTts}
        />
        <Button type="button" size="md" variant="outline" onClick={() => void handleCopy()}>
          {copied ? (
            <Check className="h-4 w-4 text-success" aria-hidden="true" />
          ) : (
            <Copy className="h-4 w-4" aria-hidden="true" />
          )}
          <span>{copied ? t("app.copied") : t("app.copy")}</span>
        </Button>
        <Button type="button" size="md" variant="outline" onClick={() => void handleShare()}>
          <Share2 className="h-4 w-4" aria-hidden="true" />
          <span>{t("app.share")}</span>
        </Button>
      </div>
    </div>
  );
}
