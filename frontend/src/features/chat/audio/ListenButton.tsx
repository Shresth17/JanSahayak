"use client";

import * as React from "react";
import { Pause, Volume2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { usePortalPreferences } from "@/shared/hooks/usePortalPreferences";
import { resolveLocalizedText } from "@/shared/i18n/registry";
import { Button } from "@/shared/ui/Button";
import { PORTAL_GUIDE_ID, useAudioPlaybackStore } from "./audioPlaybackStore";

function hasSpeechVoiceForLocale(locale: string): boolean {
  if (typeof window === "undefined" || !window.speechSynthesis || typeof SpeechSynthesisUtterance === "undefined") {
    return false;
  }
  const target = locale.toLowerCase();
  const voices = window.speechSynthesis.getVoices();
  return voices.length === 0 || voices.some((v) => v.lang.toLowerCase().startsWith(target));
}

function subscribeVoices(cb: () => void): () => void {
  if (typeof window === "undefined" || !window.speechSynthesis) {
    return () => {};
  }
  const synth = window.speechSynthesis;
  synth.addEventListener?.("voiceschanged", cb);
  return () => {
    synth.removeEventListener?.("voiceschanged", cb);
  };
}

function isSyntheticMockAudioUrl(audioUrl?: string): boolean {
  return Boolean(audioUrl && audioUrl.startsWith("data:audio/wav;base64,"));
}

export function ListenButton({
  clipId,
  audioUrl,
  textFallback,
  textByLocale,
  allowBrowserTts = true,
  header = false,
}: {
  clipId: string;
  audioUrl?: string;
  textFallback?: string;
  textByLocale?: Record<string, string>;
  allowBrowserTts?: boolean;
  header?: boolean;
}): React.ReactElement | null {
  const t = useTranslations("chat.cards");
  // Listening language comes strictly from Profile preference (defaults to Hindi "hi"),
  // completely independent of the top-bar UI text language dropdown.
  const voiceLocale = usePortalPreferences((s) => s.voiceLocale);

  const activeId = useAudioPlaybackStore((s) => s.activeId);
  const isPlaying = useAudioPlaybackStore((s) => s.isPlaying);
  const progress = useAudioPlaybackStore((s) => s.progress);
  const togglePlay = useAudioPlaybackStore((s) => s.togglePlay);

  const hasBrowserVoice = React.useSyncExternalStore(
    subscribeVoices,
    () => hasSpeechVoiceForLocale(voiceLocale),
    () => false,
  );

  const canUseRecordedAudio = Boolean(audioUrl);
  const canUseTtsFallback =
    !audioUrl && Boolean(allowBrowserTts) && Boolean(textFallback) && hasBrowserVoice;

  const playable = canUseRecordedAudio || canUseTtsFallback;
  if (!header && !playable) {
    return null;
  }

  const spokenText =
    (textByLocale ? resolveLocalizedText(textByLocale, voiceLocale) : "") || textFallback;
  const canSpeakViaBrowser =
    typeof window !== "undefined" &&
    "speechSynthesis" in window &&
    typeof SpeechSynthesisUtterance !== "undefined";
  const preferSpeechOverMockTone =
    isSyntheticMockAudioUrl(audioUrl) &&
    Boolean(allowBrowserTts) &&
    Boolean(spokenText) &&
    canSpeakViaBrowser;

  const isThisPlaying = activeId === clipId && isPlaying;
  const isThisActive = activeId === clipId;

  const toggle = () =>
    togglePlay({
      id: clipId,
      audioUrl: preferSpeechOverMockTone ? undefined : audioUrl,
      textFallback: preferSpeechOverMockTone || canUseTtsFallback ? spokenText : undefined,
      locale: voiceLocale,
      backupAudioUrl: preferSpeechOverMockTone ? audioUrl : undefined,
    });

  if (header) {
    const chatPlaying = Boolean(activeId && activeId !== PORTAL_GUIDE_ID && isPlaying);
    const label = chatPlaying ? t("stopReply") : t("listenLatestReply");
    return (
      <Button
        size="sm"
        onClick={chatPlaying ? useAudioPlaybackStore.getState().stopAll : toggle}
        disabled={!playable && !chatPlaying}
        aria-pressed={chatPlaying}
        title={label}
        aria-label={label}
      >
        {chatPlaying ? <Pause aria-hidden="true" /> : <Volume2 aria-hidden="true" />}
        <span>{chatPlaying ? t("stopReply") : t("listenChat")}</span>
      </Button>
    );
  }
  return (
    <button
      type="button"
      onClick={toggle}
      aria-pressed={isThisPlaying}
      className="relative inline-flex min-h-12 items-center gap-2 overflow-hidden rounded-xl border border-border-strong bg-surface px-4 py-2 text-sm font-semibold text-ink hover:bg-surface-muted transition-colors cursor-pointer"
    >
      {isThisActive && progress > 0 ? (
        <span
          aria-hidden="true"
          className="absolute inset-y-0 start-0 bg-primary/15 transition-all"
          style={{ width: `${progress}%` }}
        />
      ) : null}
      {isThisPlaying ? (
        <Pause className="relative z-10 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
      ) : (
        <Volume2 className="relative z-10 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
      )}
      <span className="relative z-10">
        {isThisPlaying
          ? t("pauseAudio")
          : canUseRecordedAudio
            ? t("listen")
            : t("speakFallback")}
      </span>
    </button>
  );
}
