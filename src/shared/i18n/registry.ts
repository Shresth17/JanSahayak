import hiCatalog from "./hi.json";
import enCatalog from "./en.json";

export type MessageCatalog = Record<string, unknown>;

export interface LocaleSpec {
  code: string;
  label: string;
  nativeLabel: string;
  dir: "ltr" | "rtl";
  fallback: string[];
  catalog: MessageCatalog;
}

const localeRegistry = new Map<string, LocaleSpec>();

export function registerLocale(spec: LocaleSpec): void {
  localeRegistry.set(spec.code, spec);
}

export function getLocaleSpec(code: string): LocaleSpec {
  return localeRegistry.get(code) ?? localeRegistry.get("hi") ?? Array.from(localeRegistry.values())[0]!;
}

export function listLocales(): LocaleSpec[] {
  return Array.from(localeRegistry.values());
}

function deepMergeCatalog(base: MessageCatalog, override: MessageCatalog): MessageCatalog {
  const result: MessageCatalog = { ...base };
  for (const [key, val] of Object.entries(override)) {
    const existing = result[key];
    if (
      val !== null &&
      typeof val === "object" &&
      !Array.isArray(val) &&
      existing !== null &&
      typeof existing === "object" &&
      !Array.isArray(existing)
    ) {
      result[key] = deepMergeCatalog(existing as MessageCatalog, val as MessageCatalog);
    } else {
      result[key] = val;
    }
  }
  return result;
}

export function getMessagesWithFallback(code: string): MessageCatalog {
  const spec = getLocaleSpec(code);
  let merged: MessageCatalog = {};
  const chain = [...spec.fallback].reverse();
  for (const fbCode of chain) {
    const fb = localeRegistry.get(fbCode);
    if (fb) {
      merged = deepMergeCatalog(merged, fb.catalog);
    }
  }
  return deepMergeCatalog(merged, spec.catalog);
}

/**
 * Helper to resolve a config-provided LocalizedText value (string or locale map)
 * using the active locale's fallback chain.
 */
export function resolveLocalizedText(
  value: string | Record<string, string> | undefined,
  locale: string,
): string {
  if (!value) return "";
  if (typeof value === "string") return value;
  const spec = getLocaleSpec(locale);
  const candidates = [spec.code, ...spec.fallback, "en", "hi"];
  for (const code of candidates) {
    const hit = value[code];
    if (hit) return hit;
  }
  const first = Object.values(value)[0];
  return first ?? "";
}

// P1 built-in locales; P2 locales (awa, bho, ur) register via registerLocale(...) in one line each.
registerLocale({
  code: "hi",
  label: "Hindi",
  nativeLabel: "हिन्दी",
  dir: "ltr",
  fallback: ["en"],
  catalog: hiCatalog as MessageCatalog,
});

registerLocale({
  code: "en",
  label: "English",
  nativeLabel: "English",
  dir: "ltr",
  fallback: ["hi"],
  catalog: enCatalog as MessageCatalog,
});
