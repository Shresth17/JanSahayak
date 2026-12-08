"use client";

import * as React from "react";
import { Volume2, VolumeX } from "lucide-react";
import { useTranslations } from "next-intl";
import { PORTAL_GUIDE_ID, useAudioPlaybackStore } from "./audioPlaybackStore";

const PORTAL_GUIDE =
  "नमस्ते। जनसहायक में आपका स्वागत है। यहाँ आप अपनी समस्या बता सकते हैं। " +
  "नीचे बने खाने में समस्या लिखें। या माइक का बटन दबाएं, बोलें, और रिकॉर्डिंग रोकने के लिए माइक फिर दबाएं। " +
  "फोटो या दस्तावेज़ जोड़ने के लिए प्लस बटन दबाएं। स्थान बताने के लिए स्थान वाला बटन दबाएं। " +
  "इसके बाद भेजने वाला तीर दबाएं। यदि कोई सवाल पूछा जाए तो इसी जगह जवाब लिखें या बोलें। " +
  "खाली बातचीत में दिए उदाहरण चुनकर अपनी बात बदल भी सकते हैं। " +
  "पुरानी शिकायतों और उनकी स्थिति देखने के लिए मेरी शिकायतें दबाएं। नई शिकायत के लिए नई शिकायत दबाएं। " +
  "अपना आधार नंबर या गैर ज़रूरी निजी जानकारी संदेश में न लिखें। इस आवाज़ को बंद करने या फिर सुनने के लिए ऊपर पोर्टल की जानकारी वाला बटन दबाएं।";

const guideClip = { id: PORTAL_GUIDE_ID, textFallback: PORTAL_GUIDE, locale: "hi", rate: 0.9 };
const subscribe = () => () => {};
const canSpeak = () => Boolean(window.speechSynthesis && typeof SpeechSynthesisUtterance !== "undefined");

export function PortalGuideButton({ onChatPage }: { onChatPage: boolean }) {
  const t = useTranslations("nav");
  const available = React.useSyncExternalStore(subscribe, canSpeak, () => false);
  const active = useAudioPlaybackStore((s) => s.activeId === PORTAL_GUIDE_ID && s.isPlaying);
  const visited = React.useRef(false);

  React.useEffect(() => {
    if (!onChatPage || !available) return;
    const timer = setTimeout(() => {
      if (visited.current) return;
      visited.current = true;
      const playback = useAudioPlaybackStore.getState();
      if (!playback.activeId) playback.togglePlay(guideClip);
    }, 0);
    return () => {
      clearTimeout(timer);
      const playback = useAudioPlaybackStore.getState();
      if (playback.activeId === PORTAL_GUIDE_ID) playback.stopAll();
    };
  }, [onChatPage, available]);

  if (!onChatPage) return null;
  return (
    <button
      type="button"
      disabled={!available}
      aria-pressed={active}
      onClick={() => {
        visited.current = true;
        useAudioPlaybackStore.getState().togglePlay(guideClip);
      }}
      className="inline-flex min-h-8 items-center gap-1.5 rounded-lg px-1.5 text-start text-xs font-semibold text-primary hover:bg-primary/10 disabled:opacity-50"
    >
      {active ? <VolumeX className="size-4 shrink-0" aria-hidden="true" /> : <Volume2 className="size-4 shrink-0" aria-hidden="true" />}
      {active ? t("stopPortalGuide") : t("listenPortalGuide")}
    </button>
  );
}
