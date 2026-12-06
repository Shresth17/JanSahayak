"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { FileText, LogOut, MessageSquare, User } from "lucide-react";
import { useTranslations } from "next-intl";
import { z } from "zod";
import { AppError } from "@/core/api/errors";
import { apiFetch, setSessionExpiredListener } from "@/core/api/http";
import { MeResponseSchema, type MeResponse } from "@/core/api/schemas";
import { usePortalConfig } from "@/shared/hooks/usePortalConfig";
import { usePortalPreferences } from "@/shared/hooks/usePortalPreferences";
import { resolveLocalizedText } from "@/shared/i18n/registry";
import { Badge } from "@/shared/ui/Badge";
import { memoryOutboxStore, useAudioPlaybackStore, useChatStore } from "@/features/chat";
import { Button } from "@/shared/ui/Button";
import { LanguageSwitcher } from "@/shared/ui/LanguageSwitcher";
import { cn } from "@/shared/utils/cn";

export default function ProtectedAppLayout({
  children,
}: {
  children: React.ReactNode;
}): React.ReactElement {
  const pathname = usePathname();
  const router = useRouter();
  const queryClient = useQueryClient();
  const t = useTranslations();
  const locale = usePortalPreferences((s) => s.locale);
  const setLocale = usePortalPreferences((s) => s.setLocale);

  const { data: config } = usePortalConfig();

  const redirectToLogin = React.useCallback(() => {
    useAudioPlaybackStore.getState().stopAll();
    memoryOutboxStore.clear();
    useChatStore.getState().resetAll();
    queryClient.clear();
    const target = pathname && pathname !== "/login" ? `?next=${encodeURIComponent(pathname)}` : "";
    router.replace(`/login${target}`);
  }, [pathname, queryClient, router]);

  React.useEffect(() => {
    setSessionExpiredListener(redirectToLogin);
    return () => setSessionExpiredListener(null);
  }, [redirectToLogin]);

  const hasSyncedVoiceRef = React.useRef(false);

  const {
    data: me,
    isLoading,
    error,
  } = useQuery<MeResponse>({
    queryKey: ["me"],
    queryFn: async () => {
      const data = await apiFetch("/api/me", MeResponseSchema);
      if (!hasSyncedVoiceRef.current) {
        hasSyncedVoiceRef.current = true;
        const hasLocalVoicePref =
          typeof window !== "undefined" && Boolean(window.localStorage.getItem("js_pref_voice_locale"));
        if (data.preferred_voice_locale) {
          usePortalPreferences.getState().setVoiceLocale(data.preferred_voice_locale);
        } else if (!hasLocalVoicePref) {
          usePortalPreferences.getState().setVoiceLocale("hi");
        }
      }
      return data;
    },
    retry: false,
  });

  React.useEffect(() => {
    if (error instanceof AppError && error.status === 401) {
      redirectToLogin();
    }
  }, [error, redirectToLogin]);

  const handleLogout = async () => {
    try {
      await apiFetch("/api/auth/logout", z.object({ ok: z.boolean() }), {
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

  if (isLoading || !me) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-canvas p-6 text-sm text-ink-secondary">
        {t("app.loading")}
      </div>
    );
  }

  const portalName = config
    ? resolveLocalizedText(config.portalName, locale)
    : t("app.brandFallback");

  const navItems = [
    { href: "/", label: t("nav.chat"), icon: MessageSquare, active: pathname === "/" || pathname.startsWith("/c/") },
    {
      href: "/complaints",
      label: t("nav.complaints"),
      icon: FileText,
      active: pathname.startsWith("/complaints"),
    },
    {
      href: "/profile",
      label: t("nav.profile"),
      icon: User,
      active: pathname.startsWith("/profile"),
    },
  ];

  return (
    <div className="flex min-h-dvh flex-col bg-canvas text-ink">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:start-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-primary focus:px-4 focus:py-2 focus:text-primary-foreground"
      >
        {t("app.skipToMain")}
      </a>

      {config?.auth.demoBanner ? (
        <div className="border-b border-warning/30 bg-warning-soft px-4 py-1.5 text-xs text-warning">
          <div className="mx-auto flex max-w-6xl items-center justify-between gap-2">
            <span>
              <strong>{t("app.demoBannerTitle")}:</strong> {t("app.demoBannerBody")}
            </span>
            <Badge variant="warning">{t("app.demoBadge")}</Badge>
          </div>
        </div>
      ) : null}

      <header className="sticky top-0 z-30 border-b border-border-subtle bg-surface/95 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-2 px-3 py-2 sm:px-4">
          <Link href="/" className="flex items-center gap-2 rounded-lg px-1 py-1">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary text-sm font-bold text-primary-foreground">
              JS
            </span>
            <span className="text-sm font-bold text-ink sm:text-base truncate max-w-44 sm:max-w-none">
              {portalName}
            </span>
          </Link>

          <nav aria-label="Primary" className="hidden items-center gap-1 md:flex">
            {navItems.map((item) => {
              const Icon = item.icon;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={cn(
                    "inline-flex min-h-10 items-center gap-1.5 rounded-xl px-3 py-1.5 text-sm font-medium transition-colors",
                    item.active
                      ? "bg-primary text-primary-foreground"
                      : "text-ink-secondary hover:bg-surface-muted hover:text-ink",
                  )}
                >
                  <Icon className="h-4 w-4" aria-hidden="true" />
                  <span>{item.label}</span>
                </Link>
              );
            })}
          </nav>

          <div className="flex items-center gap-2">
            <LanguageSwitcher
              supportedCodes={config?.supportedLanguages}
              onLocaleChange={(nextLocale) => {
                setLocale(nextLocale);
                void apiFetch("/api/me", MeResponseSchema, {
                  method: "PATCH",
                  body: { preferred_locale: nextLocale },
                }).catch(() => {});
              }}
            />
            <Button
              variant="ghost"
              size="sm"
              onClick={handleLogout}
              aria-label={t("nav.logout")}
              title={t("nav.logout")}
            >
              <LogOut className="h-4 w-4" aria-hidden="true" />
              <span className="hidden sm:inline">{t("nav.logout")}</span>
            </Button>
          </div>
        </div>

        <nav
          aria-label="Mobile navigation"
          className="flex items-center justify-around border-t border-border-subtle px-2 py-1 md:hidden"
        >
          {navItems.map((item) => {
            const Icon = item.icon;
            return (
              <Link
                key={item.href}
                href={item.href}
                className={cn(
                  "flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-lg px-2 py-1 text-xs font-semibold",
                  item.active ? "bg-surface-muted text-primary" : "text-ink-secondary",
                )}
              >
                <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{item.label}</span>
              </Link>
            );
          })}
        </nav>
      </header>

      <main id="main-content" className="mx-auto w-full max-w-6xl flex-1 px-3 py-4 sm:px-4">
        {children}
      </main>
    </div>
  );
}
