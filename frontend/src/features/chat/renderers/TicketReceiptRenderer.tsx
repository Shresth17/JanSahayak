"use client";

import * as React from "react";
import Link from "next/link";
import { Check, Copy, ExternalLink, Share2, Ticket, Users } from "lucide-react";
import { useTranslations } from "next-intl";
import type { MessagePart } from "@/core/api/schemas";
import { formatEta } from "@/core/format/eta";
import { usePortalPreferences } from "@/shared/hooks/usePortalPreferences";
import { MessageListenButton } from "../audio/MessageListenButton";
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

      {part.decision && <details className="rounded-lg border border-border-subtle p-3 text-sm">
        <summary className="cursor-pointer font-semibold">{locale === "hi" ? "यह फैसला कैसे हुआ?" : "How was this decided?"}</summary>
        <p>{part.decision.human_verified ? (locale === "hi" ? "अधिकारी ने जाँच की।" : "An officer reviewed this report.") :
          (locale === "hi" ? "एआई और विभाग के नियमों से विभाग चुना गया।" : "AI and routing rules selected the desk.")}</p>
        <p>{locale === "hi" ? "जाँचे गए माध्यम" : "Sources checked"} · {part.decision.modalities.map(m => locale === "hi" ? ({audio:"आवाज़",vision:"फ़ोटो या दस्तावेज़",text:"लिखित संदेश"}[m] ?? m) : m).join(", ")}</p>
        <p>{locale === "hi" ? "छिपाई गई निजी जानकारी" : "Personal details masked"} · {part.decision.pii_masked} · {locale === "hi" ? "पहचान सुरक्षित कोड में रखी गई" : "Identity stored as a hash"}</p>
        <p>{locale === "hi" ? "मिली विसंगतियाँ" : "Conflicts checked"} · {part.decision.conflicts_checked}</p>
        {Object.values(part.decision.severity ?? {}).filter(f => f.quote).map(f => <p key={f.quote}>“{f.quote}” · {f.points}</p>)}
      </details>}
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
        <MessageListenButton part={part} messageId={ctx.messageId} browserTts={ctx.browserTts} />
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
