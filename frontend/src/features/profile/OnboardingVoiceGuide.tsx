"use client";

import * as React from "react";
import { Volume2, VolumeX } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/shared/ui/Button";

// This is a fixed guide to the form, independent of the grievance agent and user data.
const HINDI_GUIDE =
  "नमस्ते। यह आपकी प्रोफ़ाइल का पन्ना है। इसे भरना ज़रूरी नहीं है। " +
  "आप चाहें तो अपना नाम लिखें और अपनी पसंद की भाषा चुनें। " +
  "अपने स्थान की जानकारी चुनने से हमें बार बार आपका स्थान नहीं पूछना पड़ेगा। " +
  "अगर कोई अतिरिक्त जानकारी दिखाई दे तो उसे भी भर सकते हैं। " +
  "जानकारी भरने के बाद सहेजें और चैट पर जाएं दबाएं। " +
  "या इस पन्ने को छोड़कर सीधे चैट पर जाएं। आवाज़ बंद करने के लिए स्पीकर का बटन दबाएं।";

type GuideState = "ready" | "starting" | "playing" | "blocked" | "unavailable";

export function OnboardingVoiceGuide(): React.ReactElement {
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
    const utterance = new SpeechSynthesisUtterance(HINDI_GUIDE);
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
  }, [clearTimer, stop]);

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
    <div className="flex items-center gap-3 rounded-xl border border-primary/20 bg-primary/5 p-3">
      <Button
        type="button"
        variant="primary"
        size="icon"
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
      </Button>
      <div className="min-w-0">
        <p className="text-sm font-semibold text-ink">{t("voiceGuideTitle")}</p>
        <p className="text-xs leading-5 text-ink-secondary" role="status">{status}</p>
      </div>
    </div>
  );
}
