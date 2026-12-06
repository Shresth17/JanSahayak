import type { z } from "zod";

export interface AuthFieldSpec {
  name: string;
  kind: "phone_in" | "numeric_code" | "text";
  labelKey: string;
  helpKey?: string;
  placeholderKey?: string;
  length?: number;
  secret?: boolean;
}

export interface AuthResult {
  userId: string;
  isNewUser: boolean;
}

export interface AuthStep {
  id: string;
  requiresConsent?: boolean;
  submitLabelKey?: string;
  fields: AuthFieldSpec[];
  schema: z.ZodTypeAny;
  submit(
    values: Record<string, unknown>,
    carry: Record<string, unknown>,
  ): Promise<{ next: string; carry?: Record<string, unknown> } | { done: AuthResult }>;
}

export interface AuthProvider {
  id: string;
  labelKey: string;
  steps: AuthStep[];
  refresh(): Promise<void>;
  logout(): Promise<void>;
}

interface RegisteredAuthProvider {
  provider: AuthProvider;
  enabled: boolean;
}

const providerRegistry = new Map<string, RegisteredAuthProvider>();

export function registerAuthProvider(
  provider: AuthProvider,
  options: { enabled?: boolean } = {},
): void {
  providerRegistry.set(provider.id, {
    provider,
    enabled: options.enabled ?? true,
  });
}

export function getAuthProvider(id: string): AuthProvider | undefined {
  const entry = providerRegistry.get(id);
  if (!entry || !entry.enabled) return undefined;
  return entry.provider;
}

export function listAuthProviders(includeDisabled = false): Array<{
  provider: AuthProvider;
  enabled: boolean;
}> {
  const all = Array.from(providerRegistry.values());
  return includeDisabled ? all : all.filter((item) => item.enabled);
}

export function resolveAuthProviderForMethod(method: "phone_last4" | "phone_otp"): AuthProvider {
  const exact = getAuthProvider(method);
  if (exact) return exact;
  const fallback = listAuthProviders(false)[0]?.provider;
  if (!fallback) {
    throw new Error(`No enabled AuthProvider registered for method '${method}'`);
  }
  return fallback;
}
