"use client";

import * as React from "react";
import { BookOpen, ChevronRight, ExternalLink, PhoneCall, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { Dialog } from "radix-ui";
import en from "@/shared/i18n/en.json";
import hi from "@/shared/i18n/hi.json";
import { Button } from "@/shared/ui/Button";
import { ListenButton } from "../audio/ListenButton";
import { useAudioPlaybackStore } from "../audio/audioPlaybackStore";

const GUIDE_AUDIO_ID = "complaint-scope-guidance";

function speechFor(catalog: typeof en): string {
  const guidance = catalog.complaintGuidance;
  return [guidance.title, guidance.intro, guidance.rti, guidance.court, guidance.suggestion,
    guidance.assistance, guidance.employee, guidance.unsure].join("। ");
}

export function ComplaintScopeGuide({ browserTts }: { browserTts: boolean }): React.ReactElement {
  const t = useTranslations("complaintGuidance");
  const chatT = useTranslations("chat");
  const [open, setOpen] = React.useState(false);

  const stopOwnAudio = React.useCallback(() => {
    const playback = useAudioPlaybackStore.getState();
    if (playback.activeId === GUIDE_AUDIO_ID) playback.stopAll();
  }, []);

  React.useEffect(() => () => stopOwnAudio(), [stopOwnAudio]);

  return (
    <Dialog.Root open={open} onOpenChange={(next) => { if (!next) stopOwnAudio(); setOpen(next); }}>
      <div className="mx-auto flex w-full max-w-2xl items-center justify-between gap-3 rounded-2xl border border-info/25 bg-info-soft/50 p-4">
        <div className="flex min-w-0 items-start gap-3">
          <BookOpen className="mt-0.5 h-5 w-5 shrink-0 text-info" aria-hidden="true" />
          <div>
            <p className="text-sm font-bold text-ink">{t("cardTitle")}</p>
            <p className="mt-1 text-sm leading-5 text-ink-secondary">{t("cardBody")}</p>
          </div>
        </div>
        <Dialog.Trigger asChild>
          <Button variant="outline" size="sm" className="shrink-0">
            {t("open")}
            <ChevronRight className="h-4 w-4" aria-hidden="true" />
          </Button>
        </Dialog.Trigger>
      </div>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/50" />
        <Dialog.Content className="fixed start-1/2 top-1/2 z-50 flex max-h-[90dvh] w-[min(92vw,36rem)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-border-subtle bg-surface shadow-xl">
          <div className="flex items-start justify-between gap-3 border-b border-border-subtle p-5">
            <div>
              <Dialog.Title className="text-lg font-bold text-ink">{t("title")}</Dialog.Title>
              <Dialog.Description className="mt-1 text-sm leading-6 text-ink-secondary">{t("intro")}</Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <button type="button" aria-label={t("close")} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg hover:bg-surface-muted"><X className="h-5 w-5" aria-hidden="true" /></button>
            </Dialog.Close>
          </div>
          <div className="space-y-4 overflow-y-auto p-5">
            <ListenButton clipId={GUIDE_AUDIO_ID} textFallback={speechFor(hi)} textByLocale={{ hi: speechFor(hi), en: speechFor(en) }} allowBrowserTts={browserTts} />
            <ul className="space-y-3 text-sm leading-6 text-ink">
              {(["rti", "court", "suggestion", "assistance", "employee"] as const).map((key) => (
                <li key={key} className="flex items-start gap-3 rounded-xl bg-canvas p-3">
                  <span className="mt-2 h-2 w-2 shrink-0 rounded-full bg-info" aria-hidden="true" />
                  <span>{t(key)}</span>
                </li>
              ))}
            </ul>
            <p className="rounded-xl bg-primary/5 p-3 text-sm leading-6 text-ink">{t("unsure")}</p>
            <a href="https://jansunwai.up.nic.in/?language=en_US" target="_blank" rel="noopener noreferrer" className="inline-flex min-h-10 items-center gap-1.5 text-sm font-semibold text-primary underline underline-offset-4">
              {t("source")} <ExternalLink className="h-4 w-4" aria-hidden="true" />
            </a>
          </div>
          <div className="flex flex-wrap gap-2 border-t border-border-subtle p-4">
            <a href="tel:112" className="inline-flex min-h-12 items-center justify-center gap-2 rounded-xl border border-danger/40 bg-danger-soft px-4 text-sm font-bold text-danger"><PhoneCall className="h-4 w-4" aria-hidden="true" />{chatT("emergencyCall")}</a>
            <Dialog.Close asChild><Button className="flex-1">{t("continue")}</Button></Dialog.Close>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
