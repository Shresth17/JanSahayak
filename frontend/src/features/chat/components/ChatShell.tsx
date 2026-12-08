"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, FileText, PanelLeft, PhoneCall, Plus, WifiOff } from "lucide-react";
import { useTranslations } from "next-intl";
import { z } from "zod";
import { APP_VERSION } from "@/core/config/app.config";
import { apiFetch } from "@/core/api/http";
import {
  ConversationsListResponseSchema,
  ConversationSummarySchema,
  isMessagePartKind,
  type ConversationsListResponse,
  type GeoPoint,
  type PortalConfig,
  type SendMessageMeta,
} from "@/core/api/schemas";
import { memoryOutboxStore } from "@/core/chat/outbox";
import { hasEmergencyHint } from "@/core/chat/emergency";
import { findLatestUnansweredClarifier } from "@/core/chat/reducers";
import type { LocalChatMessage } from "@/core/chat/types";
import { usePortalPreferences } from "@/shared/hooks/usePortalPreferences";
import { resolveLocalizedText } from "@/shared/i18n/registry";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { LatestReplyButton } from "../audio/MessageListenButton";
import { PORTAL_GUIDE_ID, useAudioPlaybackStore } from "../audio/audioPlaybackStore";
import { AttachmentMenu } from "../attachments/AttachmentMenu";
import { getAttachmentPlugin, type StagedAttachment } from "../attachments/registry";
import type { ImageAttachmentMeta } from "../attachments/imagePlugin";
import { LocationFallbackChip, LocationTriggerButton } from "../attachments/LocationFallbackChip";
import { useDeviceLocation } from "../attachments/useDeviceLocation";
import type { StagedAudioClip } from "../audio/AudioRecorderControl";
import { useChatOutbox } from "../hooks/useChatOutbox";
import { useConversationStream } from "../hooks/useConversationStream";
import { useChatStore } from "../stores/chatStore";
import { ChatEmptyState } from "./ChatEmptyState";
import { Composer } from "./Composer";
import { ConversationDrawer } from "./ConversationDrawer";
import { MessageList } from "./MessageList";

const LazyAudioRecorderControl = React.lazy(() =>
  import("../audio/AudioRecorderControl").then((m) => ({ default: m.AudioRecorderControl })),
);

const EMPTY_MESSAGES: LocalChatMessage[] = [];

export type ChatInspectorProps = {
  activeConversationId?: string;
  onRunSamplePrompt: (text: string, scenario?: string) => Promise<void>;
};

export function ChatShell({
  initialConversationId,
  config,
  InspectorComponent,
}: {
  initialConversationId?: string;
  config: PortalConfig;
  InspectorComponent?: React.ComponentType<ChatInspectorProps>;
}): React.ReactElement {
  const router = useRouter();
  const queryClient = useQueryClient();
  const t = useTranslations();
  const locale = usePortalPreferences((s) => s.locale);
  const voiceLocale = usePortalPreferences((s) => s.voiceLocale);

  const [mobileDrawerOpen, setMobileDrawerOpen] = React.useState(false);
  const [creatingConv, setCreatingConv] = React.useState(false);
  const [dismissedClarifierId, setDismissedClarifierId] = React.useState<string | null>(null);
  const [stagedAttachments, setStagedAttachments] = React.useState<StagedAttachment[]>([]);
  const [stagedAudio, setStagedAudio] = React.useState<StagedAudioClip | null>(null);
  const [deviceGeo, setDeviceGeo] = React.useState<GeoPoint | undefined>(undefined);
  const [attachmentErrorKey, setAttachmentErrorKey] = React.useState<string | null>(null);
  const [emergencyWhileSending, setEmergencyWhileSending] = React.useState(false);

  const { isOnline, processOutboxEntry, cancelUpload } = useChatOutbox(setAttachmentErrorKey);
  const {
    locating: locatingGeo,
    denied: geoDenied,
    requestLocation: requestDeviceLocation,
    clearDenied,
  } = useDeviceLocation(setDeviceGeo);

  const { data: conversationsData } = useQuery({
    queryKey: ["conversations"],
    queryFn: () => apiFetch("/api/conversations", ConversationsListResponseSchema),
    refetchInterval: 6000,
    staleTime: 0,
  });

  const conversations = conversationsData?.items ?? [];
  const activeConversationId = initialConversationId ?? conversations[0]?.id;

  const draftKey = activeConversationId ?? "__new__";
  const draftText = useChatStore((s) => s.draftsByConv[draftKey] ?? "");
  const setDraft = useChatStore((s) => s.setDraft);
  const messages = useChatStore((s) =>
    activeConversationId ? (s.messagesByConv[activeConversationId] ?? EMPTY_MESSAGES) : EMPTY_MESSAGES,
  );
  const showEmergencyAdvice = emergencyWhileSending || hasEmergencyHint(draftText) || messages.some((message) =>
    message.parts.some((part) =>
      (message.role === "citizen" && isMessagePartKind(part, "text") && hasEmergencyHint(part.text)) ||
      (message.role === "agent" && isMessagePartKind(part, "text") && part.safety_notice === "emergency_112"),
    ),
  );
  const addOptimistic = useChatStore((s) => s.addOptimistic);
  const markClarifierAnswered = useChatStore((s) => s.markClarifierAnswered);
  const mockScenario = useChatStore((s) => s.mockScenario);

  const { history, missing, hasOlder, isLoadingHistory, loadOlder } = useConversationStream(activeConversationId);
  const cachedOfflineThread = !isOnline && conversations.some((c) => c.id === activeConversationId);
  const awaitingThread = Boolean(
    activeConversationId && !cachedOfflineThread && (!history.isFetchedAfterMount || !history.data),
  );

  React.useEffect(() => {
    if (!missing || !activeConversationId) return;
    for (const entry of memoryOutboxStore.list()) {
      if (entry.conversationId === activeConversationId) memoryOutboxStore.remove(entry.clientMsgId);
    }
    queryClient.setQueryData<ConversationsListResponse>(["conversations"], (list) =>
      list && { ...list, items: list.items.filter((item) => item.id !== activeConversationId) },
    );
    void queryClient.invalidateQueries({ queryKey: ["conversations"] });
    if (initialConversationId) router.replace("/");
  }, [missing, activeConversationId, initialConversationId, queryClient, router]);

  React.useEffect(() => () => {
    const playback = useAudioPlaybackStore.getState();
    if (playback.activeId && playback.activeId !== PORTAL_GUIDE_ID) playback.stopAll();
  }, [activeConversationId]);

  const latestClarifier = React.useMemo(
    () => findLatestUnansweredClarifier(messages),
    [messages],
  );
  const activeClarifier =
    latestClarifier && latestClarifier.interruptId !== dismissedClarifierId
      ? latestClarifier
      : null;

  const completedOutcome = React.useMemo(() => {
    const trackingIds: string[] = [];
    const seen = new Set<string>();
    let hasTerminalPart = false;
    for (const msg of messages) {
      if (msg.role !== "agent") continue;
      for (const part of msg.parts) {
        if (isMessagePartKind(part, "ticket_receipt")) {
          hasTerminalPart = true;
          if (!seen.has(part.trackingId)) {
            seen.add(part.trackingId);
            trackingIds.push(part.trackingId);
          }
        } else if (
          isMessagePartKind(part, "review_pending") ||
          isMessagePartKind(part, "redirect")
        ) {
          hasTerminalPart = true;
        }
      }
    }
    return {
      isCompleted: hasTerminalPart && !latestClarifier,
      trackingId: trackingIds[0],
      trackingIds,
    };
  }, [messages, latestClarifier]);

  const ensureConversationId = async (): Promise<string> => {
    if (activeConversationId) return activeConversationId;
    setCreatingConv(true);
    try {
      const created = await apiFetch(
        "/api/conversations",
        z.object({ conversation: ConversationSummarySchema }),
        { method: "POST", body: {} },
      );
      await queryClient.invalidateQueries({ queryKey: ["conversations"] });
      return created.conversation.id;
    } finally {
      setCreatingConv(false);
    }
  };

  const handleNewComplaint = async () => {
    if (activeConversationId && messages.length === 0) {
      setMobileDrawerOpen(false);
      return;
    }
    const existingEmpty = conversations.find(
      (c) => !c.last_message_preview && !c.pending_interrupt_id && c.id !== activeConversationId,
    );
    if (existingEmpty) {
      setMobileDrawerOpen(false);
      router.push(`/c/${existingEmpty.id}`);
      return;
    }
    setCreatingConv(true);
    try {
      const created = await apiFetch(
        "/api/conversations",
        z.object({ conversation: ConversationSummarySchema }),
        { method: "POST", body: {} },
      );
      await queryClient.invalidateQueries({ queryKey: ["conversations"] });
      router.push(`/c/${created.conversation.id}`);
    } finally {
      setCreatingConv(false);
    }
  };

  const hasStagedImage = stagedAttachments.some(
    (a) => a.pluginId === "camera" || a.pluginId === "gallery",
  );
  const firstExifGps = React.useMemo(() => {
    for (const item of stagedAttachments) {
      const meta = item.meta as ImageAttachmentMeta | undefined;
      if (meta?.hasExifGps && meta.exifGps) return meta.exifGps;
    }
    return undefined;
  }, [stagedAttachments]);

  const sendCompositePayload = async (options?: {
    overrideText?: string;
    overrideGeo?: GeoPoint;
    overrideScenario?: string;
    interruptOverride?: { messageId: string; interruptId: string; slot: string };
  }) => {
    if (missing || awaitingThread || completedOutcome.isCompleted) return;
    const textToSend = (options?.overrideText ?? draftText).trim();
    if (hasEmergencyHint(textToSend)) setEmergencyWhileSending(true);
    const isQuickReply = Boolean(options?.interruptOverride);
    const attachmentsToSend = isQuickReply ? [] : stagedAttachments;
    const audioToSend = isQuickReply ? null : stagedAudio;
    const geoToSend = options?.overrideGeo ?? (isQuickReply ? undefined : deviceGeo);

    if (!textToSend && attachmentsToSend.length === 0 && !audioToSend && !geoToSend) return;

    setAttachmentErrorKey(null);
    const hadActiveConv = Boolean(activeConversationId);
    const targetConvId = await ensureConversationId();
    const clientMsgId = crypto.randomUUID();
    const replyTarget =
      options?.interruptOverride ??
      (activeClarifier
        ? {
            messageId: activeClarifier.messageId,
            interruptId: activeClarifier.interruptId,
            slot: activeClarifier.slot,
          }
        : undefined);

    const optimisticParts: LocalChatMessage["parts"] = [];
    if (textToSend) optimisticParts.push({ kind: "text", text: textToSend, lang: locale });
    for (const att of attachmentsToSend) {
      if (att.pluginId === "document") {
        optimisticParts.push({
          kind: "document",
          url: att.previewUrl,
          name: att.file.name,
          mimeType: att.mimeType,
          sizeBytes: att.file.size,
        });
      } else {
        optimisticParts.push({ kind: "image", url: att.previewUrl });
      }
    }
    if (audioToSend) {
      optimisticParts.push({
        kind: "audio",
        url: audioToSend.previewUrl,
        durationMs: audioToSend.durationMs,
      });
    }
    if (optimisticParts.length === 0 && geoToSend) {
      const accuracyLabel =
        geoToSend.accuracy_m !== undefined ? ` (±${Math.round(geoToSend.accuracy_m)}m)` : "";
      optimisticParts.push({
        kind: "text",
        text: `${t("chat.locationAttached")}${accuracyLabel}`,
        lang: locale,
      });
    }

    addOptimistic(targetConvId, {
      id: `local_${clientMsgId}`,
      conversation_id: targetConvId,
      role: "citizen",
      client_msg_id: clientMsgId,
      created_at: new Date().toISOString(),
      status: isOnline ? "uploading" : "queued",
      uploadPercent: 0,
      parts: optimisticParts,
    });

    if (!isQuickReply) {
      setDraft(draftKey, "");
      if (activeConversationId !== targetConvId) setDraft(targetConvId, "");
      setStagedAttachments([]);
      setStagedAudio(null);
      setDeviceGeo(undefined);
      clearDenied();
    } else if (options?.overrideGeo) {
      setDeviceGeo(undefined);
      clearDenied();
    }
    if (replyTarget) markClarifierAnswered(targetConvId, replyTarget.interruptId, true);

    const meta: SendMessageMeta = {
      client_msg_id: clientMsgId,
      channel: "web_portal",
      locale,
      voice_locale: voiceLocale,
      app_version: APP_VERSION,
      ...(firstExifGps && !isQuickReply ? { exif_gps: firstExifGps } : {}),
      ...(geoToSend ? { device_geo: geoToSend } : {}),
      ...(replyTarget
        ? {
            reply_to_message_id: replyTarget.messageId,
            interrupt_id: replyTarget.interruptId,
            clarifier_slot: replyTarget.slot,
          }
        : {}),
    };

    const buildFormData = () => {
      const fd = new FormData();
      if (textToSend) fd.set("text", textToSend);
      for (const att of attachmentsToSend) {
        const plugin = getAttachmentPlugin(att.pluginId);
        if (plugin) plugin.appendTo(fd, att);
        else fd.append("images", att.file);
      }
      if (audioToSend) fd.set("audio", audioToSend.file);
      fd.set("meta", JSON.stringify(meta));
      return fd;
    };

    memoryOutboxStore.enqueue({
      clientMsgId,
      conversationId: targetConvId,
      buildFormData,
      status: "queued",
      attempts: 0,
      nextAttemptAt: Date.now(),
      mockScenario: options?.overrideScenario ?? mockScenario,
    });

    await processOutboxEntry(clientMsgId, replyTarget?.interruptId);
    if (!hadActiveConv) {
      router.replace(`/c/${targetConvId}`);
    }
  };

  const canSend =
    draftText.trim().length > 0 ||
    stagedAttachments.length > 0 ||
    Boolean(stagedAudio) ||
    Boolean(deviceGeo);

  const translateKeySafe = (key: string) => {
    try {
      return t(key);
    } catch {
      return key;
    }
  };

  if (missing || awaitingThread) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3">
        <p role="status">{t(missing ? "errors.notFound" : history.isError ? "chat.historyLoadError" : "app.loading")}</p>
        {history.isError && !missing && (
          <Button onClick={() => void history.refetch()}>{t("app.retry")}</Button>
        )}
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 gap-4">
      <ConversationDrawer
        conversations={conversations}
        activeId={activeConversationId}
        mobileOpen={mobileDrawerOpen}
        onCloseMobile={() => setMobileDrawerOpen(false)}
        onSelect={(id) => router.push(`/c/${id}`)}
        onNewComplaint={handleNewComplaint}
        creating={creatingConv}
      />

      <section
        aria-label={t("nav.chat")}
        className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-2xl border border-border-subtle bg-surface shadow-sm"
      >
        <div className="flex min-h-16 flex-wrap items-center justify-between gap-2 border-b border-border-subtle px-4 py-2 sm:px-6">
          <div className="flex min-w-0 items-center gap-2">
            <Button
              variant="ghost"
              size="sm"
              className="lg:hidden"
              onClick={() => setMobileDrawerOpen(true)}
              aria-label={t("nav.openConversations")}
            >
              <PanelLeft className="h-5 w-5" aria-hidden="true" />
              <span>{t("chat.conversations")}</span>
            </Button>
            <h1 className="truncate text-base font-bold text-ink">
              {(() => {
                const activeConv = conversations.find((c) => c.id === activeConversationId);
                if (!activeConv) return t("chat.newThreadTitle");
                return activeConv.title_i18n
                  ? resolveLocalizedText(activeConv.title_i18n, locale) || activeConv.title
                  : activeConv.title;
              })()}
            </h1>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <a href="tel:112" className="inline-flex min-h-10 items-center gap-1.5 rounded-xl border border-danger/40 bg-danger-soft px-3 text-sm font-bold text-danger hover:opacity-90" aria-label={t("chat.emergencyCallLabel")}>
              <PhoneCall className="h-4 w-4" aria-hidden="true" />
              <span>{t("chat.emergencyCall")}</span>
            </a>
            <LatestReplyButton messages={messages} browserTts={config.features.browserTts} />
            {!isOnline ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-warning-soft px-2.5 py-1 text-xs font-semibold text-warning">
                <WifiOff className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Offline</span>
              </span>
            ) : null}
          </div>
        </div>

        {showEmergencyAdvice ? (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-3 border-b border-danger/30 bg-danger-soft px-4 py-3 text-danger sm:px-6">
            <div className="flex min-w-0 items-start gap-2">
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
              <div>
                <p className="text-sm font-bold">{t("chat.emergencyTitle")}</p>
                <p className="mt-1 text-sm leading-5">{t("chat.emergencyAdvice")}</p>
                <p className="mt-1 text-xs">{t("chat.emergencyNotCalled")}</p>
              </div>
            </div>
            <a href="tel:112" className="inline-flex min-h-12 items-center justify-center gap-2 rounded-xl border-2 border-danger bg-surface px-4 text-sm font-bold text-danger hover:bg-danger-soft"><PhoneCall className="h-4 w-4" aria-hidden="true" />{t("chat.emergencyCall")}</a>
          </div>
        ) : null}

        {!isOnline ? (
          <Alert tone="warning" className="mx-3 mt-2 text-xs">
            {t("app.offlineBanner")}
          </Alert>
        ) : null}

        {messages.length === 0 ? (
          <ChatEmptyState
            config={config}
            onSelectPrompt={(txt) => {
              setDraft(draftKey, txt);
              document.getElementById("chat-composer-input")?.focus();
            }}
          />
        ) : (
          <MessageList
            conversationId={activeConversationId ?? "__new__"}
            messages={messages}
            hasOlder={hasOlder}
            isLoadingHistory={isLoadingHistory}
            showEta={config.showEta}
            browserTts={config.features.browserTts}
            onLoadOlder={() => void loadOlder()}
            onRetryMessage={(msg) => {
              if (msg.client_msg_id && memoryOutboxStore.get(msg.client_msg_id)) {
                void processOutboxEntry(msg.client_msg_id);
                return;
              }
              const txt = msg.parts.find((p) => isMessagePartKind(p, "text"));
              if (txt && isMessagePartKind(txt, "text")) {
                void sendCompositePayload({ overrideText: txt.text });
              }
            }}
            onCancelMessage={(msg) => {
              if (msg.client_msg_id) cancelUpload(msg.client_msg_id);
            }}
            onQuickReply={(replyText, interruptMeta) => {
              void sendCompositePayload({
                overrideText: replyText,
                interruptOverride: interruptMeta,
              });
            }}
            onShareLocation={(geo, interruptMeta) => {
              void sendCompositePayload({
                overrideGeo: geo,
                interruptOverride: interruptMeta,
              });
            }}
          />
        )}

        {completedOutcome.isCompleted ? (
          <div className="border-t border-border-subtle bg-surface-muted/60 px-4 py-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-start gap-2.5 text-sm text-ink">
                <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-success" aria-hidden="true" />
                <p>
                  {completedOutcome.trackingIds.length > 1
                    ? t("chat.conversationCompletedMultiple", {
                        count: completedOutcome.trackingIds.length,
                        ids: completedOutcome.trackingIds.join(", "),
                      })
                    : completedOutcome.trackingId
                      ? t("chat.conversationCompletedWithId", {
                          id: completedOutcome.trackingId,
                        })
                      : t("chat.conversationCompletedGeneric")}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {completedOutcome.trackingIds.length > 1
                  ? completedOutcome.trackingIds.map((id) => (
                      <Button key={id} asChild size="sm" variant="outline">
                        <Link href={`/complaints/${encodeURIComponent(id)}`}>
                          <FileText className="h-4 w-4" aria-hidden="true" />
                          <span>{t("chat.viewTicketById", { id })}</span>
                        </Link>
                      </Button>
                    ))
                  : completedOutcome.trackingId
                    ? (
                        <Button asChild size="sm" variant="outline">
                          <Link href={`/complaints/${encodeURIComponent(completedOutcome.trackingId)}`}>
                            <FileText className="h-4 w-4" aria-hidden="true" />
                            <span>{t("chat.viewTicketStatus")}</span>
                          </Link>
                        </Button>
                      )
                    : null}
                <Button
                  size="sm"
                  variant="primary"
                  disabled={creatingConv}
                  onClick={() => void handleNewComplaint()}
                >
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  <span>{t("nav.newComplaint")}</span>
                </Button>
              </div>
            </div>
          </div>
        ) : (
          <div className="contents">
            {latestClarifier?.interruptId.startsWith("followup_") ? (
              <div className="border-t border-warning/30 bg-warning-soft/70 px-4 py-2 text-xs font-medium text-warning">
                {t("chat.chatUnlockedBanner", {
                  id:
                    latestClarifier.interruptId.split("_")[1] ??
                    completedOutcome.trackingId ??
                    "",
                })}
              </div>
            ) : latestClarifier?.interruptId.startsWith("res_feedback_") ? (
              <div className="border-t border-info/30 bg-info-soft/70 px-4 py-2 text-xs font-medium text-info">
                {t("chat.chatResolutionBanner", {
                  id:
                    latestClarifier.interruptId.split("_")[2] ??
                    completedOutcome.trackingId ??
                    "",
                })}
              </div>
            ) : null}
            <Composer
              draftText={draftText}
              onDraftChange={(val) => setDraft(draftKey, val)}
              onSubmit={() => void sendCompositePayload()}
              canSend={canSend}
              isSending={creatingConv}
              activeClarifier={activeClarifier}
              onCancelClarifier={
                activeClarifier &&
                !activeClarifier.interruptId.startsWith("followup_") &&
                !activeClarifier.interruptId.startsWith("res_feedback_")
                  ? () => setDismissedClarifierId(activeClarifier.interruptId)
                  : undefined
              }
            attachmentBar={
              stagedAttachments.length > 0 ||
              hasStagedImage ||
              Boolean(deviceGeo) ||
              geoDenied ||
              attachmentErrorKey ? (
                <div className="space-y-2">
                  {attachmentErrorKey ? (
                    <Alert tone="danger" className="py-2 text-xs">
                      {translateKeySafe(attachmentErrorKey)}
                    </Alert>
                  ) : null}
                  {stagedAttachments.length > 0 ? (
                    <div className="flex flex-wrap gap-2">
                      {stagedAttachments.map((att) => {
                        const plugin = getAttachmentPlugin(att.pluginId);
                        if (!plugin) return null;
                        const Preview = plugin.Preview;
                        return (
                          <Preview
                            key={att.localId}
                            a={att}
                            onRemove={() => {
                              URL.revokeObjectURL(att.previewUrl);
                              setStagedAttachments((prev) =>
                                prev.filter((x) => x.localId !== att.localId),
                              );
                            }}
                          />
                        );
                      })}
                    </div>
                  ) : null}
                  <LocationFallbackChip
                    visible={hasStagedImage && !firstExifGps}
                    deviceGeo={deviceGeo}
                    onCapture={setDeviceGeo}
                    onClear={() => {
                      setDeviceGeo(undefined);
                      clearDenied();
                    }}
                    locating={locatingGeo}
                    denied={geoDenied}
                    onRequestLocation={requestDeviceLocation}
                  />
                </div>
              ) : null
            }
            leadingControls={
              <AttachmentMenu
                config={config}
                staged={stagedAttachments}
                onAdd={(items) => {
                  setAttachmentErrorKey(null);
                  setStagedAttachments((prev) => [...prev, ...items]);
                }}
                onError={setAttachmentErrorKey}
                disabled={creatingConv}
              />
            }
            trailingControls={
              <div className="flex min-w-0 flex-wrap items-end gap-2">
                <LocationTriggerButton
                  locating={locatingGeo}
                  hasLocation={Boolean(deviceGeo)}
                  disabled={creatingConv}
                  onClick={() => {
                    if (deviceGeo) {
                      setDeviceGeo(undefined);
                      clearDenied();
                    } else {
                      requestDeviceLocation();
                    }
                  }}
                />
                <React.Suspense fallback={null}>
                  <LazyAudioRecorderControl
                    maxSeconds={config.uploadLimits.audioSeconds}
                    stagedAudio={stagedAudio}
                    onStageAudio={(clip) => {
                      if (stagedAudio) URL.revokeObjectURL(stagedAudio.previewUrl);
                      setStagedAudio(clip);
                    }}
                    onClearAudio={() => {
                      if (stagedAudio) URL.revokeObjectURL(stagedAudio.previewUrl);
                      setStagedAudio(null);
                    }}
                    disabled={creatingConv}
                  />
                </React.Suspense>
              </div>
            }
          />
          </div>
        )}
      </section>

      {InspectorComponent ? (
        <React.Suspense fallback={null}>
          <InspectorComponent
            activeConversationId={activeConversationId}
            onRunSamplePrompt={async (text, scenario) => {
              await sendCompositePayload({ overrideText: text, overrideScenario: scenario });
            }}
          />
        </React.Suspense>
      ) : null}
    </div>
  );
}
