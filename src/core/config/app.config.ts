export const APP_VERSION = "0.1.0";
export const DEFAULT_LOCALE = "hi";

export interface AppFeatureFlags {
  voiceReplies: boolean;
  onboardingProfile: boolean;
  browserTts: boolean;
  pwaInstallPrompt: boolean;
  inspector: boolean;
}

export const DEFAULT_APP_FEATURES: AppFeatureFlags = {
  voiceReplies: true,
  onboardingProfile: true,
  browserTts: true,
  pwaInstallPrompt: false,
  inspector: process.env.NEXT_PUBLIC_ENABLE_INSPECTOR === "true",
};

export function resolveFeatureFlags(
  portalFeatures?: Partial<Omit<AppFeatureFlags, "inspector">>,
): AppFeatureFlags {
  return {
    voiceReplies: portalFeatures?.voiceReplies ?? DEFAULT_APP_FEATURES.voiceReplies,
    onboardingProfile:
      portalFeatures?.onboardingProfile ?? DEFAULT_APP_FEATURES.onboardingProfile,
    browserTts: portalFeatures?.browserTts ?? DEFAULT_APP_FEATURES.browserTts,
    pwaInstallPrompt:
      portalFeatures?.pwaInstallPrompt ?? DEFAULT_APP_FEATURES.pwaInstallPrompt,
    inspector: process.env.NEXT_PUBLIC_ENABLE_INSPECTOR === "true",
  };
}
