export type BackendMode = "mock" | "http" | "agent";
export type AuthMode = "demo_last4" | "otp";

export interface EnvSnapshot {
  NODE_ENV?: string;
  BACKEND_MODE?: string;
  API_BASE_URL?: string;
  AUTH_MODE?: string;
  ALLOW_DEMO_IN_PROD?: string;
  NEXT_PUBLIC_ENABLE_INSPECTOR?: string;
}

export interface DemoGuardResult {
  backendMode: BackendMode;
  authMode: AuthMode;
  apiBaseUrl: string;
  allowDemoInProd: boolean;
  inspectorEnabled: boolean;
  isProduction: boolean;
  isDemoMode: boolean;
  isBlockedInProd: boolean;
  shouldWarnDemoInProd: boolean;
  forceDemoBanner: boolean;
  reason?: string;
}

export function parseBackendMode(raw?: string): BackendMode {
  if (raw === "http") return "http";
  if (raw === "agent") return "agent";
  return "mock";
}

export function parseAuthMode(raw?: string): AuthMode {
  if (raw === "otp") return "otp";
  return "demo_last4";
}

/**
 * Evaluates production safety guard for demo authentication and in-memory mock mode.
 * Never depends on NODE_ENV alone for inspector/mocks; enforces explicit ALLOW_DEMO_IN_PROD=true
 * when NODE_ENV=production and any demo setting is active.
 */
export function evaluateDemoGuard(env: EnvSnapshot = process.env): DemoGuardResult {
  const backendMode = parseBackendMode(env.BACKEND_MODE);
  const authMode = parseAuthMode(env.AUTH_MODE);
  const apiBaseUrl = (env.API_BASE_URL ?? "").trim();
  const allowDemoInProd = env.ALLOW_DEMO_IN_PROD === "true";
  const inspectorEnabled = env.NEXT_PUBLIC_ENABLE_INSPECTOR === "true";
  const isProduction = env.NODE_ENV === "production";
  const isDemoMode = backendMode === "mock" || authMode === "demo_last4";
  const isBlockedInProd = isProduction && isDemoMode && !allowDemoInProd;
  const shouldWarnDemoInProd = isProduction && isDemoMode && allowDemoInProd;

  let reason: string | undefined;
  if (isBlockedInProd) {
    reason =
      "Production build has BACKEND_MODE=mock or AUTH_MODE=demo_last4 without ALLOW_DEMO_IN_PROD=true.";
  } else if (shouldWarnDemoInProd) {
    reason =
      "Production build running in demo mode because ALLOW_DEMO_IN_PROD=true is set. Demo banner forced.";
  }

  return {
    backendMode,
    authMode,
    apiBaseUrl,
    allowDemoInProd,
    inspectorEnabled,
    isProduction,
    isDemoMode,
    isBlockedInProd,
    shouldWarnDemoInProd,
    forceDemoBanner: isDemoMode,
    reason,
  };
}

export function isInspectorBuildEnabled(): boolean {
  return process.env.NEXT_PUBLIC_ENABLE_INSPECTOR === "true";
}
