"use client";

import { create } from "zustand";

interface AudioPlaybackState {
  activeId: string | null;
  isPlaying: boolean;
  progress: number;
  currentTimeS: number;
  durationS: number;
  togglePlay: (params: {
    id: string;
    audioUrl?: string;
    textFallback?: string;
    locale?: string;
    backupAudioUrl?: string;
  }) => void;
  stopAll: () => void;
}

let sharedAudioEl: HTMLAudioElement | null = null;
let ttsTimer: ReturnType<typeof setInterval> | null = null;
let speakStartTimer: ReturnType<typeof setTimeout> | null = null;
let activeUtterance: SpeechSynthesisUtterance | null = null;

function containsDevanagari(text: string): boolean {
  return /[\u0900-\u097F]/.test(text);
}

function getDevanagariLetterRatio(text: string): number {
  const letters = text.match(/[\u0900-\u097FA-Za-z]/g);
  if (!letters || letters.length === 0) return 0;
  const devanagariCount = letters.filter((ch) => /[\u0900-\u097F]/.test(ch)).length;
  return devanagariCount / letters.length;
}

function normalizeTextForSpeech(text: string): string {
  return text
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/([A-Za-z0-9])_([A-Za-z0-9])/g, "$1 $2")
    .replace(/_/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function pickVoiceForLocale(
  voices: SpeechSynthesisVoice[],
  targetLocale: string,
): SpeechSynthesisVoice | undefined {
  const lower = targetLocale.toLowerCase();
  const preferredExact = lower === "hi" ? "hi-in" : "en-in";
  return (
    voices.find((v) => v.lang.toLowerCase() === preferredExact) ??
    voices.find((v) => v.lang.toLowerCase().startsWith(`${lower}-`)) ??
    voices.find((v) => v.lang.toLowerCase().startsWith(lower))
  );
}

function cleanupNativePlayers(): boolean {
  let cancelledSpeech = false;
  if (speakStartTimer) {
    clearTimeout(speakStartTimer);
    speakStartTimer = null;
  }
  if (sharedAudioEl) {
    sharedAudioEl.pause();
    sharedAudioEl.onended = null;
    sharedAudioEl.ontimeupdate = null;
    sharedAudioEl.onerror = null;
    sharedAudioEl = null;
  }
  if (ttsTimer) {
    clearInterval(ttsTimer);
    ttsTimer = null;
  }
  if (activeUtterance) {
    activeUtterance.onend = null;
    activeUtterance.onerror = null;
    activeUtterance = null;
  }
  if (typeof window !== "undefined" && "speechSynthesis" in window) {
    if (window.speechSynthesis.speaking || window.speechSynthesis.pending) {
      window.speechSynthesis.cancel();
      cancelledSpeech = true;
    }
  }
  return cancelledSpeech;
}

export const useAudioPlaybackStore = create<AudioPlaybackState>((set, get) => {
  const startAudioElement = (id: string, url: string) => {
    const audio = new Audio(url);
    sharedAudioEl = audio;
    set({ activeId: id, isPlaying: true, progress: 0, currentTimeS: 0, durationS: 0 });

    audio.ontimeupdate = () => {
      if (get().activeId !== id) return;
      const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
      const cur = audio.currentTime || 0;
      set({
        currentTimeS: cur,
        durationS: dur,
        progress: dur > 0 ? Math.min(100, Math.round((cur / dur) * 100)) : 0,
      });
    };

    audio.onended = () => {
      if (get().activeId === id) {
        set({ activeId: null, isPlaying: false, progress: 0, currentTimeS: 0 });
      }
    };

    audio.onerror = () => {
      if (get().activeId === id) {
        set({ activeId: null, isPlaying: false, progress: 0 });
      }
    };

    void audio.play().catch(() => {
      set({ isPlaying: false });
    });
  };

  return {
    activeId: null,
    isPlaying: false,
    progress: 0,
    currentTimeS: 0,
    durationS: 0,

    stopAll: () => {
      cleanupNativePlayers();
      set({ activeId: null, isPlaying: false, progress: 0, currentTimeS: 0, durationS: 0 });
    },

    togglePlay: ({ id, audioUrl, textFallback, locale, backupAudioUrl }) => {
      const state = get();

      // Pause/resume if toggling the currently active audio clip
      if (state.activeId === id && sharedAudioEl) {
        if (state.isPlaying) {
          sharedAudioEl.pause();
          set({ isPlaying: false });
        } else {
          void sharedAudioEl.play().catch(() => {});
          set({ isPlaying: true });
        }
        return;
      }

      // Stop if toggling active browser TTS
      if (state.activeId === id && state.isPlaying) {
        get().stopAll();
        return;
      }

      const wasSpeakingCancelled = cleanupNativePlayers();

      if (audioUrl) {
        startAudioElement(id, audioUrl);
        return;
      }

      if (
        textFallback &&
        typeof window !== "undefined" &&
        "speechSynthesis" in window &&
        typeof SpeechSynthesisUtterance !== "undefined"
      ) {
        const speechText = normalizeTextForSpeech(textFallback);
        const utterance = new SpeechSynthesisUtterance(speechText || textFallback);
        const voices = window.speechSynthesis.getVoices();
        const devRatio = getDevanagariLetterRatio(speechText);
        const hasLatin = /[A-Za-z]/.test(speechText);
        const effectiveLang =
          containsDevanagari(speechText) && devRatio >= 0.2
            ? "hi"
            : hasLatin
              ? "en"
              : (locale ?? "hi");
        const match = pickVoiceForLocale(voices, effectiveLang);
        if (match) {
          utterance.voice = match;
          utterance.lang = match.lang;
        } else {
          utterance.lang = effectiveLang === "en" ? "en-IN" : "hi-IN";
        }

        activeUtterance = utterance;
        set({ activeId: id, isPlaying: true, progress: 15, currentTimeS: 0, durationS: 0 });

        utterance.onend = () => {
          if (ttsTimer) {
            clearInterval(ttsTimer);
            ttsTimer = null;
          }
          activeUtterance = null;
          if (get().activeId === id) {
            set({ activeId: null, isPlaying: false, progress: 0 });
          }
        };

        utterance.onerror = () => {
          if (ttsTimer) {
            clearInterval(ttsTimer);
            ttsTimer = null;
          }
          activeUtterance = null;
          if (backupAudioUrl && get().activeId === id) {
            startAudioElement(id, backupAudioUrl);
            return;
          }
          if (get().activeId === id) {
            set({ activeId: null, isPlaying: false, progress: 0 });
          }
        };

        ttsTimer = setInterval(() => {
          if (get().activeId === id && get().isPlaying) {
            set((s) => ({ progress: Math.min(92, s.progress + 12) }));
          }
        }, 450);

        const triggerSpeak = () => {
          if (window.speechSynthesis.paused) {
            window.speechSynthesis.resume();
          }
          window.speechSynthesis.speak(utterance);
        };

        // Delay briefly after cancel() so Chromium doesn't drop the new utterance
        if (wasSpeakingCancelled) {
          speakStartTimer = setTimeout(triggerSpeak, 60);
        } else {
          triggerSpeak();
        }
      }
    },
  };
});
