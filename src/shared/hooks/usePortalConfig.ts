"use client";

import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "@/core/api/http";
import { PortalConfigSchema, type PortalConfig } from "@/core/api/schemas";

export const PORTAL_CONFIG_QUERY_KEY = ["portal-config"] as const;

export function usePortalConfig() {
  return useQuery<PortalConfig>({
    queryKey: PORTAL_CONFIG_QUERY_KEY,
    queryFn: () => apiFetch("/api/portal-config", PortalConfigSchema),
    staleTime: 60_000,
  });
}
