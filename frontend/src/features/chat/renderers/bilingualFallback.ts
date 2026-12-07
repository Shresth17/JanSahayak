import { resolveLocalizedText } from "@/shared/i18n/registry";

const KNOWN_PHRASE_PAIRS: Array<{ hi: string; en: string }> = [
  {
    hi: "आपकी शिकायत दर्ज कर ली गई है और संबंधित विभाग को भेज दी गई है।",
    en: "Your request has been logged and routed to the concerned team.",
  },
  {
    hi: "कृपया समस्या का स्थान, मोहल्ला या नजदीकी पहचान बताएं?",
    en: "Could you share the area, landmark, or locality for this issue?",
  },
  {
    hi: "यह समस्या किस रीजन या साइट से संबंधित है?",
    en: "Which region or site is affected by this issue?",
  },
  {
    hi: "सही विभाग सुनिश्चित करने के लिए एक अधिकारी आपके मामले की जांच कर रहा है।",
    en: "An officer is double-checking routing so your request goes to the right department.",
  },
  {
    hi: "आपका मामला फिर से खोला गया है और सत्यापन के लिए वरिष्ठ अधिकारी को भेजा गया है।",
    en: "Your case was re-opened and sent to a senior officer for verification.",
  },
  {
    hi: "नागरिक जल एवं स्वच्छता विभाग",
    en: "Civic Water & Sanitation",
  },
  {
    hi: "नगर अभियंत्रण शाखा",
    en: "Municipal Engineering Wing",
  },
  {
    hi: "पूर्ति एवं लॉजिस्टिक्स विभाग",
    en: "Fulfillment & Logistics Ops",
  },
  {
    hi: "क्षेत्रीय डिस्पैच टीम",
    en: "Regional Dispatch Team",
  },
];

export function resolveBilingualText(
  rawText: string,
  i18nMap: Record<string, string> | undefined,
  targetLocale: string,
): string {
  if (i18nMap) {
    const direct = resolveLocalizedText(i18nMap, targetLocale);
    if (direct) return direct;
  }
  const normalized = rawText.trim();
  for (const pair of KNOWN_PHRASE_PAIRS) {
    if (normalized === pair.hi || normalized === pair.en) {
      return targetLocale === "en" ? pair.en : pair.hi;
    }
  }
  return rawText;
}

export function inferBilingualMap(rawText: string): Record<string, string> | undefined {
  const normalized = rawText.trim();
  for (const pair of KNOWN_PHRASE_PAIRS) {
    if (normalized === pair.hi || normalized === pair.en) {
      return { hi: pair.hi, en: pair.en };
    }
  }
  return undefined;
}
