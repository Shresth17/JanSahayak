"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { ComplaintsListView } from "@/features/tickets";
import { usePortalConfig } from "@/shared/hooks/usePortalConfig";

export default function ComplaintsPage(): React.ReactElement {
  const t = useTranslations("app");
  const { data: config } = usePortalConfig();

  if (!config) {
    return <p className="py-8 text-center text-sm text-ink-secondary">{t("loading")}</p>;
  }

  return <ComplaintsListView config={config} />;
}
