"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { Download, ShieldAlert, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { z } from "zod";
import { apiFetch } from "@/core/api/http";
import { ensureDefaultAuthProvidersRegistered } from "@/core/auth/providers";
import { resolveAuthProviderForMethod } from "@/core/auth/registry";
import { AuthForm } from "@/features/auth";
import { memoryOutboxStore, useAudioPlaybackStore, useChatStore } from "@/features/chat";
import { Button } from "@/shared/ui/Button";
import { Input } from "@/shared/ui/Input";
import type { ProfileSectionProps } from "../registry";

ensureDefaultAuthProvidersRegistered();

export function PrivacySection({ me, config }: ProfileSectionProps): React.ReactElement {
  const t = useTranslations("profile");
  const authT = useTranslations("auth.common");
  const appT = useTranslations("app");
  const router = useRouter();
  const queryClient = useQueryClient();

  const [showConsent, setShowConsent] = React.useState(false);
  const [downloading, setDownloading] = React.useState(false);
  const [deleteFlowOpen, setDeleteFlowOpen] = React.useState(false);
  const [confirmWord, setConfirmWord] = React.useState("");

  const provider = React.useMemo(
    () => resolveAuthProviderForMethod(config.auth.method),
    [config.auth.method],
  );

  const handleDownloadData = async () => {
    setDownloading(true);
    try {
      const payload = await apiFetch("/api/me/export", z.record(z.string(), z.unknown()));
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "jansahayak-my-data.json";
      a.click();
      URL.revokeObjectURL(url);
    } finally {
      setDownloading(false);
    }
  };

  const handleConfirmDeleteAccount = async () => {
    await apiFetch("/api/me", z.object({ ok: z.boolean() }), { method: "DELETE" });
    useAudioPlaybackStore.getState().stopAll();
    memoryOutboxStore.clear();
    useChatStore.getState().resetAll();
    queryClient.clear();
    router.replace("/login");
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="md"
          variant="outline"
          onClick={() => setShowConsent((v) => !v)}
        >
          {t("viewConsent")}
        </Button>

        <Button
          type="button"
          size="md"
          variant="outline"
          disabled={downloading}
          onClick={() => void handleDownloadData()}
        >
          <Download className="h-4 w-4" aria-hidden="true" />
          <span>{t("downloadData")}</span>
        </Button>
      </div>

      {showConsent ? (
        <div className="rounded-xl border border-border-subtle bg-surface-muted p-3 text-xs space-y-1">
          <p className="font-semibold text-ink">
            {t("consentRecorded", { version: me.consent_version ?? config.auth.consentVersion })}
          </p>
          {me.consent_at ? <p className="text-ink-muted">{me.consent_at}</p> : null}
          <div className="flex gap-3 pt-1">
            <Link href="/legal/privacy" className="text-primary underline">
              {authT("privacyLink")}
            </Link>
            <Link href="/legal/terms" className="text-primary underline">
              {authT("termsLink")}
            </Link>
          </div>
        </div>
      ) : null}

      <div className="border-t border-border-subtle pt-3">
        {!deleteFlowOpen ? (
          <Button
            type="button"
            variant="danger"
            size="md"
            onClick={() => setDeleteFlowOpen(true)}
          >
            <Trash2 className="h-4 w-4" aria-hidden="true" />
            <span>{t("deleteAccount")}</span>
          </Button>
        ) : (
          <div className="space-y-3 rounded-xl border border-danger/30 bg-danger-soft/30 p-4">
            <div className="flex items-start gap-2 text-xs text-danger">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <p className="font-medium">{t("deleteConfirmPrompt")}</p>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="delete-confirm-word" className="sr-only">
                {t("deleteKeywordPlaceholder")}
              </label>
              <Input
                id="delete-confirm-word"
                value={confirmWord}
                placeholder={t("deleteKeywordPlaceholder")}
                onChange={(e) => setConfirmWord(e.target.value)}
              />
            </div>

            {confirmWord.trim().toUpperCase() === "DELETE" ? (
              <AuthForm
                provider={provider}
                consentVersion={config.auth.consentVersion}
                submitOverrideLabelKey="profile.deleteAccount"
                onSuccess={() => void handleConfirmDeleteAccount()}
              />
            ) : null}

            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => {
                setDeleteFlowOpen(false);
                setConfirmWord("");
              }}
            >
              {appT("cancel")}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
