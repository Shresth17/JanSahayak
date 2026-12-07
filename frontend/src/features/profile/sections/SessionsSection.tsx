"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { LogOut } from "lucide-react";
import { useTranslations } from "next-intl";
import { z } from "zod";
import { apiFetch } from "@/core/api/http";
import { memoryOutboxStore, useAudioPlaybackStore, useChatStore } from "@/features/chat";
import { Button } from "@/shared/ui/Button";
import type { ProfileSectionProps } from "../registry";

export function SessionsSection(_props: ProfileSectionProps): React.ReactElement {
  const t = useTranslations("profile");
  const router = useRouter();
  const queryClient = useQueryClient();
  const [busy, setBusy] = React.useState(false);

  const performLogout = async (all: boolean) => {
    setBusy(true);
    try {
      await apiFetch(`/api/auth/logout${all ? "?all=true" : ""}`, z.object({ ok: z.boolean() }), {
        method: "POST",
      });
    } finally {
      useAudioPlaybackStore.getState().stopAll();
      memoryOutboxStore.clear();
      useChatStore.getState().resetAll();
      queryClient.clear();
      router.replace("/login");
    }
  };

  return (
    <div className="flex flex-wrap gap-3">
      <Button
        type="button"
        variant="outline"
        disabled={busy}
        onClick={() => void performLogout(false)}
      >
        <LogOut className="h-4 w-4" aria-hidden="true" />
        <span>{t("logoutHere")}</span>
      </Button>
      <Button
        type="button"
        variant="outline"
        disabled={busy}
        onClick={() => void performLogout(true)}
      >
        <LogOut className="h-4 w-4" aria-hidden="true" />
        <span>{t("logoutEverywhere")}</span>
      </Button>
    </div>
  );
}
