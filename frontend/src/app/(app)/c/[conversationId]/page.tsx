"use client";

import * as React from "react";
import { useParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { ChatShell } from "@/features/chat";
import { usePortalConfig } from "@/shared/hooks/usePortalConfig";

const LazyInspectorPanel =
  process.env.NEXT_PUBLIC_ENABLE_INSPECTOR === "true"
    ? React.lazy(() =>
        import("@/features/inspector").then((m) => ({ default: m.InspectorPanel })),
      )
    : undefined;

export default function ConversationDetailPage(): React.ReactElement {
  const params = useParams<{ conversationId: string }>();
  const t = useTranslations("app");
  const { data: config } = usePortalConfig();

  if (!config) {
    return <p className="py-8 text-center text-sm text-ink-secondary">{t("loading")}</p>;
  }

  return (
    <ChatShell
      initialConversationId={params.conversationId}
      config={config}
      InspectorComponent={LazyInspectorPanel}
    />
  );
}
