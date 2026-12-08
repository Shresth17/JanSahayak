import type { GeoOption } from "@/core/api/schemas";

const digitWords: Record<string, string> = {
  zero: "0",
  oh: "0",
  शून्य: "0",
  जीरो: "0",
  सिफर: "0",
  one: "1",
  एक: "1",
  two: "2",
  दो: "2",
  three: "3",
  तीन: "3",
  four: "4",
  चार: "4",
  five: "5",
  पांच: "5",
  पाँच: "5",
  छह: "6",
  छः: "6",
  six: "6",
  seven: "7",
  सात: "7",
  eight: "8",
  आठ: "8",
  nine: "9",
  नौ: "9",
};

export function parseSpokenDigits(input: string): string {
  const normalized = input.toLowerCase().replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 2406));
  const words = normalized.match(/[a-z]+|[\u0900-\u097f]+|\d+/g) ?? [];
  let result = "";
  let repeat = 1;
  for (const word of words) {
    if (["double", "डबल", "दोहरा"].includes(word)) {
      repeat = 2;
      continue;
    }
    if (["triple", "ट्रिपल"].includes(word)) {
      repeat = 3;
      continue;
    }
    const digit = digitWords[word] ?? (/^\d+$/.test(word) ? word : "");
    if (digit) {
      result += digit.repeat(repeat);
      repeat = 1;
    }
  }
  return result;
}

export function cleanSpokenName(input: string): string {
  return input
    .trim()
    .replace(/^(?:मेरा नाम|मेरा शुभ नाम|मैं|my name is|i am)\s+/i, "")
    .replace(/\s+(?:है|हूँ|हूं|बोल रहा हूँ|बोल रही हूँ|बोल रहा हूं|बोल रही हूं)[।.!]?$/i, "")
    .trim();
}

export const hindiGeoLabels: Record<string, string> = {
  lucknow: "लखनऊ",
  varanasi: "वाराणसी",
  prayagraj: "प्रयागराज",
  ayodhya: "अयोध्या",
  "lko-chinhat": "चिनहट",
  "lko-bakshi": "बख्शी का तालाब",
  "lko-sarojini": "सरोजिनी नगर",
  "vns-kashi": "काशी विद्यापीठ",
  "vns-cholapur": "चोलापुर",
  "vns-pindra": "पिंडरा",
  "prg-phulpur": "फूलपुर",
  "prg-soraon": "सोरांव",
  "ayd-sohawal": "सोहावल",
  "ayd-bikapur": "बीकापुर",
};
const aliases: Record<string, string[]> = {
  varanasi: ["बनारस", "काशी", "banaras", "benares"],
  prayagraj: ["इलाहाबाद", "allahabad"],
  ayodhya: ["फैजाबाद", "फ़ैज़ाबाद", "faizabad"],
};

export function matchSpokenGeoOption(input: string, options: GeoOption[]): GeoOption | null {
  const normalize = (s: string) =>
    s
      .toLowerCase()
      .normalize("NFC")
      .replace(/[।,.!?]/g, " ")
      .trim();
  const text = normalize(input);
  if (!text) return null;
  return (
    options.find((option) =>
      [
        option.label,
        option.id,
        hindiGeoLabels[option.id] ?? "",
        ...(aliases[option.id] ?? []),
      ].some((name) => name && (normalize(name) === text || text.includes(normalize(name)))),
    ) ?? null
  );
}
