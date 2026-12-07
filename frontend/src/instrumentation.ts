import { evaluateDemoGuard } from "@/core/config/env";

export async function register(): Promise<void> {
  const guard = evaluateDemoGuard();
  if (guard.isBlockedInProd) {
    console.error(`[janSahayak] SECURITY BLOCK: ${guard.reason}`);
  } else if (guard.shouldWarnDemoInProd) {
    console.warn(`[janSahayak] DEMO WARNING: ${guard.reason}`);
  }
}
