/** Conservative, local hints; this is not an emergency classifier or a substitute for calling 112. */
const EMERGENCY_PATTERNS: RegExp[] = [
  /\b(?:fight(?:ing)?|assault(?:ed)?|attack(?:ed|ing)?|violence|beating|stabb?(?:ing|ed)|shoot(?:ing)?|gunfire|murder|kidnap(?:ping|ped)?|mob violence)\b/i,
  /\b(?:fire|gas leak|explosion|electrocution|electric shock|live wire|building collapse|open manhole|serious accident|road accident|medical emergency)\b/i,
  /(?:मारपीट|मार पीट|मारामारी|लड़ाई|लडाई|लड़ रहे|लड रहे|झगड़ा|झगड़ा|झगड|हिंसा|हमला|पीट रहे|मार रहे|चाकू|गोलीबारी|गोली चल|आग लग|आग लगी|गैस लीक|बिजली का तार|करंट|करंट लग|सड़क दुर्घटना|सड़क दुर्घटना|एक्सीडेंट|जान खतरे|जान का खतरा|जान को खतरा|बचाओ)/i,
  /\b(?:marpeet|maarpeet|maar peet|ladai|ladayi|lad rahe|jhagda|jhagada|jagda|hamla|goli chali|aag lagi|bachao)\b/i,
];

export function hasEmergencyHint(text: string): boolean {
  return text.normalize("NFC").split(/[,.;।]|\bbut\b|लेकिन/iu).some(clause => {
    const facts = clause
      .replace(/\b(?:no|not|without|prevent)\s+(?:a\s+|any\s+)?(?:fire|smoke|fight(?:ing)?|gas leak|live wire|attack)\b/giu, "")
      .replace(/\bfire\s+(?:safety|drill|poster|station|extinguisher|training|department)\b/giu, "")
      .replace(/(?:आग|लड़ाई|मारपीट|झगड़ा)(?: लगी| हो रही)?\s*(?:नहीं|नाहीं|नाइ)/gu, "");
    return EMERGENCY_PATTERNS.some(pattern => pattern.test(facts));
  });
}
