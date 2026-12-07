import type { Eta } from "@/core/api/schemas";

export type EtaTranslator = (key: string, values?: Record<string, string | number>) => string;

/**
 * Cartridge-agnostic ETA formatter. Supports hours and days without assuming a unit.
 */
export function formatEta(eta: Eta, t: EtaTranslator): string {
  const count = Math.max(0, Math.round(eta.value));
  if (eta.unit === "hours") {
    return t("eta.aboutHours", { count });
  }
  return t("eta.aboutDays", { count });
}
