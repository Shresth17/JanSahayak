"use client";

import * as React from "react";
import { useParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { ComplaintDetailView } from "@/features/tickets";
import { usePortalConfig } from "@/shared/hooks/usePortalConfig";

export default function ComplaintDetailPage(): React.ReactElement {
  const params = useParams<{ trackingId: string }>();
  const t = useTranslations("app");
  const { data: config } = usePortalConfig();

  if (!config) {
    return <p className="py-8 text-center text-sm text-ink-secondary">{t("loading")}</p>;
  }

  return <ComplaintDetailView trackingId={params.trackingId} config={config} />;
}
