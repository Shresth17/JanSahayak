"use client";

import * as React from "react";
import { Volume2, VolumeX } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/shared/ui/Button";

type GuideState = "ready" | "starting" | "playing" | "blocked" | "unavailable";

export function ScriptedVoiceGuide({ script, compact = false }: { script: string; compact?: boolean }): React.ReactElement {
  const t = useTranslations("onboarding");
  const [state, setState] = React.useState<GuideState>("ready");
  const utteranceRef = React.useRef<SpeechSynthesisUtterance | null>(null);
  const timerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTimer = React.useCallback(() => {
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    timerRef.current = null;
  }, []);

  const stop = React.useCallback(() => {
    clearTimer();
    if (utteranceRef.current) {
      utteranceRef.current = null;
      window.speechSynthesis.cancel();
    }
  }, [clearTimer]);

  const play = React.useCallback(() => {
    if (!("speechSynthesis" in window) || typeof SpeechSynthesisUtterance === "undefined") {
      setState("unavailable");
      return;
    }
    stop();
    if (window.speechSynthesis.speaking || window.speechSynthesis.pending) {
      setState("blocked");
      return;
    }
    const utterance = new SpeechSynthesisUtterance(script);
    utterance.lang = "hi-IN";
    utterance.rate = 0.9;
    const voice = window.speechSynthesis.getVoices().find((item) => /^hi(?:-|$)/i.test(item.lang));
    if (voice) utterance.voice = voice;
    utteranceRef.current = utterance;
    utterance.onstart = () => {
      if (utteranceRef.current !== utterance) return;
      clearTimer();
      setState("playing");
    };
    utterance.onend = () => {
      if (utteranceRef.current !== utterance) return;
      clearTimer();
      utteranceRef.current = null;
      setState("ready");
    };
    utterance.onerror = () => {
      if (utteranceRef.current !== utterance) return;
      clearTimer();
      utteranceRef.current = null;
      setState("blocked");
    };
    setState("starting");
    try {
      timerRef.current = setTimeout(() => {
        if (utteranceRef.current !== utterance) return;
        stop();
        setState("blocked");
      }, 4000);
      window.speechSynthesis.speak(utterance);
    } catch {
      clearTimer();
      utteranceRef.current = null;
      setState("blocked");
    }
  }, [clearTimer, script, stop]);

  React.useEffect(() => {
    const start = setTimeout(play, 0);
    return () => {
      clearTimeout(start);
      stop();
    };
  }, [play, stop]);

  const isActive = state === "starting" || state === "playing";
  const status =
    state === "unavailable"
      ? t("voiceUnavailable")
      : state === "blocked"
        ? t("voiceTapToPlay")
        : isActive
          ? t("voicePlaying")
          : t("voiceReady");

  return (
    <div className={compact ? "flex items-center gap-2" : "flex items-center gap-3 rounded-xl border border-primary/20 bg-primary/5 p-3"}>
      <Button
        type="button"
        variant="primary"
        size={compact ? "sm" : "icon"}
        disabled={state === "unavailable"}
        aria-label={isActive ? t("voiceStop") : t("voicePlay")}
        onClick={() => {
          if (isActive) {
            stop();
            setState("ready");
          } else {
            play();
          }
        }}
      >
        {isActive ? <VolumeX aria-hidden="true" /> : <Volume2 aria-hidden="true" />}
        {compact ? <span>{isActive ? t("voiceStopShort") : t("voicePlayShort")}</span> : null}
      </Button>
      {compact && state === "unavailable" ? (
        <span className="text-xs text-ink-secondary">{t("voiceUnavailable")}</span>
      ) : null}
      <div className={compact ? "sr-only" : "min-w-0"}>
        <p className="text-sm font-semibold text-ink">{t("voiceGuideTitle")}</p>
        <p className="text-xs leading-5 text-ink-secondary" role="status">{status}</p>
      </div>
    </div>
  );
}
