"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, FileText, LogOut, MessageSquare, User } from "lucide-react";
import { useTranslations } from "next-intl";
import { z } from "zod";
import { AppError } from "@/core/api/errors";
import { apiFetch, setSessionExpiredListener } from "@/core/api/http";
import {
  MeResponseSchema,
  NotificationsListResponseSchema,
  type MeResponse,
  type PortalNotification,
} from "@/core/api/schemas";
import { usePortalConfig } from "@/shared/hooks/usePortalConfig";
import { usePortalPreferences } from "@/shared/hooks/usePortalPreferences";
import { resolveLocalizedText } from "@/shared/i18n/registry";
import { Alert } from "@/shared/ui/Alert";
import { Badge } from "@/shared/ui/Badge";
import { memoryOutboxStore, PortalGuideButton, useAudioPlaybackStore, useChatStore } from "@/features/chat";
import { Button } from "@/shared/ui/Button";
import { LanguageSwitcher } from "@/shared/ui/LanguageSwitcher";
import { OfficerPortalLink } from "@/shared/ui/OfficerPortalLink";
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

  const [notifOpen, setNotifOpen] = React.useState(false);
  const notifContainerRef = React.useRef<HTMLDivElement | null>(null);
  const prevUnreadRef = React.useRef<number>(0);

  const notificationsQuery = useQuery({
    queryKey: ["citizen-notifications"],
    enabled: Boolean(me),
    queryFn: () => apiFetch("/api/notifications", NotificationsListResponseSchema),
    refetchInterval: 4000,
    staleTime: 0,
  });

  const notifications = notificationsQuery.data?.items ?? [];
  const unreadNotifications = notifications.filter((n) => !n.read);
  const unreadCount = notificationsQuery.data?.unread_count ?? unreadNotifications.length;
  const latestUnread = unreadNotifications[0];

  React.useEffect(() => {
    if (unreadCount > prevUnreadRef.current) {
      void queryClient.invalidateQueries({ queryKey: ["conversations"] });
      void queryClient.invalidateQueries({ queryKey: ["conversation-messages"] });
    }
    prevUnreadRef.current = unreadCount;
  }, [unreadCount, queryClient]);

  React.useEffect(() => {
    if (!notifOpen) return;
    const onOutside = (e: MouseEvent) => {
      if (notifContainerRef.current && !notifContainerRef.current.contains(e.target as Node)) {
        setNotifOpen(false);
      }
    };
    document.addEventListener("mousedown", onOutside);
    return () => document.removeEventListener("mousedown", onOutside);
  }, [notifOpen]);

  const handleOpenNotification = async (notif: PortalNotification) => {
    setNotifOpen(false);
    try {
      await apiFetch("/api/notifications/read", NotificationsListResponseSchema, {
        method: "POST",
        body: { notificationId: notif.id },
      });
      await queryClient.invalidateQueries({ queryKey: ["citizen-notifications"] });
      await queryClient.invalidateQueries({ queryKey: ["conversations"] });
      await queryClient.invalidateQueries({
        queryKey: ["conversation-messages", notif.conversation_id],
      });
    } finally {
      router.push(`/c/${notif.conversation_id}`);
    }
  };

  const handleMarkAllRead = async () => {
    await apiFetch("/api/notifications/read", NotificationsListResponseSchema, {
      method: "POST",
      body: { all: true },
    });
    await queryClient.invalidateQueries({ queryKey: ["citizen-notifications"] });
  };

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

  const onChatPage = pathname === "/" || pathname.startsWith("/c/");
  const navItems = [
    { href: "/", label: t("nav.chat"), icon: MessageSquare, active: onChatPage },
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
        <div className="mx-auto flex max-w-6xl justify-end px-3 sm:px-4">
          <OfficerPortalLink />
        </div>
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-2 px-3 py-3 sm:px-4">
          <div className="flex min-w-0 flex-col items-start lg:flex-row lg:items-center lg:gap-2">
            <Link href="/" className="flex max-w-full items-center gap-2 rounded-lg px-1 py-1">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary text-sm font-bold text-primary-foreground">
                JS
              </span>
              <span className="truncate text-sm font-bold text-ink sm:text-base">{portalName}</span>
            </Link>
            <PortalGuideButton onChatPage={onChatPage} />
          </div>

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
                      ? "bg-primary/10 text-primary"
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
            <div ref={notifContainerRef} className="relative">
              <button
                type="button"
                aria-label={t("nav.notifications")}
                aria-expanded={notifOpen}
                onClick={() => setNotifOpen((v) => !v)}
                className="relative inline-flex min-h-10 min-w-10 items-center justify-center rounded-xl text-ink-secondary hover:bg-surface-muted hover:text-ink cursor-pointer"
              >
                <Bell className="h-5 w-5" aria-hidden="true" />
                {unreadCount > 0 ? (
                  <span className="absolute end-1 top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-danger px-1 text-[10px] font-bold text-white">
                    {unreadCount}
                  </span>
                ) : null}
              </button>

              {notifOpen ? (
                <div
                  role="region"
                  aria-label={t("nav.notifications")}
                  className="absolute end-0 top-12 z-50 w-80 max-w-[90vw] rounded-2xl border border-border-subtle bg-surface p-3 shadow-xl"
                >
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-ink">{t("nav.notifications")}</span>
                    {unreadCount > 0 ? (
                      <button
                        type="button"
                        onClick={() => void handleMarkAllRead()}
                        className="text-xs font-semibold text-primary hover:underline cursor-pointer"
                      >
                        {t("nav.markAllRead")}
                      </button>
                    ) : null}
                  </div>

                  {notifications.length === 0 ? (
                    <p className="py-4 text-center text-xs text-ink-muted">
                      {t("nav.noNotifications")}
                    </p>
                  ) : (
                    <div className="max-h-72 space-y-2 overflow-y-auto">
                      {notifications.map((n) => {
                        const titleText = n.title_i18n
                          ? resolveLocalizedText(n.title_i18n, locale) || n.title
                          : n.title;
                        const bodyText = n.message_i18n
                          ? resolveLocalizedText(n.message_i18n, locale) || n.message
                          : n.message;
                        return (
                          <button
                            key={n.id}
                            type="button"
                            onClick={() => void handleOpenNotification(n)}
                            className={cn(
                              "flex w-full flex-col items-start gap-1 rounded-xl border p-2.5 text-start text-xs transition-colors cursor-pointer",
                              n.read
                                ? "border-border-subtle bg-canvas text-ink-secondary"
                                : "border-warning/40 bg-warning-soft/40 text-ink",
                            )}
                          >
                            <div className="flex w-full items-center justify-between gap-2">
                              <span className="font-bold">{titleText}</span>
                              {!n.read ? (
                                <Badge variant="warning">{t("nav.actionNeeded")}</Badge>
                              ) : null}
                            </div>
                            <p className="line-clamp-2 text-ink-secondary">{bodyText}</p>
                            <span className="text-[11px] font-semibold text-primary">
                              {n.requested_by === "resolution"
                                ? t("nav.viewResolutionReport")
                                : t("nav.openUnlockedChat")}{" "}
                              -&gt;
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              ) : null}
            </div>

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

      {latestUnread ? (
        <div className="border-b border-warning/30 bg-warning-soft/60 px-3 py-2 sm:px-4">
          <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2 text-xs">
            <Alert tone="warning" className="flex-1 border-0 bg-transparent p-0 text-xs">
              <span className="font-bold">
                {latestUnread.title_i18n
                  ? resolveLocalizedText(latestUnread.title_i18n, locale) || latestUnread.title
                  : latestUnread.title}
                :
              </span>{" "}
              <span>
                {latestUnread.message_i18n
                  ? resolveLocalizedText(latestUnread.message_i18n, locale) || latestUnread.message
                  : latestUnread.message}
              </span>
            </Alert>
            <Button
              size="sm"
              variant="primary"
              onClick={() => void handleOpenNotification(latestUnread)}
            >
              {latestUnread.requested_by === "resolution"
                ? t("nav.viewResolutionReport")
                : t("nav.openUnlockedChat")}
            </Button>
          </div>
        </div>
      ) : null}

      <main id="main-content" className="mx-auto w-full max-w-6xl flex-1 px-3 py-4 sm:px-4">
        {children}
      </main>
    </div>
  );
}
