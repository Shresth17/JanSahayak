"use client";

import * as React from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { sanitizeNextPath } from "@/core/auth/safeRedirect";
import { apiFetch } from "@/core/api/http";
import { MeResponseSchema } from "@/core/api/schemas";
import { OnboardingView } from "@/features/profile";
import { usePortalConfig } from "@/shared/hooks/usePortalConfig";

function OnboardingContent(): React.ReactElement {
  const router = useRouter();
  const searchParams = useSearchParams();
  const t = useTranslations("app");
  const nextPath = sanitizeNextPath(searchParams.get("next"));

  const { data: config } = usePortalConfig();
  const { data: me } = useQuery({
    queryKey: ["me"],
    queryFn: () => apiFetch("/api/me", MeResponseSchema),
  });

  React.useEffect(() => {
    if (config && !config.features.onboardingProfile) {
      router.replace(nextPath);
    }
  }, [config, nextPath, router]);

  if (!config || !me) {
    return <p className="py-8 text-center text-sm text-ink-secondary">{t("loading")}</p>;
  }

  return <OnboardingView me={me} config={config} onDone={() => router.replace(nextPath)} />;
}

export default function OnboardingPage(): React.ReactElement {
  return (
    <React.Suspense fallback={<p className="py-8 text-center text-sm">...</p>}>
      <OnboardingContent />
    </React.Suspense>
  );
}
