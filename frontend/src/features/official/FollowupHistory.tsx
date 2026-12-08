import { FileText } from "lucide-react";
import { useTranslations } from "next-intl";
import { complaintTextParts } from "@/core/official/complaintText";
import { Badge } from "@/shared/ui/Badge";
import type { OfficialCase } from "./OfficialPortalView";

export function CaseText({ text, captions = [] }: { text: string; captions?: string[] }) {
  const t = useTranslations();
  return complaintTextParts(text).map(({ kind, value }, index) => {
    if (kind !== "text" && captions.includes(value)) return null;
    return (
      <p key={index} className="whitespace-pre-line break-words text-sm leading-relaxed text-ink">
        {kind !== "text" && <strong className="me-2">{t(kind === "audio" ? "official.report.transcript" : "official.report.media")}</strong>}
        {value}
      </p>
    );
  });
}

export function FollowupHistory({ followups, legacyReplies, locale }: {
  followups: OfficialCase["followups"];
  legacyReplies: string[];
  locale: string;
}) {
  const t = useTranslations();
  const dates = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });
  return (
    <section className="space-y-3">
      <h3 className="font-bold text-ink">{t("official.followupHistoryTitle")}</h3>
      {followups.length + legacyReplies.length === 0 && <p className="text-sm text-ink-secondary">{t("official.caseFile.noFollowups")}</p>}
      {followups.map((f) => {
        const captions = f.citizen_attachments.flatMap((a) => a.caption?.trim() ? [a.caption.trim()] : []);
        const submittedAt = f.fulfilled_at ?? f.created_at;
        return (
          <article key={f.request_id} className="space-y-3 rounded-xl border border-border-subtle p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Badge variant={f.status === "FULFILLED" ? "success" : "warning"}>
                {t(f.status === "FULFILLED" ? "official.followupFulfilled" : "official.followupPending")}
              </Badge>
              <time className="text-xs text-ink-secondary" dateTime={submittedAt}>{dates.format(new Date(submittedAt))}</time>
            </div>
            <div><p className="text-xs font-semibold text-ink-secondary">{t("official.caseFile.request")}</p>
              <p className="mt-1 text-sm">{locale === "hi" ? f.prompt_hi || f.prompt : f.prompt}</p>
            </div>
            {f.citizen_reply_text && complaintTextParts(f.citizen_reply_text).some((p) => p.kind === "text" || !captions.includes(p.value)) && (
              <div className="rounded-lg bg-canvas p-3">
                <p className="mb-1 text-xs font-semibold text-ink-secondary">{t("official.caseFile.citizenReply")}</p>
                <CaseText text={f.citizen_reply_text} captions={captions} />
              </div>
            )}
            {f.citizen_attachments.length > 0 && (
              <div className="space-y-1">
                <p className="text-xs font-semibold text-ink-secondary">{t("official.report.attachments")}</p>
                {f.citizen_attachments.map((a, i) => (
                  <p key={i} className="flex items-center gap-2 text-sm"><FileText className="size-4 shrink-0 text-primary" aria-hidden="true" />
                    <span className="break-all">{a.filename || a.media_type || t("official.report.document")}</span></p>
                ))}
                {[...new Set(captions)].map((caption) => (
                  <details key={caption} className="pt-1 text-sm">
                    <summary className="cursor-pointer font-medium text-primary">{t("official.caseFile.evidenceDetails")}</summary>
                    <p className="mt-2 whitespace-pre-wrap break-words">{caption}</p>
                  </details>
                ))}
              </div>
            )}
            <p className="break-words text-xs text-ink-muted">{f.operator_id} · {f.request_id}</p>
          </article>
        );
      })}
      {legacyReplies.map((text, i) => (
        <article key={i} className="space-y-1 rounded-xl border border-border-subtle p-4">
          <h4 className="text-xs font-semibold text-ink-secondary">{t("official.caseFile.citizenReply")}</h4>
          <CaseText text={text} />
        </article>
      ))}
    </section>
  );
}
