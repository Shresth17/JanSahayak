"use client";

import { create } from "zustand";
import { DEFAULT_LOCALE } from "@/core/config/app.config";
import { getLocaleSpec } from "@/shared/i18n/registry";

export type TextSize = "sm" | "md" | "lg" | "xl";
export type ThemeMode = "light" | "dark";
export type ContrastMode = "normal" | "high";

export const DEFAULT_VOICE_LOCALE = "hi";

interface PortalPreferencesState {
  locale: string;
  voiceLocale: string;
  theme: ThemeMode;
  contrast: ContrastMode;
  textSize: TextSize;
  reduceMotion: boolean;
  setLocale: (locale: string) => void;
  setVoiceLocale: (voiceLocale: string) => void;
  setTheme: (theme: ThemeMode) => void;
  setContrast: (contrast: ContrastMode) => void;
  setTextSize: (size: TextSize) => void;
  setReduceMotion: (reduce: boolean) => void;
  hydrateFromDom: (initialLocale: string) => void;
}

function writeLocaleCookie(locale: string): void {
  if (typeof document === "undefined") return;
  document.cookie = `js_locale=${encodeURIComponent(locale)}; Path=/; Max-Age=31536000; SameSite=Lax`;
  const spec = getLocaleSpec(locale);
  document.documentElement.lang = spec.code;
  document.documentElement.dir = spec.dir;
}

function writeVoiceLocaleCookie(voiceLocale: string): void {
  if (typeof document === "undefined") return;
  document.cookie = `js_voice_locale=${encodeURIComponent(voiceLocale)}; Path=/; Max-Age=31536000; SameSite=Lax`;
}

export const usePortalPreferences = create<PortalPreferencesState>((set) => ({
  locale: DEFAULT_LOCALE,
  voiceLocale: DEFAULT_VOICE_LOCALE,
  theme: "light",
  contrast: "normal",
  textSize: "md",
  reduceMotion: false,

  setLocale: (locale) => {
    const spec = getLocaleSpec(locale);
    writeLocaleCookie(spec.code);
    try {
      window.localStorage.setItem("js_pref_locale", spec.code);
    } catch {
      // Ignore storage quota errors
    }
    set({ locale: spec.code });
  },

  setVoiceLocale: (voiceLocale) => {
    const spec = getLocaleSpec(voiceLocale);
    writeVoiceLocaleCookie(spec.code);
    try {
      window.localStorage.setItem("js_pref_voice_locale", spec.code);
    } catch {
      // Ignore storage quota errors
    }
    set({ voiceLocale: spec.code });
  },

  setTheme: (theme) => {
    if (typeof document !== "undefined") {
      document.documentElement.dataset.theme = theme;
    }
    try {
      window.localStorage.setItem("js_pref_theme", theme);
    } catch {
      // Ignore
    }
    set({ theme });
  },

  setContrast: (contrast) => {
    if (typeof document !== "undefined") {
      document.documentElement.dataset.contrast = contrast;
    }
    try {
      window.localStorage.setItem("js_pref_contrast", contrast);
    } catch {
      // Ignore
    }
    set({ contrast });
  },

  setTextSize: (textSize) => {
    if (typeof document !== "undefined") {
      document.documentElement.dataset.textSize = textSize;
    }
    try {
      window.localStorage.setItem("js_pref_text_size", textSize);
    } catch {
      // Ignore
    }
    set({ textSize });
  },

  setReduceMotion: (reduceMotion) => {
    if (typeof document !== "undefined") {
      document.documentElement.dataset.reduceMotion = String(reduceMotion);
    }
    try {
      window.localStorage.setItem("js_pref_reduce_motion", String(reduceMotion));
    } catch {
      // Ignore
    }
    set({ reduceMotion });
  },

  hydrateFromDom: (initialLocale) => {
    if (typeof window === "undefined") return;
    let theme: ThemeMode = "light";
    let contrast: ContrastMode = "normal";
    let textSize: TextSize = "md";
    let reduceMotion = false;
    let locale = initialLocale;
    let voiceLocale = DEFAULT_VOICE_LOCALE;

    try {
      const savedTheme = window.localStorage.getItem("js_pref_theme");
      if (savedTheme === "dark" || savedTheme === "light") theme = savedTheme;

      const savedContrast = window.localStorage.getItem("js_pref_contrast");
      if (savedContrast === "high" || savedContrast === "normal") contrast = savedContrast;

      const savedSize = window.localStorage.getItem("js_pref_text_size");
      if (savedSize === "sm" || savedSize === "md" || savedSize === "lg" || savedSize === "xl") {
        textSize = savedSize;
      }

      const savedMotion = window.localStorage.getItem("js_pref_reduce_motion");
      if (savedMotion === "true") reduceMotion = true;

      const savedLocale = window.localStorage.getItem("js_pref_locale");
      if (savedLocale && !document.cookie.includes("js_locale=")) {
        locale = getLocaleSpec(savedLocale).code;
      }

      const savedVoiceLocale = window.localStorage.getItem("js_pref_voice_locale");
      if (savedVoiceLocale) {
        voiceLocale = getLocaleSpec(savedVoiceLocale).code;
      }
    } catch {
      // Ignore
    }

    const spec = getLocaleSpec(locale);
    document.documentElement.lang = spec.code;
    document.documentElement.dir = spec.dir;
    document.documentElement.dataset.theme = theme;
    document.documentElement.dataset.contrast = contrast;
    document.documentElement.dataset.textSize = textSize;
    document.documentElement.dataset.reduceMotion = String(reduceMotion);
    set({ locale: spec.code, voiceLocale, theme, contrast, textSize, reduceMotion });
  },
}));
