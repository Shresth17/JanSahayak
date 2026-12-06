"use client";

import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { apiFetch } from "@/core/api/http";
import { MeResponseSchema } from "@/core/api/schemas";
import { ProfileView } from "@/features/profile";
import { usePortalConfig } from "@/shared/hooks/usePortalConfig";

export default function ProfilePage(): React.ReactElement {
  const t = useTranslations("app");
  const { data: config } = usePortalConfig();
  const { data: me } = useQuery({
    queryKey: ["me"],
    queryFn: () => apiFetch("/api/me", MeResponseSchema),
  });

  if (!config || !me) {
    return <p className="py-8 text-center text-sm text-ink-secondary">{t("loading")}</p>;
  }

  return <ProfileView me={me} config={config} />;
}
